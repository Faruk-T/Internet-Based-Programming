import { Router } from 'express';
import { prisma } from '../../config/prisma';
import { AppError } from '../../middleware/errorHandler';
import { ParentJwtPayload, requireParentAuth } from '../../middleware/auth.middleware';

export const analyticsRouter = Router();

analyticsRouter.get('/:childId', requireParentAuth, async (req, res, next) => {
  try {
    const user = req.user as ParentJwtPayload;
    const { childId } = req.params;

    const child = await prisma.child.findFirst({
      where: { id: childId, parentId: user.parentId },
      include: { screenTimeRule: true },
    });
    if (!child) {
      throw new AppError('Child not found or access denied', 404);
    }

    const fourteenDaysAgo = new Date(Date.now() - 14 * 24 * 60 * 60 * 1000);

    const [sessions, callLogs] = await Promise.all([
      prisma.gameSession.findMany({
        where: { childId, createdAt: { gte: fourteenDaysAgo } },
        orderBy: { createdAt: 'asc' },
      }),
      prisma.callLog.findMany({
        where: { childId, startedAt: { gte: fourteenDaysAgo } },
        orderBy: { startedAt: 'desc' },
      }),
    ]);

    const totalSessions = sessions.length;
    const correctCount = sessions.filter((s) => s.isCorrect).length;
    const accuracyRate = totalSessions > 0 ? Number(((correctCount / totalSessions) * 100).toFixed(1)) : 0;
    const avgReactionTimeMs =
      totalSessions > 0
        ? Math.round(sessions.reduce((acc, s) => acc + s.reactionTimeMs, 0) / totalSessions)
        : 0;

    // Kategori bazlı performans özeti
    const categoryStats: Record<
      string,
      { total: number; correct: number; accuracyRate: number; avgReactionTimeMs: number }
    > = {};

    for (const session of sessions) {
      if (!categoryStats[session.category]) {
        categoryStats[session.category] = {
          total: 0,
          correct: 0,
          accuracyRate: 0,
          avgReactionTimeMs: 0,
        };
      }
      const stat = categoryStats[session.category];
      stat.total += 1;
      if (session.isCorrect) stat.correct += 1;
      stat.avgReactionTimeMs += session.reactionTimeMs;
    }

    for (const key of Object.keys(categoryStats)) {
      const stat = categoryStats[key];
      stat.accuracyRate = Number(((stat.correct / stat.total) * 100).toFixed(1));
      stat.avgReactionTimeMs = Math.round(stat.avgReactionTimeMs / stat.total);
    }

    // Günlük gelişim eğrisi (ebeveyn paneli grafiği için)
    const dailyMap = new Map<
      string,
      { date: string; total: number; correct: number; reactionSum: number; avgDifficultySum: number }
    >();

    for (const s of sessions) {
      const date = s.createdAt.toISOString().slice(0, 10);
      const entry = dailyMap.get(date) ?? {
        date,
        total: 0,
        correct: 0,
        reactionSum: 0,
        avgDifficultySum: 0,
      };
      entry.total += 1;
      if (s.isCorrect) entry.correct += 1;
      entry.reactionSum += s.reactionTimeMs;
      entry.avgDifficultySum += s.difficultyLevel;
      dailyMap.set(date, entry);
    }

    const developmentCurve = Array.from(dailyMap.values()).map((d) => ({
      date: d.date,
      tasksCompleted: d.total,
      accuracyRate: Number(((d.correct / d.total) * 100).toFixed(1)),
      avgReactionTimeMs: Math.round(d.reactionSum / d.total),
      avgDifficultyLevel: Number((d.avgDifficultySum / d.total).toFixed(2)),
    }));

    // WebRTC kurulum süresi ortalaması (< 2000 ms hedefi takibi)
    const setupSamples = callLogs
      .map((c) => c.setupDurationMs)
      .filter((v): v is number => typeof v === 'number');
    const avgCallSetupMs =
      setupSamples.length > 0
        ? Math.round(setupSamples.reduce((a, b) => a + b, 0) / setupSamples.length)
        : null;

    res.json({
      child: {
        id: child.id,
        nickname: child.nickname,
        ageGroup: child.ageGroup,
        currentDifficultyLevel: child.currentDifficultyLevel,
      },
      summary: {
        totalTasksLast14Days: totalSessions,
        accuracyRate,
        avgReactionTimeMs,
        totalCallsLast14Days: callLogs.length,
        avgCallSetupMs,
      },
      categoryStats,
      developmentCurve,
      screenTime: child.screenTimeRule,
    });
  } catch (err) {
    next(err);
  }
});
