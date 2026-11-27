import { Router } from 'express';
import { BatchStatus, ScrapeTaskStatus } from '@prisma/client';
import { prisma } from '../lib/prisma.js';
import { requireAuth } from '../middleware/auth.js';
import {
  batchFilterSchema,
  buildBatchLeadOrderBy,
  buildBatchLeadWhere,
  formatBusinessScale
} from '../services/batchQuery.js';
import { enqueueScrapeBatch } from '../services/queue.js';
import { calculateWhitespaceIndex } from '../services/whitespace.js';
import { buildCsvDocument, sanitizeCsvFilenamePart } from '../utils/csv.js';
import { hasCustomWebsite } from '../utils/domain.js';
import { AppError, sendSuccess } from '../utils/http.js';

export const batchesRouter = Router();
batchesRouter.use(requireAuth);

async function assertBatchOwner(batchId: string, userId: string) {
  const batch = await prisma.searchBatch.findUnique({ where: { id: batchId } });
  if (!batch) {
    throw new AppError(404, 'BATCH_NOT_FOUND', 'Batch pencarian tidak ditemukan');
  }
  if (batch.userId !== userId) {
    throw new AppError(403, 'FORBIDDEN', 'Anda tidak memiliki akses ke batch ini');
  }
  return batch;
}

batchesRouter.get('/batches/:batchId/status', async (req, res, next) => {
  try {
    const batch = await assertBatchOwner(req.params.batchId, req.user!.userId);
    const failedTasks = await prisma.scrapeTask.findMany({
      where: { batchId: batch.id, status: ScrapeTaskStatus.failed },
      select: {
        id: true,
        queryText: true,
        attempts: true,
        lastError: true
      }
    });

    sendSuccess(res, {
      id: batch.id,
      session_id: batch.sessionId,
      keyword: batch.keyword,
      location: batch.location,
      status: batch.status,
      tasks_total: batch.tasksTotal,
      tasks_done: batch.tasksDone,
      total_found: batch.totalFound,
      error_summary: batch.errorSummary,
      failed_tasks: failedTasks,
      created_at: batch.createdAt,
      finished_at: batch.finishedAt
    });
  } catch (err) {
    next(err);
  }
});

batchesRouter.post('/batches/:batchId/resume', async (req, res, next) => {
  try {
    const batch = await assertBatchOwner(req.params.batchId, req.user!.userId);

    if (batch.status === BatchStatus.running || batch.status === BatchStatus.queued) {
      sendSuccess(res, { id: batch.id, status: batch.status, resumed: false });
      return;
    }

    // Reset failed tasks' attempts to 0 so only unfinished/failed tasks run; 'done' tasks are untouched
    await prisma.$transaction([
      prisma.scrapeTask.updateMany({
        where: {
          batchId: batch.id,
          status: { in: [ScrapeTaskStatus.failed, ScrapeTaskStatus.running] }
        },
        data: { status: ScrapeTaskStatus.pending, attempts: 0 }
      }),
      prisma.searchBatch.update({
        where: { id: batch.id },
        data: { status: BatchStatus.queued, finishedAt: null, errorSummary: null }
      })
    ]);

    await enqueueScrapeBatch(batch.id);
    sendSuccess(res, { id: batch.id, status: BatchStatus.queued, resumed: true });
  } catch (err) {
    next(err);
  }
});

batchesRouter.post('/batches/:batchId/cancel', async (req, res, next) => {
  try {
    const batch = await assertBatchOwner(req.params.batchId, req.user!.userId);
    const updated = await prisma.searchBatch.update({
      where: { id: batch.id },
      data: {
        status: BatchStatus.cancelled,
        finishedAt: new Date()
      }
    });

    sendSuccess(res, {
      id: updated.id,
      status: updated.status,
      total_found: updated.totalFound
    });
  } catch (err) {
    next(err);
  }
});

batchesRouter.delete('/batches/:batchId', async (req, res, next) => {
  try {
    const batch = await assertBatchOwner(req.params.batchId, req.user!.userId);
    // Cascade deletes ScrapeTasks, ScrapeErrors, BatchLeads, while preserving Businesses & Leads
    await prisma.searchBatch.delete({ where: { id: batch.id } });
    sendSuccess(res, { deleted: true, id: batch.id });
  } catch (err) {
    next(err);
  }
});

