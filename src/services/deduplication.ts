import { Business } from '@prisma/client';
import { prisma } from '../lib/prisma.js';
import { env } from '../lib/env.js';
import { analyticsConfig } from '../lib/config.js';
import { jaroWinkler, normalizeBusinessName } from '../utils/jaroWinkler.js';
import { haversineDistanceMeters } from '../utils/haversine.js';
import { normalizeIndonesianPhone } from '../utils/phone.js';
import { extractCustomDomain } from '../utils/domain.js';

export interface ScrapedBusinessInput {
  gmapsPlaceId: string | null;
  name: string;
  category: string;
  rating: number;
  reviewsCount: number;
  phoneRaw: string | null;
  website: string | null;
  gmapsUrl: string;
  district: string;
  city: string;
  fullAddress: string;
  latitude: number;
  longitude: number;
}

export function isBusinessStale(scrapedAt: Date, now = new Date()): boolean {
  const maxAgeMs = env.STALE_AFTER_DAYS * 24 * 60 * 60 * 1000;
  return now.getTime() - scrapedAt.getTime() > maxAgeMs;
}

/**
 * Find existing global business by gmaps_place_id or fallback (Jaro-Winkler >= 0.90 & distance <= 50m).
 */
export async function findMatchingBusiness(
  input: Pick<
    ScrapedBusinessInput,
    'gmapsPlaceId' | 'name' | 'district' | 'city' | 'latitude' | 'longitude'
  >
): Promise<Business | null> {
  if (input.gmapsPlaceId) {
    const byPlaceId = await prisma.business.findUnique({
      where: { gmapsPlaceId: input.gmapsPlaceId }
    });
    if (byPlaceId) return byPlaceId;
  }

  const normalized = normalizeBusinessName(input.name, [input.district, input.city]);
  const latDelta = 0.001; // ~111 meters
  const lngDelta = 0.001;

  const nearby = await prisma.business.findMany({
    where: {
      latitude: { gte: input.latitude - latDelta, lte: input.latitude + latDelta },
      longitude: { gte: input.longitude - lngDelta, lte: input.longitude + lngDelta }
    },
    take: 25
  });

  const { fallbackNameSimilarityThreshold, fallbackMaxDistanceMeters } =
    analyticsConfig.deduplication;

  for (const candidate of nearby) {
    const sim = jaroWinkler(normalized, candidate.normalizedName);
    if (sim < fallbackNameSimilarityThreshold) continue;
    const dist = haversineDistanceMeters(
      input.latitude,
      input.longitude,
      candidate.latitude,
      candidate.longitude
    );
    if (dist <= fallbackMaxDistanceMeters) {
      return candidate;
    }
  }

  return null;
}

/**
 * Check if a gmaps_place_id exists and is still fresh (< STALE_AFTER_DAYS).
 */
export async function getFreshBusinessByPlaceId(
  gmapsPlaceId: string | null
): Promise<Business | null> {
  if (!gmapsPlaceId) return null;
  const existing = await prisma.business.findUnique({
    where: { gmapsPlaceId }
  });
  if (!existing) return null;
  if (existing.latitude === -6.2 && existing.longitude === 106.816666) return null;
  return isBusinessStale(existing.scrapedAt) ? null : existing;
}

/**
 * Upsert global business (respecting staleness), ensure per-user Lead exists,
 * and link to BatchLeads immediately (incremental save).
 */
export async function saveScrapedBusinessToBatch(params: {
  batchId: string;
  userId: string;
  input: ScrapedBusinessInput;
}): Promise<{ businessId: string; leadId: string; isNewLink: boolean }> {
  const { batchId, userId, input } = params;
  const normalizedName = normalizeBusinessName(input.name, [input.district, input.city]);
  const phone = normalizeIndonesianPhone(input.phoneRaw);
  const customDomain = extractCustomDomain(input.website);

  let business = await findMatchingBusiness(input);

  if (!business) {
    business = await prisma.business.create({
      data: {
        gmapsPlaceId: input.gmapsPlaceId,
        name: input.name,
        normalizedName,
        category: input.category || 'Umum',
        rating: input.rating,
        reviewsCount: input.reviewsCount,
        phoneRaw: phone.phoneRaw,
        phoneE164: phone.phoneE164,
        phoneIsMobile: phone.phoneIsMobile,
        website: input.website,
        customDomain,
        gmapsUrl: input.gmapsUrl,
        district: input.district,
        city: input.city,
        fullAddress: input.fullAddress,
        latitude: input.latitude,
        longitude: input.longitude,
        scrapedAt: new Date()
      }
    });
  } else if (isBusinessStale(business.scrapedAt)) {
    business = await prisma.business.update({
      where: { id: business.id },
      data: {
        gmapsPlaceId: business.gmapsPlaceId ?? input.gmapsPlaceId,
        name: input.name,
        normalizedName,
        category: input.category || business.category,
        rating: input.rating,
        reviewsCount: input.reviewsCount,
        phoneRaw: phone.phoneRaw,
        phoneE164: phone.phoneE164,
        phoneIsMobile: phone.phoneIsMobile,
        website: input.website,
        customDomain,
        gmapsUrl: input.gmapsUrl,
        district: input.district,
        city: input.city,
        fullAddress: input.fullAddress,
        latitude: input.latitude,
        longitude: input.longitude,
        scrapedAt: new Date()
      }
    });
  }

  const lead = await prisma.lead.upsert({
    where: {
      userId_businessId: {
        userId,
        businessId: business.id
      }
    },
    create: {
      userId,
      businessId: business.id
    },
    update: {}
  });

  const existingBatchLead = await prisma.batchLead.findUnique({
    where: {
      batchId_businessId: {
        batchId,
        businessId: business.id
      }
    }
  });

  let isNewLink = false;
  if (!existingBatchLead) {
    await prisma.batchLead.create({
      data: {
        batchId,
        businessId: business.id,
        leadId: lead.id
      }
    });
    isNewLink = true;
  }

  return { businessId: business.id, leadId: lead.id, isNewLink };
}
