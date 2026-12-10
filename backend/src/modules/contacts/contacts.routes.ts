import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../../config/prisma';
import { AppError } from '../../middleware/errorHandler';
import {
  ChildDeviceJwtPayload,
  ParentJwtPayload,
  requireChildOrParentAuth,
  requireParentAuth,
} from '../../middleware/auth.middleware';

export const contactsRouter = Router();

const addContactSchema = z.object({
  childId: z.string().uuid(),
  targetParentEmail: z.string().email(),
  displayName: z.string().min(2).max(50),
  avatarUrl: z.string().url().optional(),
});

contactsRouter.get('/', requireChildOrParentAuth, async (req, res, next) => {
  try {
    const user = req.user!;
    let childId: string;

    if (user.role === 'child') {
      childId = (user as ChildDeviceJwtPayload).childId;
    } else {
      const queryChildId = req.query.childId;
      if (typeof queryChildId !== 'string') {
        throw new AppError('childId query parameter is required for parent requests', 400);
      }
      const child = await prisma.child.findFirst({
        where: { id: queryChildId, parentId: (user as ParentJwtPayload).parentId },
      });
      if (!child) {
        throw new AppError('Child not found or access denied', 404);
      }
      childId = child.id;
    }

    const contacts = await prisma.approvedContact.findMany({
      where: { childId, isActive: true },
      select: {
        id: true,
        childId: true,
        targetParentId: true,
        displayName: true,
        avatarUrl: true,
        createdAt: true,
      },
      orderBy: { createdAt: 'asc' },
    });

    res.json({ contacts });
  } catch (err) {
    next(err);
  }
});

contactsRouter.post('/', requireParentAuth, async (req, res, next) => {
  try {
    const data = addContactSchema.parse(req.body);
    const user = req.user as ParentJwtPayload;

    const child = await prisma.child.findFirst({
      where: { id: data.childId, parentId: user.parentId },
    });
    if (!child) {
      throw new AppError('Child not found or access denied', 404);
    }

    const targetParent = await prisma.parent.findUnique({
      where: { email: data.targetParentEmail.toLowerCase() },
      select: { id: true },
    });
    if (!targetParent) {
      throw new AppError('Target parent account not found', 404);
    }

    const contact = await prisma.approvedContact.upsert({
      where: {
        childId_targetParentId: {
          childId: child.id,
          targetParentId: targetParent.id,
        },
      },
      update: {
        displayName: data.displayName,
        avatarUrl: data.avatarUrl,
        isActive: true,
      },
      create: {
        childId: child.id,
        targetParentId: targetParent.id,
        displayName: data.displayName,
        avatarUrl: data.avatarUrl,
        isActive: true,
      },
    });

    res.status(201).json({ contact });
  } catch (err) {
    next(err);
  }
});

contactsRouter.delete('/:contactId', requireParentAuth, async (req, res, next) => {
  try {
    const user = req.user as ParentJwtPayload;
    const contact = await prisma.approvedContact.findUnique({
      where: { id: req.params.contactId },
      include: { child: { select: { parentId: true } } },
    });

    if (!contact || contact.child.parentId !== user.parentId) {
      throw new AppError('Contact not found or access denied', 404);
    }

    await prisma.approvedContact.update({
      where: { id: contact.id },
      data: { isActive: false },
    });

    res.json({ deleted: true });
  } catch (err) {
    next(err);
  }
});
