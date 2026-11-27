/**
 * Extract Indonesian Kecamatan (district) and Kota/Kabupaten (city) from Google Maps full address.
 * Falls back to task-level hints when parsing is inconclusive (PRD 3.2).
 */
export function parseIndonesianAddress(
  fullAddress: string,
  districtHint: string | null,
  cityHint: string | null
): { district: string; city: string } {
  const clean = fullAddress.trim();
  let district = '';
  let city = '';

  // Match "Kec. <Name>" or "Kecamatan <Name>"
  const kecMatch = clean.match(/\b(?:Kecamatan|Kec\.?)\s+([A-Za-zÀ-ÖØ-öø-ÿ\s.-]+?)(?:,|$)/i);
  if (kecMatch?.[1]) {
    district = kecMatch[1].trim();
  }

  // Match "Kota <Name>" or "Kabupaten <Name>" or "Kab. <Name>"
  const cityMatch = clean.match(
    /\b((?:Kota|Kabupaten|Kab\.?)\s+[A-Za-zÀ-ÖØ-öø-ÿ\s.-]+?)(?:,|\d{5}|$)/i
  );
  if (cityMatch?.[1]) {
    city = cityMatch[1].replace(/\bKab\.?\b/i, 'Kabupaten').trim();
  }

  // Fallback: comma-separated segments from right (Indonesia addresses often end with: ..., Kecamatan, Kota/Kab, Provinsi KodePos)
  if (!district || !city) {
    const segments = clean
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);

    if (!district && segments.length >= 4) {
      const candidate = segments[segments.length - 3]
        .replace(/^(?:Kecamatan|Kec\.?)\s+/i, '')
        .trim();
      if (candidate && !/\d{5}/.test(candidate)) {
        district = candidate;
      }
    }

    if (!city && segments.length >= 3) {
      const candidate = segments[segments.length - 2].replace(/\d{5}/g, '').trim();
      if (candidate) {
        city = candidate;
      }
    }
  }

  return {
    district: district || districtHint || 'Tidak Diketahui',
    city: city || cityHint || 'Tidak Diketahui'
  };
}
