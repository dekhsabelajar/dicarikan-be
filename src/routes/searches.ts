import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../lib/prisma.js';
import { requireAuth } from '../middleware/auth.js';
import {
  batchFilterSchema,
  buildBatchLeadOrderBy,
  buildBatchLeadWhere,
  formatBusinessScale
} from '../services/batchQuery.js';
import { planScrapeTasks } from '../services/locationTiling.js';
import { enqueueScrapeBatch } from '../services/queue.js';
import { calculateWhitespaceIndex } from '../services/whitespace.js';
import { buildCsvDocument, sanitizeCsvFilenamePart } from '../utils/csv.js';
import { hasCustomWebsite } from '../utils/domain.js';
import { AppError, sendSuccess } from '../utils/http.js';

export const searchesRouter = Router();
searchesRouter.use(requireAuth);

const createSearchSchema = z.object({
  keywords: z
    .array(z.string().trim().min(1).max(100))
    .min(1, 'Minimal 1 keyword wajib diisi')
    .max(20, 'Maksimal 20 keyword per pencarian'),
  location: z.string().trim().min(2, 'Lokasi wajib diisi').max(150),
  include_details: z.boolean().optional().default(true)
});

searchesRouter.post('/searches', async (req, res, next) => {
  try {
    const body = createSearchSchema.parse(req.body);
    const userId = req.user!.userId;
    const uniqueKeywords = Array.from(new Set(body.keywords.map((k) => k.trim()))).filter(Boolean);

    if (uniqueKeywords.length === 0) {
      throw new AppError(400, 'VALIDATION_ERROR', 'Minimal 1 keyword wajib diisi');
    }

    const result = await prisma.$transaction(async (tx) => {
      const session = await tx.searchSession.create({
        data: {
          userId,
          location: body.location
        }
      });

      const batches = [];
      for (const keyword of uniqueKeywords) {
        const plannedTasks = planScrapeTasks(keyword, body.location);
        const batch = await tx.searchBatch.create({
          data: {
            sessionId: session.id,
            userId,
            keyword,
            location: body.location,
            includeDetails: body.include_details,
            status: 'queued',
            tasksTotal: plannedTasks.length,
            tasksDone: 0,
            totalFound: 0,
            scrapeTasks: {
              create: plannedTasks.map((t) => ({
                queryText: t.queryText,
                districtHint: t.districtHint,
                cityHint: t.cityHint,
                bbox: t.bbox ? (t.bbox as unknown as object) : undefined,
                status: 'pending'
              }))
            }
          }
        });
        batches.push(batch);
      }

      return { session, batches };
    });

    // Enqueue jobs after transaction commits
    for (const batch of result.batches) {
      await enqueueScrapeBatch(batch.id);
    }

    sendSuccess(
      res,
      {
        session_id: result.session.id,
        location: result.session.location,
        batch_ids: result.batches.map((b) => b.id),
        batches: result.batches.map((b) => ({
          id: b.id,
          keyword: b.keyword,
          location: b.location,
          status: b.status,
          tasks_total: b.tasksTotal
        }))
      },
      {},
      201
    );
  } catch (err) {
    next(err);
  }
});

searchesRouter.get('/searches', async (req, res, next) => {
  try {
    const userId = req.user!.userId;
    const sessions = await prisma.searchSession.findMany({
      where: { userId },
      orderBy: { createdAt: 'desc' },
      take: 50,
      include: {
        batches: {
          orderBy: { createdAt: 'asc' },
          select: {
            id: true,
            keyword: true,
            location: true,
            status: true,
            tasksTotal: true,
            tasksDone: true,
            totalFound: true,
            errorSummary: true,
            createdAt: true,
            finishedAt: true
          }
        }
      }
    });

    sendSuccess(res, { sessions }, { total: sessions.length });
  } catch (err) {
    next(err);
  }
});

searchesRouter.delete('/searches', async (req, res, next) => {
  try {
    const userId = req.user!.userId;
    const deleted = await prisma.searchSession.deleteMany({
      where: { userId }
    });
    sendSuccess(res, { deleted_count: deleted.count });
  } catch (err) {
    next(err);
  }
});

searchesRouter.delete('/searches/:sessionId', async (req, res, next) => {
  try {
    const userId = req.user!.userId;
    const session = await assertSessionOwner(req.params.sessionId, userId);
    await prisma.searchSession.delete({
      where: { id: session.id }
    });
    sendSuccess(res, { deleted: true, id: session.id });
  } catch (err) {
    next(err);
  }
});

