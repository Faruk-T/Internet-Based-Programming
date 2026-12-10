import { Router } from 'express';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { z } from 'zod';
import { prisma } from '../../config/prisma';
import { env } from '../../config/env';
import { AppError } from '../../middleware/errorHandler';
import { ParentJwtPayload, requireParentAuth } from '../../middleware/auth.middleware';

export const authRouter = Router();

const registerSchema = z.object({
  email: z.string().email(),
  password: z.string().min(8, 'Password must be at least 8 characters'),
  pin: z.string().regex(/^\d{4}$/, 'PIN must be exactly 4 digits'),
  displayName: z.string().min(2).max(60),
  kvkkConsent: z.literal(true, {
    errorMap: () => ({ message: 'KVKK explicit consent is required' }),
  }),
});

const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
});

const verifyPinSchema = z.object({
  pin: z.string().regex(/^\d{4}$/, 'PIN must be exactly 4 digits'),
});

function signParentToken(payload: ParentJwtPayload): string {
  return jwt.sign(payload, env.jwtSecret, {
    expiresIn: env.jwtExpiresIn as jwt.SignOptions['expiresIn'],
  });
}

authRouter.post('/register', async (req, res, next) => {
  try {
    const data = registerSchema.parse(req.body);
    const normalizedEmail = data.email.toLowerCase();

    const existing = await prisma.parent.findUnique({
      where: { email: normalizedEmail },
    });
    if (existing) {
      throw new AppError('Email already registered', 409);
    }

    const [passwordHash, pinHash] = await Promise.all([
      bcrypt.hash(data.password, 10),
      bcrypt.hash(data.pin, 10),
    ]);

    const parent = await prisma.parent.create({
      data: {
        email: normalizedEmail,
        passwordHash,
        pinHash,
        displayName: data.displayName,
        kvkkConsentAt: new Date(),
      },
      select: {
        id: true,
        email: true,
        displayName: true,
        kvkkConsentAt: true,
        createdAt: true,
      },
    });

    const token = signParentToken({
      role: 'parent',
      parentId: parent.id,
      email: parent.email,
    });

    res.status(201).json({ parent, token });
  } catch (err) {
    next(err);
  }
});

authRouter.post('/login', async (req, res, next) => {
  try {
    const data = loginSchema.parse(req.body);
    const parent = await prisma.parent.findUnique({
      where: { email: data.email.toLowerCase() },
    });

    if (!parent) {
      throw new AppError('Invalid email or password', 401);
    }

    const valid = await bcrypt.compare(data.password, parent.passwordHash);
    if (!valid) {
      throw new AppError('Invalid email or password', 401);
    }

    const token = signParentToken({
      role: 'parent',
      parentId: parent.id,
      email: parent.email,
    });

    res.json({
      parent: {
        id: parent.id,
        email: parent.email,
        displayName: parent.displayName,
        kvkkConsentAt: parent.kvkkConsentAt,
      },
      token,
    });
  } catch (err) {
    next(err);
  }
});

authRouter.post('/verify-pin', requireParentAuth, async (req, res, next) => {
  try {
    const { pin } = verifyPinSchema.parse(req.body);
    const user = req.user as ParentJwtPayload;

    const parent = await prisma.parent.findUnique({
      where: { id: user.parentId },
      select: { pinHash: true },
    });
    if (!parent) {
      throw new AppError('Parent not found', 404);
    }

    const valid = await bcrypt.compare(pin, parent.pinHash);
    if (!valid) {
      throw new AppError('Invalid PIN', 403);
    }

    res.json({ verified: true });
  } catch (err) {
    next(err);
  }
});

authRouter.get('/me', requireParentAuth, async (req, res, next) => {
  try {
    const user = req.user as ParentJwtPayload;
    const parent = await prisma.parent.findUnique({
      where: { id: user.parentId },
      select: {
        id: true,
        email: true,
        displayName: true,
        kvkkConsentAt: true,
        createdAt: true,
      },
    });
    if (!parent) {
      throw new AppError('Parent not found', 404);
    }
    res.json({ parent });
  } catch (err) {
    next(err);
  }
});