batchesRouter.get('/batches/:batchId/businesses', async (req, res, next) => {
  try {
    const userId = req.user!.userId;
    const batch = await assertBatchOwner(req.params.batchId, userId);
    const filter = batchFilterSchema.parse(req.query);

    const where = buildBatchLeadWhere([batch.id], userId, filter);
    const orderBy = buildBatchLeadOrderBy(filter.sort_by, filter.sort_dir);
    const skip = (filter.page - 1) * filter.limit;

    const [total, rows, filterOptionsRaw] = await Promise.all([
      prisma.batchLead.count({ where }),
      prisma.batchLead.findMany({
        where,
        orderBy,
        skip,
        take: filter.limit,
        include: {
          batch: { select: { id: true, keyword: true } },
          business: true,
          lead: {
            include: {
              batchLeads: {
                where: {
                  batchId: { not: batch.id },
                  batch: { userId }
                },
                select: {
                  batch: { select: { id: true, keyword: true, location: true } }
                }
              }
            }
          }
        }
      }),
      prisma.batchLead.findMany({
        where: { batchId: batch.id },
        select: {
          business: { select: { city: true, district: true } }
        }
      })
    ]);

    const cities = Array.from(new Set(filterOptionsRaw.map((r) => r.business.city))).sort();
    const districts = Array.from(new Set(filterOptionsRaw.map((r) => r.business.district))).sort();

    const items = rows.map((r) => ({
      batch_lead_id: r.id,
      batch_id: r.batchId,
      keyword: r.batch.keyword,
      business_scale: formatBusinessScale(r.businessScale),
      lead: {
        id: r.lead.id,
        contact_status: r.lead.contactStatus,
        reaction_label: r.lead.reactionLabel,
        do_not_contact: r.lead.doNotContact,
        follow_up_at: r.lead.followUpAt,
        last_contacted_at: r.lead.lastContactedAt,
        other_batches: r.lead.batchLeads.map((bl) => bl.batch)
      },
      business: {
        id: r.business.id,
        gmaps_place_id: r.business.gmapsPlaceId,
        name: r.business.name,
        category: r.business.category,
        rating: r.business.rating,
        reviews_count: r.business.reviewsCount,
        phone_raw: r.business.phoneRaw,
        phone_e164: r.business.phoneE164,
        phone_is_mobile: r.business.phoneIsMobile,
        website: r.business.website,
        has_custom_website: hasCustomWebsite(r.business.website),
        gmaps_url: r.business.gmapsUrl,
        district: r.business.district,
        city: r.business.city,
        full_address: r.business.fullAddress,
        latitude: r.business.latitude,
        longitude: r.business.longitude
      }
    }));

    sendSuccess(
      res,
      {
        items,
        filters: { cities, districts }
      },
      {
        page: filter.page,
        limit: filter.limit,
        total,
        total_pages: Math.ceil(total / filter.limit)
      }
    );
  } catch (err) {
    next(err);
  }
});

batchesRouter.get('/batches/:batchId/map', async (req, res, next) => {
  try {
    const userId = req.user!.userId;
    const batch = await assertBatchOwner(req.params.batchId, userId);
    const filter = batchFilterSchema.parse(req.query);
    const where = buildBatchLeadWhere([batch.id], userId, filter);

    const rows = await prisma.batchLead.findMany({
      where,
      take: 10_000,
      select: {
        leadId: true,
        businessScale: true,
        business: {
          select: {
            id: true,
            name: true,
            district: true,
            city: true,
            rating: true,
            reviewsCount: true,
            website: true,
            latitude: true,
            longitude: true
          }
        }
      }
    });

    const points = rows.map((r) => ({
      lead_id: r.leadId,
      business_id: r.business.id,
      name: r.business.name,
      district: r.business.district,
      city: r.business.city,
      rating: r.business.rating,
      reviews_count: r.business.reviewsCount,
      has_custom_website: hasCustomWebsite(r.business.website),
      business_scale: formatBusinessScale(r.businessScale),
      latitude: r.business.latitude,
      longitude: r.business.longitude
    }));

    sendSuccess(res, { points }, { total: points.length });
  } catch (err) {
    next(err);
  }
});

