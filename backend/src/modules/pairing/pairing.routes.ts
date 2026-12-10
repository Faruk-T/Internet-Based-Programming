import { Router } from 'express';
import crypto from 'crypto';
import jwt from 'jsonwebtoken';
import { z } from 'zod';
import { prisma } from '../../config/prisma';
import { env } from '../../config/env';
import { AppError } from '../../middleware/errorHandler';
import {
  ChildDeviceJwtPayload,
  ParentJwtPayload,
  requireParentAuth,
} from '../../middleware/auth.middleware';

export const pairingRouter = Router();

const createChildSchema = z.object({
  nickname: z.string().min(2).max(40),
  ageGroup: z.enum(['3-5', '6-8', '9-11']),
  dailyLimitMinutes: z.number().int().min(10).max(240).optional(),
});

const generateCodeSchema = z.object({
  childId: z.string().uuid(),
});

const claimCodeSchema = z.object({
  code: z.string().regex(/^\d{6}$/, 'Pairing code must be 6 digits'),
});

function generateSixDigitCode(): string {
  return crypto.randomInt(100000, 999999).toString();
}

pairingRouter.post('/children', requireParentAuth, async (req, res, next) => {
  try {
    const data = createChildSchema.parse(req.body);
    const user = req.user as ParentJwtPayload;

    const parent = await prisma.parent.findUnique({
      where: { id: user.parentId },
      select: { id: true, displayName: true },
    });
    if (!parent) {
      throw new AppError('Parent not found', 404);
    }

    const child = await prisma.child.create({
      data: {
        parentId: parent.id,
        nickname: data.nickname,
        ageGroup: data.ageGroup,
        screenTimeRule: {
          create: {
            dailyLimitMinutes: data.dailyLimitMinutes ?? 45,
          },
        },
        approvedContacts: {
          create: {
            targetParentId: parent.id,
            displayName: parent.displayName,
            isActive: true,
          },
        },
      },
      include: {
        screenTimeRule: true,
        approvedContacts: true,
      },
    });

    res.status(201).json({ child });
  } catch (err) {
    next(err);
  }
});

pairingRouter.get('/children', requireParentAuth, async (req, res, next) => {
  try {
    const user = req.user as ParentJwtPayload;
    const children = await prisma.child.findMany({
      where: { parentId: user.parentId },
      include: {
        screenTimeRule: true,
        approvedContacts: { where: { isActive: true } },
      },
      orderBy: { createdAt: 'desc' },
    });
    res.json({ children });
  } catch (err) {
    next(err);
  }
});

pairingRouter.post('/generate', requireParentAuth, async (req, res, next) => {
  try {
    const { childId } = generateCodeSchema.parse(req.body);
    const user = req.user as ParentJwtPayload;

    const child = await prisma.child.findFirst({
      where: { id: childId, parentId: user.parentId },
    });
    if (!child) {
      throw new AppError('Child profile not found', 404);
    }

    const code = generateSixDigitCode();
    const expiresAt = new Date(Date.now() + 5 * 60 * 1000); // 5 minutes

    const pairing = await prisma.pairingCode.create({
      data: {
        parentId: user.parentId,
        childId: child.id,
        code,
        expiresAt,
      },
    });

    res.status(201).json({
      code: pairing.code,
      expiresAt: pairing.expiresAt,
      qrPayload: JSON.stringify({ code: pairing.code, childId: child.id }),
    });
  } catch (err) {
    next(err);
  }
});

pairingRouter.post('/claim', async (req, res, next) => {
  try {
    const { code } = claimCodeSchema.parse(req.body);

    const pairing = await prisma.pairingCode.findUnique({
      where: { code },
      include: {
        child: {
          include: {
            approvedContacts: { where: { isActive: true } },
            screenTimeRule: true,
          },
        },
      },
    });

    if (!pairing || pairing.usedAt !== null) {
      throw new AppError('Invalid or already used pairing code', 400);
    }

    if (pairing.expiresAt < new Date()) {
      throw new AppError('Pairing code has expired', 410);
    }

    const devicePayload: ChildDeviceJwtPayload = {
      role: 'child',
      childId: pairing.childId,
      parentId: pairing.parentId,
    };

    const deviceToken = jwt.sign(devicePayload, env.deviceJwtSecret, {
      expiresIn: '90d',
    });

    const deviceTokenHash = crypto
      .createHash('sha256')
      .update(deviceToken)
      .digest('hex');

    await prisma.$transaction([
      prisma.pairingCode.update({
        where: { id: pairing.id },
        data: { usedAt: new Date() },
      }),
      prisma.child.update({
        where: { id: pairing.childId },
        data: { deviceTokenHash },
      }),
    ]);

    res.json({
      deviceToken,
      child: {
        id: pairing.child.id,
        nickname: pairing.child.nickname,
        ageGroup: pairing.child.ageGroup,
        currentDifficultyLevel: pairing.child.currentDifficultyLevel,
        approvedContacts: pairing.child.approvedContacts,
        screenTimeRule: pairing.child.screenTimeRule,
      },
    });
  } catch (err) {
    next(err);
  }
});
