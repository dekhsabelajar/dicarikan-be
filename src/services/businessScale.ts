import { BusinessScale } from '@prisma/client';
import { analyticsConfig } from '../lib/config.js';
import { jaroWinkler } from '../utils/jaroWinkler.js';

export interface ScaleCandidate {
  businessId: string;
  normalizedName: string;
  category: string;
  customDomain: string | null;
}

/**
 * Classify businesses in a single batch as UMKM Tunggal or Jaringan / Multi-Cabang (PRD 3.3C).
 * Rules:
 * 1. Same custom_domain: >= 2 entities in the batch share the same customDomain.
 * 2. Same brand name: >= 3 entities in the batch have Jaro-Winkler >= 0.92 on normalizedName AND same category.
 */
export function classifyBusinessScales(
  candidates: ScaleCandidate[]
): Map<string, BusinessScale> {
  const result = new Map<string, BusinessScale>();
  for (const item of candidates) {
    result.set(item.businessId, BusinessScale.UMKM_Tunggal);
  }

  if (candidates.length < 2) {
    return result;
  }

  const {
    minEntitiesSameDomain,
    minEntitiesSameBrand,
    brandNameSimilarityThreshold
  } = analyticsConfig.businessScale;

  // Rule 1: Same custom domain
  const domainGroups = new Map<string, string[]>();
  for (const item of candidates) {
    if (!item.customDomain) continue;
    const key = item.customDomain.toLowerCase();
    const list = domainGroups.get(key) ?? [];
    list.push(item.businessId);
    domainGroups.set(key, list);
  }

  for (const businessIds of domainGroups.values()) {
    if (businessIds.length >= minEntitiesSameDomain) {
      for (const id of businessIds) {
        result.set(id, BusinessScale.Jaringan_Multi_Cabang);
      }
    }
  }

  // Rule 2: Same brand name (>= 3 entities, Jaro-Winkler >= 0.92, same category)
  const byCategory = new Map<string, ScaleCandidate[]>();
  for (const item of candidates) {
    const catKey = item.category.trim().toLowerCase();
    const list = byCategory.get(catKey) ?? [];
    list.push(item);
    byCategory.set(catKey, list);
  }

  for (const group of byCategory.values()) {
    if (group.length < minEntitiesSameBrand) continue;

    // Build connected components where similarity >= threshold
    const visited = new Array<boolean>(group.length).fill(false);

    for (let i = 0; i < group.length; i++) {
      if (visited[i]) continue;
      const component: number[] = [];
      const queue: number[] = [i];
      visited[i] = true;

      while (queue.length > 0) {
        const curr = queue.shift()!;
        component.push(curr);
        for (let j = 0; j < group.length; j++) {
          if (visited[j]) continue;
          const sim = jaroWinkler(group[curr].normalizedName, group[j].normalizedName);
          if (sim >= brandNameSimilarityThreshold) {
            visited[j] = true;
            queue.push(j);
          }
        }
      }

      if (component.length >= minEntitiesSameBrand) {
        for (const idx of component) {
          result.set(group[idx].businessId, BusinessScale.Jaringan_Multi_Cabang);
        }
      }
    }
  }

  return result;
}