searchesRouter.get('/sessions/:sessionId', async (req, res, next) => {
  try {
    const userId = req.user!.userId;
    const { sessionId } = req.params;

    const session = await prisma.searchSession.findUnique({
      where: { id: sessionId },
      include: {
        batches: {
          orderBy: { createdAt: 'asc' }
        }
      }
    });

    if (!session) {
      throw new AppError(404, 'SESSION_NOT_FOUND', 'Sesi pencarian tidak ditemukan');
    }
    if (session.userId !== userId) {
      throw new AppError(403, 'FORBIDDEN', 'Anda tidak memiliki akses ke sesi ini');
    }

    sendSuccess(res, { session });
  } catch (err) {
    next(err);
  }
});

async function assertSessionOwner(sessionId: string, userId: string) {
  const session = await prisma.searchSession.findUnique({
    where: { id: sessionId },
    include: { batches: { select: { id: true, keyword: true, location: true } } }
  });
  if (!session) {
    throw new AppError(404, 'SESSION_NOT_FOUND', 'Sesi pencarian tidak ditemukan');
  }
  if (session.userId !== userId) {
    throw new AppError(403, 'FORBIDDEN', 'Anda tidak memiliki akses ke sesi ini');
  }
  return session;
}

searchesRouter.get('/sessions/:sessionId/businesses', async (req, res, next) => {
  try {
    const userId = req.user!.userId;
    const session = await assertSessionOwner(req.params.sessionId, userId);
    const batchIds = session.batches.map((b) => b.id);
    const filter = batchFilterSchema.parse(req.query);
    const where = buildBatchLeadWhere(batchIds, userId, filter);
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
          lead: true
        }
      }),
      prisma.batchLead.findMany({
        where: { batchId: { in: batchIds } },
        select: { business: { select: { city: true, district: true, category: true } } }
      })
    ]);

    const cities = Array.from(new Set(filterOptionsRaw.map((r) => r.business.city))).sort();
    const districts = Array.from(new Set(filterOptionsRaw.map((r) => r.business.district))).sort();
    const categories = Array.from(
      new Set(filterOptionsRaw.map((r) => r.business.category).filter(Boolean))
    ).sort();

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
        other_batches: []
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
      { items, filters: { cities, districts, categories, niches: session.batches.map((b) => b.keyword) } },
      { page: filter.page, limit: filter.limit, total, total_pages: Math.ceil(total / filter.limit) }
    );
  } catch (err) {
    next(err);
  }
});

searchesRouter.get('/sessions/:sessionId/map', async (req, res, next) => {
  try {
    const userId = req.user!.userId;
    const session = await assertSessionOwner(req.params.sessionId, userId);
    const batchIds = session.batches.map((b) => b.id);
    const filter = batchFilterSchema.parse(req.query);
    const where = buildBatchLeadWhere(batchIds, userId, filter);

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

searchesRouter.get('/sessions/:sessionId/analytics', async (req, res, next) => {
  try {
    const userId = req.user!.userId;
    const session = await assertSessionOwner(req.params.sessionId, userId);
    const filter = batchFilterSchema.parse(req.query);

    const perBatch = await Promise.all(
      session.batches.map(async (b) => {
        const where = buildBatchLeadWhere([b.id], userId, filter);
        const rows = await prisma.batchLead.findMany({
          where,
          include: {
            business: {
              select: {
                district: true,
                reviewsCount: true,
                website: true,
                phoneE164: true
              }
            }
          }
        });
        return {
          batch_id: b.id,
          keyword: b.keyword,
          total: rows.length,
          whitespace: calculateWhitespaceIndex(
            rows.map((r) => ({
              district: r.business.district,
              reviewsCount: r.business.reviewsCount,
              website: r.business.website
            }))
          ),
          umkm_tunggal: rows.filter((r) => r.businessScale === 'UMKM_Tunggal').length,
          jaringan_multi_cabang: rows.filter((r) => r.businessScale === 'Jaringan_Multi_Cabang')
            .length
        };
      })
    );

    sendSuccess(res, { per_batch: perBatch });
  } catch (err) {
    next(err);
  }
});

searchesRouter.get('/sessions/:sessionId/export.csv', async (req, res, next) => {
  try {
    const userId = req.user!.userId;
    const session = await assertSessionOwner(req.params.sessionId, userId);
    const batchIds = session.batches.map((b) => b.id);
    const filter = batchFilterSchema.parse(req.query);
    const where = buildBatchLeadWhere(batchIds, userId, filter);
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
    const filename = `dicarikan_sesi_${sanitizeCsvFilenamePart(session.location)}_${timestamp}.csv`;

    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.send(csvContent);
  } catch (err) {
    next(err);
  }
});
