import { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import { env } from '../config/env';

export interface ParentJwtPayload {
  role: 'parent';
  parentId: string;
  email: string;
}

export interface ChildDeviceJwtPayload {
  role: 'child';
  childId: string;
  parentId: string;
}

export type AuthUser = ParentJwtPayload | ChildDeviceJwtPayload;

declare global {
  namespace Express {
    interface Request {
      user?: AuthUser;
    }
  }
}

function extractBearerToken(req: Request): string | null {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) {
    return null;
  }
  return header.slice(7).trim();
}

export function requireParentAuth(req: Request, res: Response, next: NextFunction): void {
  const token = extractBearerToken(req);
  if (!token) {
    res.status(401).json({ error: 'Authorization token required' });
    return;
  }

  try {
    const payload = jwt.verify(token, env.jwtSecret) as ParentJwtPayload;
    if (payload.role !== 'parent') {
      res.status(403).json({ error: 'Parent authorization required' });
      return;
    }
    req.user = payload;
    next();
  } catch {
    res.status(401).json({ error: 'Invalid or expired token' });
  }
}

export function requireChildOrParentAuth(req: Request, res: Response, next: NextFunction): void {
  const token = extractBearerToken(req);
  if (!token) {
    res.status(401).json({ error: 'Authorization token required' });
    return;
  }

  try {
    const parentPayload = jwt.verify(token, env.jwtSecret) as ParentJwtPayload;
    if (parentPayload.role === 'parent') {
      req.user = parentPayload;
      next();
      return;
    }
  } catch {
    // Fall through to child device token check
  }

  try {
    const childPayload = jwt.verify(token, env.deviceJwtSecret) as ChildDeviceJwtPayload;
    if (childPayload.role === 'child') {
      req.user = childPayload;
      next();
      return;
    }
  } catch {
    // Invalid token
  }

  res.status(401).json({ error: 'Invalid or expired token' });
}
