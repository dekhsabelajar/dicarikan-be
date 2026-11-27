import { BatchStatus, ScrapeTaskStatus } from '@prisma/client';
import { env } from '../lib/env.js';
import { logger } from '../lib/logger.js';
import { prisma } from '../lib/prisma.js';
import { enqueueScrapeBatch, getQueue, SCRAPE_BATCH_QUEUE, stopQueue } from '../services/queue.js';
import { processBatch } from './batchProcessor.js';
import { GmapsScraper } from './gmapsScraper.js';

async function recoverInterruptedBatches(): Promise<void> {
  // Reset any tasks left in 'running' state from a previous worker crash
  await prisma.scrapeTask.updateMany({
    where: { status: ScrapeTaskStatus.running },
    data: { status: ScrapeTaskStatus.pending }
  });

  const interrupted = await prisma.searchBatch.findMany({
    where: { status: { in: [BatchStatus.running, BatchStatus.queued] } },
    select: { id: true }
  });

  for (const batch of interrupted) {
    await enqueueScrapeBatch(batch.id);
    logger.info('Recovered interrupted batch on worker startup', { batchId: batch.id });
  }
}

async function main(): Promise<void> {
  const scraper = new GmapsScraper();
  const boss = await getQueue();

  await recoverInterruptedBatches();

  await Promise.all(
    Array.from({ length: env.SCRAPER_CONCURRENCY }, () =>
      boss.work<{ batchId: string }>(
        SCRAPE_BATCH_QUEUE,
        { batchSize: 1 },
        async (jobs) => {
          for (const job of jobs) {
            const batchId = job.data?.batchId;
            if (!batchId) continue;
            await processBatch(batchId, scraper);
          }
        }
      )
    )
  );

  logger.info('dicarikan scraping worker started', {
    concurrency: env.SCRAPER_CONCURRENCY,
    headless: env.SCRAPER_HEADLESS
  });

  const shutdown = async () => {
    logger.info('Shutting down scraping worker');
    await stopQueue();
    await scraper.close();
    await prisma.$disconnect();
    process.exit(0);
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((err) => {
  logger.error('Worker fatal error', {
    error: err instanceof Error ? err.message : String(err)
  });
  process.exit(1);
});
