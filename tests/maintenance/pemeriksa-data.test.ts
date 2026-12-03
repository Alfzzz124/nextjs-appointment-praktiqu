import { describe, expect, it } from 'vitest';
import { periksaD1, periksaD2, periksaD3, periksaD4, periksaG1, periksaP3 } from '../../scripts/maintenance/pemeriksa/data';
import { buatKonteks } from './bantu-konteks';

const k = (id: string, rows: Record<string, string | null>[]) => buatKonteks({ sql: { [id]: rows } });

describe('data', () => {
  it('D1: kosong lolos, ada baris catatan dengan jumlah', () => {
    expect(periksaD1(k('d1_pending_lewat', [])).status).toBe('lolos');
    const h = periksaD1(k('d1_pending_lewat', [{ janji: '1', psikolog: '34', klinik: '43', tanggal: '2026-11-01' }]));
    expect(h.status).toBe('catatan');
    expect(h.metrik).toEqual({ jumlah: 1 });
  });

  it('D1: 200 baris ditulis "200+"', () => {
    const rows = Array.from({ length: 200 }, (_, i) => ({ janji: String(i), psikolog: '1', klinik: '1', tanggal: '2026-01-01' }));
    expect(periksaD1(k('d1_pending_lewat', rows)).deskripsi).toContain('200+');
  });

  it('D2: ada bentrok → gagal (kritis)', () => {
    expect(periksaD2(k('d2_bentrok', [])).status).toBe('lolos');
    expect(periksaD2(k('d2_bentrok', [{ janji_a: '1', janji_b: '2', psikolog: '34', tanggal: '2026-12-08', mulai_a: '09:00', mulai_b: '09:30' }])).status).toBe('gagal');
  });

  it('D3 dan D4: ada baris → catatan', () => {
    expect(periksaD3(k('d3_tanpa_harga', [{ janji: '1', psikolog: '1', klinik: '1', layanan: '9', tanggal: '2026-12-08' }])).status).toBe('catatan');
    expect(periksaD4(k('d4_approval_lama', [{ janji: '1', psikolog: '34', umur_jam: '30' }])).status).toBe('catatan');
  });

  it('P3: pembayaran nyangkut → gagal', () => {
    expect(periksaP3(k('p3_bayar_nyangkut', [])).status).toBe('lolos');
    expect(periksaP3(k('p3_bayar_nyangkut', [{ order_wc: '5', janji: '1', dibayar_utc: '2026-12-05 10:00' }])).status).toBe('gagal');
  });

  it('G1: catatan bila ada koneksi tidak aktif atau error minggu ini, tanpa email di bukti', () => {
    const ok = { nama: 'A', status: 'active', error_terakhir_utc: null, error_minggu_ini: '0' };
    expect(periksaG1(k('g1_google', [ok])).status).toBe('lolos');
    const h = periksaG1(k('g1_google', [ok, { nama: 'Dianda', status: 'revoked', error_terakhir_utc: '2026-11-19 12:52', error_minggu_ini: '0' }]));
    expect(h.status).toBe('catatan');
    expect(h.deskripsi).toContain('Dianda');
    expect(JSON.stringify(h.bukti)).not.toContain('@');
  });
});
