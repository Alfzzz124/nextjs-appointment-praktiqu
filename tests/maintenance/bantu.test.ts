import { describe, expect, it } from 'vitest';
import { angka } from '../../scripts/maintenance/pemeriksa/bantu';

describe('angka', () => {
  it('null dan undefined jadi 0 (SUM tanpa baris)', () => {
    expect(angka(null)).toBe(0);
    expect(angka(undefined)).toBe(0);
  });

  it('string angka diubah ke number', () => {
    expect(angka('24')).toBe(24);
    expect(angka('0')).toBe(0);
    expect(angka('12.5')).toBe(12.5);
    expect(angka('-3')).toBe(-3);
  });

  it('data rusak dilempar, bukan jadi 0 yang tampak lolos', () => {
    expect(() => angka('')).toThrow(/Angka tidak valid dari server/);
    expect(() => angka('abc')).toThrow(/Angka tidak valid dari server/);
    expect(() => angka('1e2')).toThrow(/Angka tidak valid dari server/);
  });
});
