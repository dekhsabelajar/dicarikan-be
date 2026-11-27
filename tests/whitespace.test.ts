import { describe, expect, it } from 'vitest';
import { calculateWhitespaceIndex } from '../src/services/whitespace.js';

describe('calculateWhitespaceIndex', () => {
  it('returns score 50 and comparison note when batch has only 1 district', () => {
    const result = calculateWhitespaceIndex([
      { district: 'Depok', reviewsCount: 20, website: null },
      { district: 'Depok', reviewsCount: 40, website: 'https://instagram.com/kopi' }
    ]);

    expect(result.singleDistrictOnly).toBe(true);
    expect(result.note).toBe('Perbandingan tidak tersedia, hanya satu kecamatan');
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0].whitespaceScore).toBe(50);
    expect(result.rows[0].limitedData).toBe(true);
    expect(result.rows[0].pctWithoutWebsite).toBe(100);
  });

  it('computes exact min-max normalized scores across multiple districts', () => {
    const result = calculateWhitespaceIndex([
      // District A: 1 business, 99 reviews -> D = ln(100), S = 1, G = 100% (no website)
      { district: 'Kecamatan A', reviewsCount: 99, website: null },
      // District B: 3 businesses, 0 reviews -> D = ln(1)=0, S = 3, G = 0% (all custom websites)
      { district: 'Kecamatan B', reviewsCount: 0, website: 'https://tokob1.co.id' },
      { district: 'Kecamatan B', reviewsCount: 0, website: 'https://tokob2.co.id' },
      { district: 'Kecamatan B', reviewsCount: 0, website: 'https://tokob3.co.id' }
    ]);

    expect(result.singleDistrictOnly).toBe(false);
    expect(result.rows[0].district).toBe('Kecamatan A');
    expect(result.rows[0].whitespaceScore).toBe(100);
    expect(result.rows[0].category).toBe('Peluang Tinggi (Whitespace)');
    expect(result.rows[0].limitedData).toBe(true);

    expect(result.rows[1].district).toBe('Kecamatan B');
    expect(result.rows[1].whitespaceScore).toBe(0);
    expect(result.rows[1].category).toBe('Kompetitif / Padat');
    expect(result.rows[1].limitedData).toBe(false);
  });

  it('treats generic social/marketplace domains as without website', () => {
    const result = calculateWhitespaceIndex([
      { district: 'A', reviewsCount: 10, website: 'https://linktr.ee/kedai' },
      { district: 'A', reviewsCount: 10, website: 'https://gofood.co.id/kedai' },
      { district: 'B', reviewsCount: 10, website: 'https://kedaikopi.id' }
    ]);

    const rowA = result.rows.find((r) => r.district === 'A')!;
    const rowB = result.rows.find((r) => r.district === 'B')!;
    expect(rowA.pctWithoutWebsite).toBe(100);
    expect(rowB.pctWithoutWebsite).toBe(0);
  });
});
