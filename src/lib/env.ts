import dotenv from 'dotenv';
import { z } from 'zod';

dotenv.config();

const envSchema = z.object({
  PORT: z.coerce.number().int().positive().default(5000),
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  DATABASE_URL: z
    .string()
    .default(
      process.env.NODE_ENV === 'test'
        ? 'postgresql://dicarikan:dicarikan@localhost:5432/dicarikan_test?schema=public'
        : ''
    )
    .refine((v) => v.trim().length > 0, {
      message: 'DATABASE_URL wajib diisi di file .env (salin dari .env.example)'
    }),
  JWT_SECRET: z
    .string()
    .min(16, 'JWT_SECRET must be at least 16 characters')
    .default('dev-only-jwt-secret-change-this-in-production'),
  SUPABASE_URL: z.string().optional().default(''),
  SUPABASE_PUBLISHABLE_KEY: z.string().optional().default(''),
  SUPABASE_SECRET_KEY: z.string().optional().default(''),
  SUPABASE_JWKS_URL: z.string().optional().default(''),
  FRONTEND_URL: z.string().default('http://localhost:5173'),
  STALE_AFTER_DAYS: z.coerce.number().int().positive().default(30),
  SCRAPER_CONCURRENCY: z.coerce.number().int().min(1).max(10).default(4),
  SCRAPER_PROXY_URL: z.string().optional().default(''),
  SCRAPER_HEADLESS: z
    .string()
    .optional()
    .default('true')
    .transform((v) => v !== 'false')
});

const parsed = envSchema.safeParse(process.env);
if (!parsed.success) {
  console.error(
    JSON.stringify({
      timestamp: new Date().toISOString(),
      level: 'error',
      message: 'Invalid environment variables',
      issues: parsed.error.flatten().fieldErrors
    })
  );
  process.exit(1);
}

export const env = parsed.data;
