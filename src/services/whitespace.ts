import { analyticsConfig } from '../lib/config.js';
import { hasCustomWebsite } from '../utils/domain.js';

export type WhitespaceCategory =
  | 'Peluang Tinggi (Whitespace)'
  | 'Potensial'
  | 'Kompetitif / Padat';

export interface WhitespaceBusinessInput {
  district: string;
  reviewsCount: number;
  website: string | null;
}

export interface DistrictWhitespaceRow {
  district: string;
  businessCount: number;
  avgReviews: number;
  pctWithoutWebsite: number;
  demandRaw: number;
  supplyRaw: number;
  digitalGapRaw: number;
  demandNorm: number;
  supplyNorm: number;
  digitalGapNorm: number;
  whitespaceScore: number;
  category: WhitespaceCategory;
  limitedData: boolean;
}

export interface WhitespaceResult {
  rows: DistrictWhitespaceRow[];
  singleDistrictOnly: boolean;
  note: string | null;
}

function minMaxNormalize(value: number, min: number, max: number, invert = false): number {
  if (max === min) return 0.5;
  const ratio = (value - min) / (max - min);
  return invert ? 1 - ratio : ratio;
}

export function classifyWhitespaceScore(score: number): WhitespaceCategory {
  const { highOpportunity, potential } = analyticsConfig.whitespace.thresholds;
  if (score >= highOpportunity) return 'Peluang Tinggi (Whitespace)';
  if (score >= potential) return 'Potensial';
  return 'Kompetitif / Padat';
}

/**
 * Calculate Whitespace & Demand-to-Supply index per district within a single batch (PRD 3.3B).
 */
export function calculateWhitespaceIndex(businesses: WhitespaceBusinessInput[]): WhitespaceResult {
  if (businesses.length === 0) {
    return { rows: [], singleDistrictOnly: false, note: null };
  }

  const grouped = new Map<
    string,
    { count: number; totalReviews: number; withoutWebsiteCount: number }
  >();

  for (const b of businesses) {
    const key = b.district.trim() || 'Tidak Diketahui';
    const current = grouped.get(key) ?? {
      count: 0,
      totalReviews: 0,
      withoutWebsiteCount: 0
    };
    current.count += 1;
    current.totalReviews += Math.max(0, b.reviewsCount || 0);
    if (!hasCustomWebsite(b.website)) {
      current.withoutWebsiteCount += 1;
    }
    grouped.set(key, current);
  }

  const rawEntries = Array.from(grouped.entries()).map(([district, stats]) => {
    const avgReviews = stats.totalReviews / stats.count;
    const demandRaw = Math.log(1 + avgReviews);
    const supplyRaw = stats.count;
    const digitalGapRaw = (stats.withoutWebsiteCount / stats.count) * 100;

    return {
      district,
      businessCount: stats.count,
      avgReviews,
      pctWithoutWebsite: digitalGapRaw,
      demandRaw,
      supplyRaw,
      digitalGapRaw
    };
  });

  const dMin = Math.min(...rawEntries.map((r) => r.demandRaw));
  const dMax = Math.max(...rawEntries.map((r) => r.demandRaw));
  const sMin = Math.min(...rawEntries.map((r) => r.supplyRaw));
  const sMax = Math.max(...rawEntries.map((r) => r.supplyRaw));
  const gMin = Math.min(...rawEntries.map((r) => r.digitalGapRaw));
  const gMax = Math.max(...rawEntries.map((r) => r.digitalGapRaw));

  const { demand: wD, supply: wS, digitalGap: wG } = analyticsConfig.whitespace.weights;
  const minReliable = analyticsConfig.whitespace.minBusinessesForReliable;

  const rows: DistrictWhitespaceRow[] = rawEntries
    .map((entry) => {
      const demandNorm = minMaxNormalize(entry.demandRaw, dMin, dMax, false);
      const supplyNorm = minMaxNormalize(entry.supplyRaw, sMin, sMax, true);
      const digitalGapNorm = minMaxNormalize(entry.digitalGapRaw, gMin, gMax, false);

      const whitespaceScore = Number(
        (100 * (wD * demandNorm + wS * supplyNorm + wG * digitalGapNorm)).toFixed(2)
      );

      return {
        district: entry.district,
        businessCount: entry.businessCount,
        avgReviews: Number(entry.avgReviews.toFixed(2)),
        pctWithoutWebsite: Number(entry.pctWithoutWebsite.toFixed(2)),
        demandRaw: Number(entry.demandRaw.toFixed(4)),
        supplyRaw: entry.supplyRaw,
        digitalGapRaw: Number(entry.digitalGapRaw.toFixed(2)),
        demandNorm: Number(demandNorm.toFixed(4)),
        supplyNorm: Number(supplyNorm.toFixed(4)),
        digitalGapNorm: Number(digitalGapNorm.toFixed(4)),
        whitespaceScore,
        category: classifyWhitespaceScore(whitespaceScore),
        limitedData: entry.businessCount < minReliable
      };
    })
    .sort((a, b) => b.whitespaceScore - a.whitespaceScore);

  const singleDistrictOnly = rows.length === 1;
  return {
    rows,
    singleDistrictOnly,
    note: singleDistrictOnly
      ? 'Perbandingan tidak tersedia, hanya satu kecamatan'
      : null
  };
}
