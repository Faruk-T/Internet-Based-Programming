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

export const screenTimeRouter = Router();

const updateLimitSchema = z.object({
  dailyLimitMinutes: z.number().int().min(10).max(240),
});

const usageSchema = z.object({
  minutesUsed: z.number().int().min(1).max(60),
});

const bonusSchema = z.object({
  bonusMinutes: z.number().int().min(1).max(15).default(5),
});

async function ensureChildAccess(childId: string, user: Express.Request['user']) {
  if (!user) throw new AppError('Unauthorized', 401);
  if (user.role === 'child') {
    if ((user as ChildDeviceJwtPayload).childId !== childId) {
      throw new AppError('Access denied', 403);
    }
    return;
  }
  const child = await prisma.child.findFirst({
    where: { id: childId, parentId: (user as ParentJwtPayload).parentId },
  });
  if (!child) {
    throw new AppError('Child not found or access denied', 404);
  }
}

async function getOrResetRule(childId: string) {
  let rule = await prisma.screenTimeRule.findUnique({ where: { childId } });
  if (!rule) {
    rule = await prisma.screenTimeRule.create({
      data: { childId, dailyLimitMinutes: 45 },
    });
  }

  const now = new Date();
  const isNewDay =
    rule.lastResetDate.getUTCFullYear() !== now.getUTCFullYear() ||
    rule.lastResetDate.getUTCMonth() !== now.getUTCMonth() ||
    rule.lastResetDate.getUTCDate() !== now.getUTCDate();

  if (isNewDay) {
    rule = await prisma.screenTimeRule.update({
      where: { childId },
      data: {
        usedTodayMinutes: 0,
        bonusMinutesEarned: 0,
        lastResetDate: now,
      },
    });
  }

  return rule;
}

screenTimeRouter.get('/:childId', requireChildOrParentAuth, async (req, res, next) => {
  try {
    await ensureChildAccess(req.params.childId, req.user);
    const rule = await getOrResetRule(req.params.childId);
    const totalAllowed = rule.dailyLimitMinutes + rule.bonusMinutesEarned;
    const remainingMinutes = Math.max(0, totalAllowed - rule.usedTodayMinutes);

    res.json({
      rule,
      totalAllowedMinutes: totalAllowed,
      remainingMinutes,
      needsPositiveTransition: remainingMinutes === 0,
    });
  } catch (err) {
    next(err);
  }
});

screenTimeRouter.patch('/:childId/limit', requireParentAuth, async (req, res, next) => {
  try {
    await ensureChildAccess(req.params.childId, req.user);
    const { dailyLimitMinutes } = updateLimitSchema.parse(req.body);

    const rule = await prisma.screenTimeRule.upsert({
      where: { childId: req.params.childId },
      update: { dailyLimitMinutes },
      create: { childId: req.params.childId, dailyLimitMinutes },
    });

    res.json({ rule });
  } catch (err) {
    next(err);
  }
});

screenTimeRouter.post('/:childId/usage', requireChildOrParentAuth, async (req, res, next) => {
  try {
    await ensureChildAccess(req.params.childId, req.user);
    const { minutesUsed } = usageSchema.parse(req.body);
    await getOrResetRule(req.params.childId);

    const updated = await prisma.screenTimeRule.update({
      where: { childId: req.params.childId },
      data: { usedTodayMinutes: { increment: minutesUsed } },
    });

    const totalAllowed = updated.dailyLimitMinutes + updated.bonusMinutesEarned;
    const remainingMinutes = Math.max(0, totalAllowed - updated.usedTodayMinutes);

    res.json({
      rule: updated,
      remainingMinutes,
      needsPositiveTransition: remainingMinutes === 0,
    });
  } catch (err) {
    next(err);
  }
});

/// Pozitif ekran geçişi: Süre dolduğunda çocuk mini bir gelişim görevi tamamlayarak ek süre kazanır.
screenTimeRouter.post('/:childId/bonus', requireChildOrParentAuth, async (req, res, next) => {
  try {
    await ensureChildAccess(req.params.childId, req.user);
    const { bonusMinutes } = bonusSchema.parse(req.body ?? {});
    const rule = await getOrResetRule(req.params.childId);

    // Günlük maksimum 15 dakika pozitif bonus sınırı
    const maxDailyBonus = 15;
    if (rule.bonusMinutesEarned >= maxDailyBonus) {
      throw new AppError('Daily positive transition bonus limit reached', 400);
    }

    const granted = Math.min(bonusMinutes, maxDailyBonus - rule.bonusMinutesEarned);
    const updated = await prisma.screenTimeRule.update({
      where: { childId: req.params.childId },
      data: { bonusMinutesEarned: { increment: granted } },
    });

    const totalAllowed = updated.dailyLimitMinutes + updated.bonusMinutesEarned;
    res.json({
      grantedMinutes: granted,
      rule: updated,
      remainingMinutes: Math.max(0, totalAllowed - updated.usedTodayMinutes),
    });
  } catch (err) {
    next(err);
  }
});
