import { describe, expect, it } from 'vitest';
import { angka, satuBaris, wajib } from '../../scripts/maintenance/pemeriksa/bantu';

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

describe('satuBaris', () => {
  it('mengembalikan baris tunggal', () => {
    expect(satuBaris([{ a: '1' }], 'q')).toEqual({ a: '1' });
  });

  it('melempar bila 0 baris', () => {
    expect(() => satuBaris([], 'q')).toThrow(/Kueri q harus mengembalikan tepat 1 baris, dapat 0\./);
  });

  it('melempar bila 2 baris', () => {
    expect(() => satuBaris([{ a: '1' }, { a: '2' }], 'q')).toThrow(/dapat 2\./);
  });
});

describe('wajib', () => {
  it('kolom ada dan angka: dikembalikan sebagai number', () => {
    expect(wajib({ macet: '7' }, 'macet')).toBe(7);
  });

  it('kolom ada tapi null: 0 (SUM tanpa baris)', () => {
    expect(wajib({ macet: null }, 'macet')).toBe(0);
  });

  it('kolom tidak ada: melempar', () => {
    expect(() => wajib({ gagal: '0' }, 'macet')).toThrow('Kolom macet tidak ada di hasil kueri.');
  });
});
