import { describe, expect, it } from 'vitest';
import { buildCsvDocument } from '../src/utils/csv.js';
import { extractCustomDomain } from '../src/utils/domain.js';
import { haversineDistanceMeters } from '../src/utils/haversine.js';
import { jaroWinkler, normalizeBusinessName } from '../src/utils/jaroWinkler.js';
import { normalizeIndonesianPhone } from '../src/utils/phone.js';
import { parseIndonesianAddress } from '../src/worker/addressParser.js';
import { planScrapeTasks } from '../src/services/locationTiling.js';

describe('Domain & Phone & Text Utilities', () => {
  it('normalizes Indonesian mobile and landline numbers correctly', () => {
    const mobile1 = normalizeIndonesianPhone('0812-3456-7890');
    expect(mobile1.phoneE164).toBe('6281234567890');
    expect(mobile1.phoneIsMobile).toBe(true);

    const mobile2 = normalizeIndonesianPhone('+62 857 1234 5678');
    expect(mobile2.phoneE164).toBe('6285712345678');
    expect(mobile2.phoneIsMobile).toBe(true);

    const landline = normalizeIndonesianPhone('(0274) 512345');
    expect(landline.phoneE164).toBe('62274512345');
    expect(landline.phoneIsMobile).toBe(false);

    const empty = normalizeIndonesianPhone('');
    expect(empty.phoneE164).toBeNull();
    expect(empty.phoneIsMobile).toBe(false);

    // Test resilient extraction from address/card concatenated text
    const dirty1 = normalizeIndonesianPhone('Jl. Danurejan DN III No.3740811-2936-885');
    expect(dirty1.phoneE164).toBe('628112936885');
    expect(dirty1.phoneIsMobile).toBe(true);

    const dirty2 = normalizeIndonesianPhone('Sapen, GK I No.471, RT.27/RW.080812-2698-3104');
    expect(dirty2.phoneE164).toBe('6281226983104');
    expect(dirty2.phoneIsMobile).toBe(true);

    const dirty3 = normalizeIndonesianPhone('CASAKITA 1 Kost4,5(211)Hotel0819-9629-9990');
    expect(dirty3.phoneE164).toBe('6281996299990');
    expect(dirty3.phoneIsMobile).toBe(true);
  });

  it('excludes generic domains and extracts custom domains', () => {
    expect(extractCustomDomain('https://www.instagram.com/kopi')).toBeNull();
    expect(extractCustomDomain('https://linktr.ee/warung')).toBeNull();
    expect(extractCustomDomain('https://www.kopijogja.co.id/menu')).toBe('kopijogja.co.id');
  });

  it('normalizes business names and computes Jaro-Winkler similarity', () => {
    const norm = normalizeBusinessName('Kopi Kenangan - Cabang Depok 2', ['Depok', 'Sleman']);
    expect(norm).toBe('kopi kenangan');
    expect(jaroWinkler('kopi kenangan', 'kopi kenangan')).toBe(1);
    expect(jaroWinkler('mie gacoan', 'mie gacoan')).toBeGreaterThanOrEqual(0.92);
  });

  it('computes Haversine distance accurately', () => {
    const same = haversineDistanceMeters(-7.75, 110.38, -7.75, 110.38);
    expect(same).toBe(0);

    const near = haversineDistanceMeters(-7.75, 110.38, -7.7503, 110.38);
    expect(near).toBeGreaterThan(20);
    expect(near).toBeLessThan(50);
  });

  it('builds CSV with UTF-8 BOM, phone as text, and formula injection defense', () => {
    const csv = buildCsvDocument(
      ['Nama', 'Telepon'],
      [
        [{ value: '=CMD()' }, { value: '6281234567890', forceText: true }]
      ]
    );

    expect(csv.startsWith('\uFEFF')).toBe(true);
    expect(csv).toContain(`"'=CMD()"`);
    expect(csv).toContain(`"=""6281234567890"""`);
  });

  it('parses Indonesian address and falls back to task hints', () => {
    const parsed = parseIndonesianAddress(
      'Jl. Kaliurang KM 7, Condongcatur, Kec. Depok, Kabupaten Sleman, DIY 55283',
      'Mlati',
      'Sleman'
    );
    expect(parsed.district).toBe('Depok');
    expect(parsed.city).toBe('Kabupaten Sleman');

    const fallback = parseIndonesianAddress('Jl. Sudirman No. 1', 'Depok', 'Sleman');
    expect(fallback.district).toBe('Depok');
    expect(fallback.city).toBe('Sleman');
  });

  it('plans per-kecamatan scrape tasks for known kota/kabupaten', () => {
    const tasks = planScrapeTasks('kedai kopi', 'Sleman');
    expect(tasks.length).toBeGreaterThan(10);
    expect(tasks[0].queryText).toContain('kedai kopi di ');
  });
});
