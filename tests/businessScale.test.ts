import { BusinessScale } from '@prisma/client';
import { describe, expect, it } from 'vitest';
import { classifyBusinessScales } from '../src/services/businessScale.js';

describe('classifyBusinessScales', () => {
  it('classifies >= 2 entities sharing a custom domain as Jaringan / Multi-Cabang', () => {
    const map = classifyBusinessScales([
      { businessId: 'b1', normalizedName: 'kopi kenangan', category: 'Kafe', customDomain: 'kopikenangan.com' },
      { businessId: 'b2', normalizedName: 'kenangan coffee', category: 'Kafe', customDomain: 'kopikenangan.com' },
      { businessId: 'b3', normalizedName: 'warung kopi pak budi', category: 'Kafe', customDomain: null }
    ]);

    expect(map.get('b1')).toBe(BusinessScale.Jaringan_Multi_Cabang);
    expect(map.get('b2')).toBe(BusinessScale.Jaringan_Multi_Cabang);
    expect(map.get('b3')).toBe(BusinessScale.UMKM_Tunggal);
  });

  it('keeps 2 similar-named businesses without shared domain as UMKM Tunggal', () => {
    const map = classifyBusinessScales([
      { businessId: 'b1', normalizedName: 'toko berkah', category: 'Toko Kelontong', customDomain: null },
      { businessId: 'b2', normalizedName: 'toko berkah', category: 'Toko Kelontong', customDomain: null }
    ]);

    expect(map.get('b1')).toBe(BusinessScale.UMKM_Tunggal);
    expect(map.get('b2')).toBe(BusinessScale.UMKM_Tunggal);
  });

  it('classifies >= 3 entities with similar normalizedName and same category as Jaringan / Multi-Cabang', () => {
    const map = classifyBusinessScales([
      { businessId: 'b1', normalizedName: 'mie gacoan', category: 'Restoran', customDomain: null },
      { businessId: 'b2', normalizedName: 'mie gacoan', category: 'Restoran', customDomain: null },
      { businessId: 'b3', normalizedName: 'mie gacoan', category: 'Restoran', customDomain: null },
      { businessId: 'b4', normalizedName: 'mie gacoan', category: 'Kafe', customDomain: null }
    ]);

    expect(map.get('b1')).toBe(BusinessScale.Jaringan_Multi_Cabang);
    expect(map.get('b2')).toBe(BusinessScale.Jaringan_Multi_Cabang);
    expect(map.get('b3')).toBe(BusinessScale.Jaringan_Multi_Cabang);
    expect(map.get('b4')).toBe(BusinessScale.UMKM_Tunggal);
  });
});
