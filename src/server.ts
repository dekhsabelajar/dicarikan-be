import { createApp } from './app.js';
import { env } from './lib/env.js';
import { logger } from './lib/logger.js';
import { prisma } from './lib/prisma.js';
import { stopQueue } from './services/queue.js';

const app = createApp();

const server = app.listen(env.PORT, () => {
  logger.info('dicarikan API server listening', {
    port: env.PORT,
    env: env.NODE_ENV,
    docsUrl: `http://localhost:${env.PORT}/api/docs`
  });
});

async function shutdown() {
  logger.info('Shutting down API server');
  server.close(async () => {
    await stopQueue();
    await prisma.$disconnect();
    process.exit(0);
  });
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
