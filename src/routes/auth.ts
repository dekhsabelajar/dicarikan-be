import { Router } from 'express';
import bcrypt from 'bcryptjs';
import { z } from 'zod';
import { prisma } from '../lib/prisma.js';
import { defaultTemplates } from '../lib/config.js';
import {
  AUTH_COOKIE_NAME,
  getAuthCookieOptions,
  requireAuth,
  signAuthToken
} from '../middleware/auth.js';
import { loginRateLimiter } from '../middleware/rateLimit.js';
import { AppError, sendSuccess } from '../utils/http.js';

export const authRouter = Router();

const registerSchema = z.object({
  name: z.string().trim().min(2, 'Nama minimal 2 karakter').max(100),
  email: z.string().trim().email('Format email tidak valid').toLowerCase(),
  password: z.string().min(8, 'Password minimal 8 karakter').max(128)
});

const loginSchema = z.object({
  email: z.string().trim().email('Format email tidak valid').toLowerCase(),
  password: z.string().min(1, 'Password wajib diisi')
});

authRouter.post('/register', async (req, res, next) => {
  try {
    const body = registerSchema.parse(req.body);
    const existing = await prisma.user.findUnique({ where: { email: body.email } });
    if (existing) {
      throw new AppError(409, 'EMAIL_EXISTS', 'Email sudah terdaftar');
    }

    const passwordHash = await bcrypt.hash(body.password, 12);
    const user = await prisma.user.create({
      data: {
        name: body.name,
        email: body.email,
        passwordHash,
        templates: {
          create: [
            { kind: 'intro', body: defaultTemplates.intro },
            { kind: 'reminder_1', body: defaultTemplates.reminder_1 },
            { kind: 'reminder_2', body: defaultTemplates.reminder_2 }
          ]
        }
      },
      select: { id: true, name: true, email: true, createdAt: true }
    });

    const token = signAuthToken({
      userId: user.id,
      email: user.email,
      name: user.name
    });
    res.cookie(AUTH_COOKIE_NAME, token, getAuthCookieOptions());

    sendSuccess(res, { user }, {}, 201);
  } catch (err) {
    next(err);
  }
});

authRouter.post('/login', loginRateLimiter, async (req, res, next) => {
  try {
    const body = loginSchema.parse(req.body);
    const user = await prisma.user.findUnique({ where: { email: body.email } });
    if (!user) {
      throw new AppError(401, 'INVALID_CREDENTIALS', 'Email atau password salah');
    }

    const valid = await bcrypt.compare(body.password, user.passwordHash);
    if (!valid) {
      throw new AppError(401, 'INVALID_CREDENTIALS', 'Email atau password salah');
    }

    const token = signAuthToken({
      userId: user.id,
      email: user.email,
      name: user.name
    });
    res.cookie(AUTH_COOKIE_NAME, token, getAuthCookieOptions());

    sendSuccess(res, {
      user: {
        id: user.id,
        name: user.name,
        email: user.email,
        createdAt: user.createdAt
      }
    });
  } catch (err) {
    next(err);
  }
});

authRouter.post('/logout', (_req, res) => {
  res.clearCookie(AUTH_COOKIE_NAME, {
    httpOnly: true,
    sameSite: 'lax',
    path: '/'
  });
  sendSuccess(res, { loggedOut: true });
});

authRouter.get('/me', requireAuth, async (req, res, next) => {
  try {
    const user = await prisma.user.findUnique({
      where: { id: req.user!.userId },
      select: { id: true, name: true, email: true, createdAt: true }
    });
    if (!user) {
      throw new AppError(401, 'UNAUTHORIZED', 'Pengguna tidak ditemukan');
    }
    sendSuccess(res, { user });
  } catch (err) {
    next(err);
  }
});

const updateProfileSchema = z.object({
  name: z.string().trim().min(2, 'Nama minimal 2 karakter').max(100, 'Nama maksimal 100 karakter')
});

authRouter.patch('/me', requireAuth, async (req, res, next) => {
  try {
    const body = updateProfileSchema.parse(req.body);
    const user = await prisma.user.update({
      where: { id: req.user!.userId },
      data: { name: body.name },
      select: { id: true, name: true, email: true, createdAt: true }
    });

    const token = signAuthToken({
      userId: user.id,
      email: user.email,
      name: user.name
    });
    res.cookie(AUTH_COOKIE_NAME, token, getAuthCookieOptions());

    sendSuccess(res, { user });
  } catch (err) {
    next(err);
  }
});
