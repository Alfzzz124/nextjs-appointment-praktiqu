import { describe, expect, it } from 'vitest';
import type { HasilItem, ItemUji, Status } from '../../scripts/maintenance/kontrak';
import { hitungVerdict, statusArea, statusTerburuk } from '../../scripts/maintenance/verdict';

const item = (id: string, kritis: boolean): ItemUji => ({
  id, area: id[0] as ItemUji['area'], judul: id, kritis, cara: 'otomatis', alasan: 'x',
});
const hasil = (id: string, status: Status): HasilItem => ({ id, status, deskripsi: 'x', bukti: [], oleh: 'script' });

const ITEMS = [item('A1', true), item('A2', false), item('J1', true)];

describe('hitungVerdict', () => {
  it('tanpa item sama sekali bukan aman', () => {
    expect(hitungVerdict([], []).verdict).toBe('aman_dengan_catatan');
  });

  it('aman hanya bila semua lolos', () => {
    const r = hitungVerdict(ITEMS, [hasil('A1', 'lolos'), hasil('A2', 'lolos'), hasil('J1', 'lolos')]);
    expect(r).toEqual({ verdict: 'aman', total: 3, lolos: 3, kritisGagal: 0, catatan: 0 });
  });

  it('non-kritis gagal → aman dengan catatan', () => {
    const r = hitungVerdict(ITEMS, [hasil('A1', 'lolos'), hasil('A2', 'gagal'), hasil('J1', 'lolos')]);
    expect(r.verdict).toBe('aman_dengan_catatan');
    expect(r.catatan).toBe(1);
  });

  it('kritis tidak diperiksa → aman dengan catatan, bukan aman', () => {
    const r = hitungVerdict(ITEMS, [hasil('A1', 'tidak_diperiksa'), hasil('A2', 'lolos'), hasil('J1', 'lolos')]);
    expect(r.verdict).toBe('aman_dengan_catatan');
  });

  it('satu kritis gagal → tidak aman', () => {
    const r = hitungVerdict(ITEMS, [hasil('A1', 'lolos'), hasil('A2', 'lolos'), hasil('J1', 'gagal')]);
    expect(r).toEqual({ verdict: 'tidak_aman', total: 3, lolos: 2, kritisGagal: 1, catatan: 0 });
  });

  it('item tanpa hasil dihitung tidak diperiksa', () => {
    const r = hitungVerdict(ITEMS, [hasil('A1', 'lolos'), hasil('A2', 'lolos')]);
    expect(r.verdict).toBe('aman_dengan_catatan');
    expect(r.lolos).toBe(2);
  });
});

describe('statusArea', () => {
  it('mengambil status terburuk di area itu saja', () => {
    expect(statusArea('A', ITEMS, [hasil('A1', 'catatan'), hasil('A2', 'lolos'), hasil('J1', 'gagal')])).toBe('catatan');
  });

  it('urutan keparahan: gagal > tidak_diperiksa > catatan > lolos', () => {
    expect(statusTerburuk(['lolos', 'catatan', 'tidak_diperiksa'])).toBe('tidak_diperiksa');
    expect(statusTerburuk(['tidak_diperiksa', 'gagal'])).toBe('gagal');
    expect(statusTerburuk([])).toBe('tidak_diperiksa');
  });
});
