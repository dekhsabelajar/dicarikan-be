import PgBoss from 'pg-boss';
import { env } from '../lib/env.js';
import { logger } from '../lib/logger.js';

export const SCRAPE_BATCH_QUEUE = 'scrape-batch';

let bossInstance: PgBoss | null = null;

export async function getQueue(): Promise<PgBoss> {
  if (bossInstance) return bossInstance;

  const boss = new PgBoss({
    connectionString: env.DATABASE_URL,
    retryLimit: 0
  });

  boss.on('error', (error) => {
    logger.error('pg-boss error', { error: error.message });
  });

  await boss.start();
  await boss.createQueue(SCRAPE_BATCH_QUEUE);
  bossInstance = boss;
  return boss;
}

export async function enqueueScrapeBatch(batchId: string): Promise<string | null> {
  const boss = await getQueue();
  return boss.send(SCRAPE_BATCH_QUEUE, { batchId });
}

export async function stopQueue(): Promise<void> {
  if (bossInstance) {
    await bossInstance.stop();
    bossInstance = null;
  }
}
