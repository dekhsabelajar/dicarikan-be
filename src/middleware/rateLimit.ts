import rateLimit from 'express-rate-limit';
import type { Request } from 'express';

/**
 * General API rate limiter: 100 requests per minute per authenticated user (or IP).
 */
export const apiRateLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 100,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req: Request): string => {
    if (req.user?.userId) {
      return `user:${req.user.userId}`;
    }
    return req.ip || 'unknown';
  },
  handler: (_req, res) => {
    res.status(429).json({
      error: {
        code: 'RATE_LIMIT_EXCEEDED',
        message: 'Terlalu banyak permintaan. Silakan coba lagi dalam 1 menit.'
      }
    });
  }
});

/**
 * Login rate limiter per PRD 3.1:
 * Max 5 failed attempts per 15 minutes per IP + email.
 */
export const loginRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 5,
  skipSuccessfulRequests: true,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req: Request): string => {
    const email =
      typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : 'unknown';
    return `${req.ip || 'unknown'}:${email}`;
  },
  handler: (_req, res) => {
    res.status(429).json({
      error: {
        code: 'LOGIN_RATE_LIMIT',
        message: 'Terlalu banyak percobaan login gagal. Silakan tunggu 15 menit.'
      }
    });
  }
});
