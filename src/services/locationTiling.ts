import { INDONESIA_DISTRICTS } from '../data/indonesiaDistricts.js';

export interface BoundingBox {
  minLat: number;
  maxLat: number;
  minLng: number;
  maxLng: number;
  depth?: number;
}

export interface PlannedScrapeTask {
  queryText: string;
  districtHint: string | null;
  cityHint: string | null;
  bbox: BoundingBox | null;
}

function normalizeCityKey(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/\b(kota|kabupaten|kab\.?)\b/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Generate initial ScrapeTasks for a keyword + location (PRD 3.2 tiling).
 * If location matches a known city/kabupaten, breaks into per-kecamatan queries.
 * Otherwise creates a single query for the location (which can later be grid-split if ~120 results).
 */
export function planScrapeTasks(keyword: string, location: string): PlannedScrapeTask[] {
  const cleanKeyword = keyword.trim();
  const cleanLocation = location.trim();
  const normalizedLoc = normalizeCityKey(cleanLocation);

  // Check exact match or suffix match (e.g. "Sleman, DIY" -> "sleman")
  const parts = cleanLocation.split(',').map((p) => normalizeCityKey(p));
  let matchedCityKey: string | null = null;

  if (INDONESIA_DISTRICTS[normalizedLoc]) {
    matchedCityKey = normalizedLoc;
  } else if (parts.length === 1 && INDONESIA_DISTRICTS[parts[0]]) {
    matchedCityKey = parts[0];
  }

  if (matchedCityKey) {
    const districts = INDONESIA_DISTRICTS[matchedCityKey];
    return [
      {
        queryText: `${cleanKeyword} di ${cleanLocation}`,
        districtHint: null,
        cityHint: cleanLocation,
        bbox: null
      },
      ...districts.map((district) => ({
        queryText: `${cleanKeyword} di ${district}, ${cleanLocation}`,
        districtHint: district,
        cityHint: cleanLocation,
        bbox: null
      }))
    ];
  }

  // If user typed "Depok, Sleman", extract districtHint="Depok", cityHint="Sleman"
  const rawParts = cleanLocation.split(',').map((p) => p.trim()).filter(Boolean);
  const districtHint = rawParts.length >= 2 ? rawParts[0] : null;
  const cityHint = rawParts.length >= 2 ? rawParts.slice(1).join(', ') : cleanLocation;

  return [
    {
      queryText: `${cleanKeyword} ${cleanLocation}`,
      districtHint,
      cityHint,
      bbox: null
    }
  ];
}

/**
 * Split a bounding box into 4 quadrants when Google Maps hits ~120 result cap.
 */
export function subdivideBoundingBox(bbox: BoundingBox): BoundingBox[] {
  const nextDepth = (bbox.depth ?? 0) + 1;
  const midLat = (bbox.minLat + bbox.maxLat) / 2;
  const midLng = (bbox.minLng + bbox.maxLng) / 2;

  return [
    { minLat: bbox.minLat, maxLat: midLat, minLng: bbox.minLng, maxLng: midLng, depth: nextDepth },
    { minLat: bbox.minLat, maxLat: midLat, minLng: midLng, maxLng: bbox.maxLng, depth: nextDepth },
    { minLat: midLat, maxLat: bbox.maxLat, minLng: bbox.minLng, maxLng: midLng, depth: nextDepth },
    { minLat: midLat, maxLat: bbox.maxLat, minLng: midLng, maxLng: bbox.maxLng, depth: nextDepth }
  ];
}