batchesRouter.get('/batches/:batchId/analytics', async (req, res, next) => {
  try {
    const userId = req.user!.userId;
    const batch = await assertBatchOwner(req.params.batchId, userId);
    const filter = batchFilterSchema.parse(req.query);
    const where = buildBatchLeadWhere([batch.id], userId, filter);

    const rows = await prisma.batchLead.findMany({
      where,
      include: {
        lead: { select: { id: true, contactStatus: true } },
        business: {
          select: {
            id: true,
            name: true,
            category: true,
            district: true,
            city: true,
            rating: true,
            reviewsCount: true,
            phoneE164: true,
            website: true,
            customDomain: true
          }
        }
      }
    });

    const total = rows.length;
    const withPhone = rows.filter((r) => Boolean(r.business.phoneE164)).length;
    const withWebsite = rows.filter((r) => hasCustomWebsite(r.business.website)).length;

    const whitespace = calculateWhitespaceIndex(
      rows.map((r) => ({
        district: r.business.district,
        reviewsCount: r.business.reviewsCount,
        website: r.business.website
      }))
    );

    const umkmCount = rows.filter((r) => r.businessScale === 'UMKM_Tunggal').length;
    const chainCount = rows.filter((r) => r.businessScale === 'Jaringan_Multi_Cabang').length;

    const chainEntities = rows
      .filter((r) => r.businessScale === 'Jaringan_Multi_Cabang')
      .sort((a, b) => b.business.reviewsCount - a.business.reviewsCount)
      .slice(0, 20)
      .map((r) => ({
        lead_id: r.lead.id,
        name: r.business.name,
        category: r.business.category,
        district: r.business.district,
        custom_domain: r.business.customDomain,
        reviews_count: r.business.reviewsCount
      }));

    const topUmkmWithoutWebsite = rows
      .filter(
        (r) =>
          r.businessScale === 'UMKM_Tunggal' && !hasCustomWebsite(r.business.website)
      )
      .sort((a, b) => b.business.reviewsCount - a.business.reviewsCount)
      .slice(0, 20)
      .map((r) => ({
        lead_id: r.lead.id,
        name: r.business.name,
        category: r.business.category,
        district: r.business.district,
        rating: r.business.rating,
        reviews_count: r.business.reviewsCount
      }));

    sendSuccess(res, {
      completeness: {
        total,
        with_phone: withPhone,
        phone_pct: total > 0 ? Number(((withPhone / total) * 100).toFixed(1)) : 0,
        with_website: withWebsite,
        website_pct: total > 0 ? Number(((withWebsite / total) * 100).toFixed(1)) : 0
      },
      whitespace,
      business_scale: {
        summary: {
          umkm_tunggal: umkmCount,
          jaringan_multi_cabang: chainCount
        },
        chains: chainEntities,
        top_umkm_without_website: topUmkmWithoutWebsite
      }
    });
  } catch (err) {
    next(err);
  }
});

batchesRouter.get('/batches/:batchId/export.csv', async (req, res, next) => {
  try {
    const userId = req.user!.userId;
    const batch = await assertBatchOwner(req.params.batchId, userId);
    const filter = batchFilterSchema.parse(req.query);
    const where = buildBatchLeadWhere([batch.id], userId, filter);
    const orderBy = buildBatchLeadOrderBy(filter.sort_by, filter.sort_dir);

    const rows = await prisma.batchLead.findMany({
      where,
      orderBy,
      include: {
        batch: { select: { keyword: true } },
        business: true,
        lead: { select: { contactStatus: true, reactionLabel: true } }
      }
    });

    const headers = [
      'Niche/Kata Kunci',
      'Nama Usaha',
      'Skala Usaha',
      'Kategori',
      'Rating',
      'Ulasan',
      'Telepon (+62)',
      'Website',
      'Link GMaps',
      'Kecamatan',
      'Wilayah',
      'Alamat Lengkap',
      'Status Kontak',
      'Label Reaksi'
    ];

    const csvRows = rows.map((r) => [
      { value: r.batch.keyword },
      { value: r.business.name },
      { value: formatBusinessScale(r.businessScale) },
      { value: r.business.category },
      { value: r.business.rating },
      { value: r.business.reviewsCount },
      { value: r.business.phoneE164 ?? r.business.phoneRaw ?? '', forceText: true },
      { value: r.business.website ?? '' },
      { value: r.business.gmapsUrl },
      { value: r.business.district },
      { value: r.business.city },
      { value: r.business.fullAddress },
      { value: r.lead.contactStatus },
      { value: r.lead.reactionLabel }
    ]);

    const csvContent = buildCsvDocument(headers, csvRows);
    const timestamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const filename = `dicarikan_${sanitizeCsvFilenamePart(batch.keyword)}_${sanitizeCsvFilenamePart(
      batch.location
    )}_${timestamp}.csv`;

    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.send(csvContent);
  } catch (err) {
    next(err);
  }
});
