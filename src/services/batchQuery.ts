import { BusinessScale, Prisma } from '@prisma/client';
import { z } from 'zod';

export const batchFilterSchema = z.object({
  niche: z.string().trim().optional(),
  category: z.string().trim().optional(),
  q: z.string().trim().optional(),
  city: z.string().trim().optional(),
  district: z.string().trim().optional(),
  scale: z.enum(['UMKM Tunggal', 'Jaringan / Multi-Cabang']).optional(),
  min_reviews: z.coerce.number().int().min(0).optional(),
  has_phone: z
    .enum(['true', 'false'])
    .optional()
    .transform((v) => v === 'true'),
  needs_follow_up: z
    .enum(['true', 'false'])
    .optional()
    .transform((v) => v === 'true'),
  sort_by: z
    .enum(['name', 'rating', 'reviews_count', 'district', 'city', 'business_scale'])
    .optional()
    .default('reviews_count'),
  sort_dir: z.enum(['asc', 'desc']).optional().default('desc'),
  page: z.coerce.number().int().min(1).optional().default(1),
  limit: z.coerce.number().int().min(1).max(200).optional().default(10)
});

export type BatchFilterInput = z.infer<typeof batchFilterSchema>;

export function buildBatchLeadWhere(
  batchIds: string[],
  userId: string,
  filter: BatchFilterInput
): Prisma.BatchLeadWhereInput {
  const businessAnd: Prisma.BusinessWhereInput[] = [];
  const leadAnd: Prisma.LeadWhereInput[] = [{ userId }];

  if (filter.q) {
    businessAnd.push({
      OR: [
        { name: { contains: filter.q, mode: 'insensitive' } },
        { fullAddress: { contains: filter.q, mode: 'insensitive' } },
        { category: { contains: filter.q, mode: 'insensitive' } }
      ]
    });
  }

  if (filter.city) {
    businessAnd.push({ city: { equals: filter.city, mode: 'insensitive' } });
  }

  if (filter.district) {
    businessAnd.push({ district: { equals: filter.district, mode: 'insensitive' } });
  }

  if (filter.category) {
    businessAnd.push({ category: { equals: filter.category, mode: 'insensitive' } });
  }

  if (filter.min_reviews !== undefined && filter.min_reviews > 0) {
    businessAnd.push({ reviewsCount: { gte: filter.min_reviews } });
  }

  if (filter.has_phone) {
    businessAnd.push({ phoneE164: { not: null } });
  }

  if (filter.needs_follow_up) {
    leadAnd.push({
      followUpAt: { lte: new Date() },
      doNotContact: false
    });
  }

  const where: Prisma.BatchLeadWhereInput = {
    batchId: batchIds.length === 1 ? batchIds[0] : { in: batchIds },
    ...(filter.niche
      ? { batch: { keyword: { equals: filter.niche, mode: 'insensitive' } } }
      : {}),
    ...(filter.scale
      ? {
          businessScale:
            filter.scale === 'Jaringan / Multi-Cabang'
              ? BusinessScale.Jaringan_Multi_Cabang
              : BusinessScale.UMKM_Tunggal
        }
      : {}),
    ...(businessAnd.length > 0 ? { business: { AND: businessAnd } } : {}),
    lead: { AND: leadAnd }
  };

  return where;
}

export function buildBatchLeadOrderBy(
  sortBy: BatchFilterInput['sort_by'],
  sortDir: BatchFilterInput['sort_dir']
): Prisma.BatchLeadOrderByWithRelationInput {
  switch (sortBy) {
    case 'name':
      return { business: { name: sortDir } };
    case 'rating':
      return { business: { rating: sortDir } };
    case 'district':
      return { business: { district: sortDir } };
    case 'city':
      return { business: { city: sortDir } };
    case 'business_scale':
      return { businessScale: sortDir };
    case 'reviews_count':
    default:
      return { business: { reviewsCount: sortDir } };
  }
}

export function formatBusinessScale(scale: BusinessScale): string {
  return scale === BusinessScale.Jaringan_Multi_Cabang
    ? 'Jaringan / Multi-Cabang'
    : 'UMKM Tunggal';
}
