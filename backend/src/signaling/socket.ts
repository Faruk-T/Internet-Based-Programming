import { Server as HttpServer } from 'http';
import { Server, Socket } from 'socket.io';
import jwt from 'jsonwebtoken';
import { CallStatus } from '@prisma/client';
import { env } from '../config/env';
import { prisma } from '../config/prisma';
import {
  AuthUser,
  ChildDeviceJwtPayload,
  ParentJwtPayload,
} from '../middleware/auth.middleware';

interface AuthenticatedSocket extends Socket {
  data: {
    user: AuthUser;
    isBusy?: boolean;
  };
}

// Aktif kullanıcı socket eşleşmeleri (room bazlı yönetim)
function getUserRoom(role: 'parent' | 'child', id: string): string {
  return `${role}:${id}`;
}

export function attachSignalingServer(httpServer: HttpServer): Server {
  const io = new Server(httpServer, {
    cors: {
      origin: env.corsOrigin,
      methods: ['GET', 'POST'],
      credentials: true,
    },
  });

  // Socket.IO JWT Doğrulama Middleware'i
  io.use((socket, next) => {
    const token =
      (socket.handshake.auth?.token as string | undefined) ??
      (socket.handshake.headers.authorization?.replace(/^Bearer\s+/i, '') as string | undefined);

    if (!token) {
      return next(new Error('Authentication token required'));
    }

    try {
      const parentPayload = jwt.verify(token, env.jwtSecret) as ParentJwtPayload;
      if (parentPayload.role === 'parent') {
        socket.data.user = parentPayload;
        socket.data.isBusy = false;
        return next();
      }
    } catch {
      // Child token dene
    }

    try {
      const childPayload = jwt.verify(token, env.deviceJwtSecret) as ChildDeviceJwtPayload;
      if (childPayload.role === 'child') {
        socket.data.user = childPayload;
        socket.data.isBusy = false;
        return next();
      }
    } catch {
      return next(new Error('Invalid or expired token'));
    }

    return next(new Error('Unauthorized'));
  });

  // Ebeveyn meşgul durumunu takip eden hafıza haritası
  const busyParents = new Set<string>();

  io.on('connection', (rawSocket: Socket) => {
    const socket = rawSocket as AuthenticatedSocket;
    const user = socket.data.user;
    const myId = user.role === 'parent' ? user.parentId : user.childId;
    const myRoom = getUserRoom(user.role, myId);

    socket.join(myRoom);

    // Ebeveyn kendi meşguliyet durumunu güncelleyebilir (Akıllı Bekleme Modu tetikleyicisi)
    socket.on('parent:set-busy', (payload: { isBusy: boolean }) => {
      if (user.role !== 'parent') return;
      if (payload?.isBusy) {
        busyParents.add(user.parentId);
      } else {
        busyParents.delete(user.parentId);
      }
      socket.data.isBusy = Boolean(payload?.isBusy);
    });

    // Çocuk tek tıkla onaylı ebeveyni arar
    socket.on(
      'call:initiate',
      async (payload: { targetParentId: string }, ack?: (resp: Record<string, unknown>) => void) => {
        if (user.role !== 'child') {
          ack?.({ error: 'Only child devices can initiate one-tap calls' });
          return;
        }

        try {
          // KVKK & Güvenlik: Sadece ebeveyn tarafından onaylanmış kişi aranabilir
          const approved = await prisma.approvedContact.findFirst({
            where: {
              childId: user.childId,
              targetParentId: payload.targetParentId,
              isActive: true,
            },
          });

          if (!approved) {
            ack?.({ error: 'Target contact is not approved' });
            return;
          }

          const targetRoom = getUserRoom('parent', payload.targetParentId);
          const targetSockets = await io.in(targetRoom).fetchSockets();

          // Ebeveyn çevrimdışı veya meşgulse -> Akıllı Bekleme Modu
          if (targetSockets.length === 0 || busyParents.has(payload.targetParentId)) {
            const log = await prisma.callLog.create({
              data: {
                childId: user.childId,
                parentId: payload.targetParentId,
                status: CallStatus.BUSY,
                endedAt: new Date(),
              },
            });

            socket.emit('call:busy', {
              callId: log.id,
              parentId: payload.targetParentId,
              smartWaitMode: true,
              message: 'Ebeveyn şu an meşgul, Akıllı Bekleme Modu başlatılıyor.',
            });
            ack?.({ status: 'BUSY', callId: log.id, smartWaitMode: true });
            return;
          }

          const callLog = await prisma.callLog.create({
            data: {
              childId: user.childId,
              parentId: payload.targetParentId,
              status: CallStatus.INITIATED,
            },
          });

          io.to(targetRoom).emit('call:incoming', {
            callId: callLog.id,
            childId: user.childId,
            startedAt: callLog.startedAt,
          });

          ack?.({ status: 'RINGING', callId: callLog.id });
        } catch (err) {
          console.error('[Signaling] call:initiate error:', err);
          ack?.({ error: 'Failed to initiate call' });
        }
      }
    );

    // Ebeveyn aramayı kabul eder
    socket.on(
      'call:accept',
      async (payload: { callId: string; childId: string; setupDurationMs?: number }) => {
        if (user.role !== 'parent') return;
        try {
          await prisma.callLog.update({
            where: { id: payload.callId },
            data: {
              setupDurationMs: payload.setupDurationMs ?? undefined,
            },
          });
        } catch {
          // ignore if missing
        }
        io.to(getUserRoom('child', payload.childId)).emit('call:accepted', {
          callId: payload.callId,
          parentId: user.parentId,
        });
      }
    );

    // Ebeveyn aramayı reddeder veya meşgul bildirir -> Çocuk Akıllı Bekleme Modu'na geçer
    socket.on(
      'call:reject',
      async (payload: { callId: string; childId: string; reason?: 'BUSY' | 'REJECTED' }) => {
        if (user.role !== 'parent') return;
        const status = payload.reason === 'BUSY' ? CallStatus.BUSY : CallStatus.REJECTED;
        try {
          await prisma.callLog.update({
            where: { id: payload.callId },
            data: { status, endedAt: new Date() },
          });
        } catch {
          // ignore
        }
        io.to(getUserRoom('child', payload.childId)).emit('call:busy', {
          callId: payload.callId,
          parentId: user.parentId,
          smartWaitMode: true,
        });
      }
    );

    // Görüşme sonlandırma
    socket.on(
      'call:end',
      async (payload: { callId?: string; targetRole: 'parent' | 'child'; targetId: string }) => {
        if (payload.callId) {
          try {
            await prisma.callLog.update({
              where: { id: payload.callId },
              data: { status: CallStatus.COMPLETED, endedAt: new Date() },
            });
          } catch {
            // ignore
          }
        }
        io.to(getUserRoom(payload.targetRole, payload.targetId)).emit('call:ended', {
          callId: payload.callId,
        });
      }
    );

    // WebRTC P2P Sinyalizasyon Paketleri (Ses/Görüntü sunucudan geçmez, yalnızca SDP/ICE değişimi yapılır)
    socket.on(
      'webrtc:offer',
      (payload: { targetRole: 'parent' | 'child'; targetId: string; sdp: unknown; callId?: string }) => {
        io.to(getUserRoom(payload.targetRole, payload.targetId)).emit('webrtc:offer', {
          fromRole: user.role,
          fromId: myId,
          sdp: payload.sdp,
          callId: payload.callId,
        });
      }
    );

    socket.on(
      'webrtc:answer',
      (payload: { targetRole: 'parent' | 'child'; targetId: string; sdp: unknown; callId?: string }) => {
        io.to(getUserRoom(payload.targetRole, payload.targetId)).emit('webrtc:answer', {
          fromRole: user.role,
          fromId: myId,
          sdp: payload.sdp,
          callId: payload.callId,
        });
      }
    );

    socket.on(
      'webrtc:ice-candidate',
      (payload: { targetRole: 'parent' | 'child'; targetId: string; candidate: unknown }) => {
        io.to(getUserRoom(payload.targetRole, payload.targetId)).emit('webrtc:ice-candidate', {
          fromRole: user.role,
          fromId: myId,
          candidate: payload.candidate,
        });
      }
    );

    socket.on('disconnect', () => {
      if (user.role === 'parent') {
        busyParents.delete(user.parentId);
      }
    });
  });

  return io;
}
