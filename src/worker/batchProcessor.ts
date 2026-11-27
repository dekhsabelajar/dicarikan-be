import { BatchStatus, ScrapeTaskStatus } from '@prisma/client';
import { env } from '../lib/env.js';
import { logger } from '../lib/logger.js';
import { prisma } from '../lib/prisma.js';
import { classifyBusinessScales } from '../services/businessScale.js';
import { subdivideBoundingBox, type BoundingBox } from '../services/locationTiling.js';
import { GmapsScraper } from './gmapsScraper.js';

const RETRY_DELAYS_MS = [3_000, 15_000, 60_000];
const MAX_ATTEMPTS = 3;
const GRID_SPLIT_THRESHOLD = 95;
const MAX_GRID_DEPTH = 2;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Recompute BusinessScale for all BatchLeads in a batch (PRD 3.3C).
 */
export async function recomputeBatchBusinessScales(batchId: string): Promise<void> {
  const rows = await prisma.batchLead.findMany({
    where: { batchId },
    include: {
      business: {
        select: {
          id: true,
          normalizedName: true,
          category: true,
          customDomain: true
        }
      }
    }
  });

  if (rows.length === 0) return;

  const scaleMap = classifyBusinessScales(
    rows.map((r) => ({
      businessId: r.business.id,
      normalizedName: r.business.normalizedName,
      category: r.business.category,
      customDomain: r.business.customDomain
    }))
  );

  const updates = rows
    .filter((r) => scaleMap.get(r.businessId) !== r.businessScale)
    .map((r) =>
      prisma.batchLead.update({
        where: { id: r.id },
        data: { businessScale: scaleMap.get(r.businessId)! }
      })
    );

  if (updates.length > 0) {
    await prisma.$transaction(updates);
  }
}

async function syncBatchProgress(batchId: string): Promise<void> {
  const [tasksTotal, tasksDone, totalFound] = await Promise.all([
    prisma.scrapeTask.count({ where: { batchId } }),
    prisma.scrapeTask.count({ where: { batchId, status: ScrapeTaskStatus.done } }),
    prisma.batchLead.count({ where: { batchId } })
  ]);

  await prisma.searchBatch.update({
    where: { id: batchId },
    data: { tasksTotal, tasksDone, totalFound }
  });
}

async function claimNextTask(batchId: string) {
  return prisma.$transaction(async (tx) => {
    const candidate = await tx.scrapeTask.findFirst({
      where: {
        batchId,
        status: { in: [ScrapeTaskStatus.pending, ScrapeTaskStatus.failed] },
        attempts: { lt: MAX_ATTEMPTS }
      },
      orderBy: { id: 'asc' }
    });

    if (!candidate) return null;

    const attemptNumber = candidate.attempts + 1;
    const claimed = await tx.scrapeTask.updateMany({
      where: {
        id: candidate.id,
        status: { in: [ScrapeTaskStatus.pending, ScrapeTaskStatus.failed] }
      },
      data: {
        status: ScrapeTaskStatus.running,
        attempts: attemptNumber
      }
    });

    if (claimed.count === 0) return null;
    return { ...candidate, attempts: attemptNumber };
  });
}

