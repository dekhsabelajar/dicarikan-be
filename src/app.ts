import cookieParser from 'cookie-parser';
import cors from 'cors';
import express from 'express';
import helmet from 'helmet';
import { apiReference } from '@scalar/express-api-reference';
import { env } from './lib/env.js';
import { apiRateLimiter } from './middleware/rateLimit.js';
import { authRouter } from './routes/auth.js';
import { batchesRouter } from './routes/batches.js';
import { leadsRouter } from './routes/leads.js';
import { searchesRouter } from './routes/searches.js';
import { templatesRouter } from './routes/templates.js';
import { openApiDocument } from './docs/openapi.js';
import { errorHandler, sendSuccess } from './utils/http.js';

export function createApp() {
  const app = express();

  app.set('trust proxy', 1);

  // Relax CSP only on Scalar docs route so Scalar's UI assets load cleanly
  app.use((req, res, next) => {
    if (req.path.startsWith('/api/docs')) {
      return helmet({ contentSecurityPolicy: false })(req, res, next);
    }
    return helmet()(req, res, next);
  });

  app.use(
    cors({
      origin: env.FRONTEND_URL,
      credentials: true
    })
  );

  app.use(express.json({ limit: '1mb' }));
  app.use(cookieParser());

  app.get('/api/health', (_req, res) => {
    sendSuccess(res, { status: 'ok', service: 'dicarikan-be' });
  });

  app.get('/api/openapi.json', (_req, res) => {
    res.json(openApiDocument);
  });

  app.use(
    '/api/docs',
    apiReference({
      url: '/api/openapi.json',
      theme: 'kepler',
      pageTitle: 'dicarikan API Documentation'
    })
  );

  app.use('/api', apiRateLimiter);
  app.use('/api/auth', authRouter);
  app.use('/api', searchesRouter);
  app.use('/api', batchesRouter);
  app.use('/api', leadsRouter);
  app.use('/api', templatesRouter);

  app.use((_req, res) => {
    res.status(404).json({
      error: {
        code: 'NOT_FOUND',
        message: 'Endpoint tidak ditemukan'
      }
    });
  });

  app.use(errorHandler);

  return app;
}
