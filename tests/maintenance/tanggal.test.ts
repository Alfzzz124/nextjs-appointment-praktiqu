import { describe, expect, it } from 'vitest';
import { mingguIso, periodeMinggu, tanggalPanjang, tanggalWib } from '../../scripts/maintenance/tanggal';

describe('tanggal', () => {
  it('tanggalWib memakai UTC+7', () => {
    expect(tanggalWib(new Date('2026-12-06T17:30:00Z'))).toBe('2026-12-07');
    expect(tanggalWib(new Date('2026-12-06T16:59:00Z'))).toBe('2026-12-06');
  });

  it('mingguIso', () => {
    expect(mingguIso('2026-12-07')).toBe(50);
    expect(mingguIso('2026-01-01')).toBe(1);
    expect(mingguIso('2027-01-01')).toBe(53);
  });

  it('periodeMinggu = Senin s.d. Minggu sebelum tanggal laporan', () => {
    expect(periodeMinggu('2026-12-07')).toBe('30 Nov – 6 Des 2026');
    expect(periodeMinggu('2027-01-04')).toBe('28 Des 2026 – 3 Jan 2027');
  });

  it('tanggalPanjang', () => {
    expect(tanggalPanjang('2026-12-07')).toBe('Senin, 7 Desember 2026');
  });
});
