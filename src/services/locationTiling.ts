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

  // Check exact match on full string (e.g. "sleman" or "jakarta selatan")
  if (INDONESIA_DISTRICTS[normalizedLoc]) {
    const districts = INDONESIA_DISTRICTS[normalizedLoc];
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

  const rawParts = cleanLocation.split(',').map((p) => p.trim()).filter(Boolean);
  const normalizedParts = rawParts.map((p) => normalizeCityKey(p));

  // If 2 parts and first part is NOT in INDONESIA_DISTRICTS but second part IS (e.g. "Depok, Sleman")
  if (
    rawParts.length === 2 &&
    !INDONESIA_DISTRICTS[normalizedParts[0]] &&
    INDONESIA_DISTRICTS[normalizedParts[1]]
  ) {
    return [
      {
        queryText: `${cleanKeyword} di ${rawParts[0]}, ${rawParts[1]}`,
        districtHint: rawParts[0],
        cityHint: rawParts[1],
        bbox: null
      }
    ];
  }

  // If one or more parts match INDONESIA_DISTRICTS (e.g. "Yogyakarta, Sleman, Klaten")
  const matchedCityEntries = rawParts
    .map((city, idx) => ({ city, norm: normalizedParts[idx] }))
    .filter((entry) => Boolean(INDONESIA_DISTRICTS[entry.norm]));

  if (matchedCityEntries.length > 0) {
    const tasks: PlannedScrapeTask[] = [];
    for (const entry of matchedCityEntries) {
      const districts = INDONESIA_DISTRICTS[entry.norm];
      tasks.push({
        queryText: `${cleanKeyword} di ${entry.city}`,
        districtHint: null,
        cityHint: entry.city,
        bbox: null
      });
      if (districts) {
        for (const district of districts) {
          tasks.push({
            queryText: `${cleanKeyword} di ${district}, ${entry.city}`,
            districtHint: district,
            cityHint: entry.city,
            bbox: null
          });
        }
      }
    }
    return tasks;
  }

  // Fallback: If user typed custom location, extract districtHint and cityHint if possible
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