export async function processBatch(batchId: string, scraper: GmapsScraper): Promise<void> {
  const batch = await prisma.searchBatch.findUnique({ where: { id: batchId } });
  if (!batch) {
    logger.warn('Batch not found for worker', { batchId });
    return;
  }

  if (batch.status === BatchStatus.cancelled) {
    logger.info('Skipping cancelled batch', { batchId });
    return;
  }

  await prisma.searchBatch.update({
    where: { id: batchId },
    data: { status: BatchStatus.running, finishedAt: null }
  });

  logger.info('Batch processing started', {
    batchId,
    keyword: batch.keyword,
    location: batch.location,
    taskConcurrency: env.SCRAPER_CONCURRENCY
  });

  const runTaskWorker = async () => {
    while (true) {
      const latestBatch = await prisma.searchBatch.findUnique({
        where: { id: batchId },
        select: { status: true }
      });
      if (latestBatch?.status === BatchStatus.cancelled) {
        return;
      }

      const nextTask = await claimNextTask(batchId);
      if (!nextTask) {
        return;
      }

      try {
        const bbox = nextTask.bbox as BoundingBox | null;
        const result = await scraper.scrapeTask({
          batchId,
          userId: batch.userId,
          taskId: nextTask.id,
          queryText: nextTask.queryText,
          districtHint: nextTask.districtHint,
          cityHint: nextTask.cityHint,
          bbox,
          includeDetails: batch.includeDetails
        });

        await prisma.scrapeTask.update({
          where: { id: nextTask.id },
          data: {
            status: ScrapeTaskStatus.done,
            resultsFound: result.rawListCount,
            lastError: null
          }
        });

        const currentDepth = bbox?.depth ?? 0;
        if (
          result.rawListCount >= GRID_SPLIT_THRESHOLD &&
          result.detectedBbox &&
          currentDepth < MAX_GRID_DEPTH
        ) {
          const subBoxes = subdivideBoundingBox(result.detectedBbox);
          await prisma.scrapeTask.createMany({
            data: subBoxes.map((sub) => ({
              batchId,
              queryText: nextTask.queryText,
              districtHint: nextTask.districtHint,
              cityHint: nextTask.cityHint,
              bbox: sub as unknown as object,
              status: ScrapeTaskStatus.pending
            }))
          });
          logger.info('Subdivided task into 4 grid cells', {
            batchId,
            taskId: nextTask.id,
            rawListCount: result.rawListCount,
            depth: currentDepth + 1
          });
        }
      } catch (err) {
        const errorMsg = err instanceof Error ? err.message : String(err);
        logger.warn('ScrapeTask attempt failed', {
          batchId,
          taskId: nextTask.id,
          attemptNumber: nextTask.attempts,
          error: errorMsg
        });

        await prisma.scrapeTask.update({
          where: { id: nextTask.id },
          data: {
            status: ScrapeTaskStatus.failed,
            lastError: errorMsg
          }
        });

        if (nextTask.attempts < MAX_ATTEMPTS) {
          const backoff = RETRY_DELAYS_MS[nextTask.attempts - 1] ?? 15_000;
          await sleep(backoff);
        }
      }

      await recomputeBatchBusinessScales(batchId);
      await syncBatchProgress(batchId);
    }
  };

  await Promise.all(
    Array.from({ length: env.SCRAPER_CONCURRENCY }, () => runTaskWorker())
  );

  await recomputeBatchBusinessScales(batchId);

  const [tasksTotal, tasksDone, tasksFailed, totalFound, latestBatch] = await Promise.all([
    prisma.scrapeTask.count({ where: { batchId } }),
    prisma.scrapeTask.count({ where: { batchId, status: ScrapeTaskStatus.done } }),
    prisma.scrapeTask.count({ where: { batchId, status: ScrapeTaskStatus.failed } }),
    prisma.batchLead.count({ where: { batchId } }),
    prisma.searchBatch.findUnique({ where: { id: batchId }, select: { status: true } })
  ]);

  let finalStatus: BatchStatus = BatchStatus.completed;
  let errorSummary: string | null = null;

  if (latestBatch?.status === BatchStatus.cancelled) {
    finalStatus = BatchStatus.cancelled;
  } else if (tasksFailed > 0 && (tasksDone > 0 || totalFound > 0)) {
    finalStatus = BatchStatus.partial;
    errorSummary = `${tasksFailed} dari ${tasksTotal} sub-tugas gagal diambil setelah ${MAX_ATTEMPTS} percobaan.`;
  } else if (tasksFailed > 0 && tasksDone === 0 && totalFound === 0) {
    finalStatus = BatchStatus.failed;
    errorSummary = `Seluruh ${tasksTotal} sub-tugas gagal diambil.`;
  } else if (totalFound === 0) {
    finalStatus = BatchStatus.completed;
    errorSummary = 'Tidak ada bisnis ditemukan';
  }

  await prisma.searchBatch.update({
    where: { id: batchId },
    data: {
      status: finalStatus,
      tasksTotal,
      tasksDone,
      totalFound,
      errorSummary,
      finishedAt: new Date()
    }
  });

  logger.info('Batch processing finished', {
    batchId,
    finalStatus,
    tasksDone,
    tasksTotal,
    totalFound
  });
}
