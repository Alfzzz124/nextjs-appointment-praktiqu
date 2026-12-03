import { describe, expect, it } from 'vitest';
import { periksaJ1, periksaJ2, periksaJ3, periksaJ4, umurBarisLog } from '../../scripts/maintenance/pemeriksa/otomatis';

import { buatKonteks } from './bantu-konteks';

describe('J1 reminder', () => {
  it('ambang 90% memakai rasio asli: 895/1000 (89.5%) jadi catatan, bukan lolos karena pembulatan', () => {
    const h = periksaJ1(buatKonteks({ sql: { j1_reminder: [{ status: 'complete', jumlah: '895' }, { status: 'failed', jumlah: '105' }] } }));
    expect(h.status).toBe('catatan');
    expect(h.metrik).toEqual({ total: 1000, selesai: 895, persen: 90 });
  });

  const j1 = (rows: Record<string, string>[]) => periksaJ1(buatKonteks({ sql: { j1_reminder: rows } }));

  it('lolos bila ≥ 90% complete (canceled tidak dihitung)', () => {
    const h = j1([{ status: 'complete', jumlah: '24' }, { status: 'failed', jumlah: '1' }, { status: 'canceled', jumlah: '9' }]);
    expect(h.status).toBe('lolos');
    expect(h.metrik).toEqual({ total: 25, selesai: 24, persen: 96 });
  });

  it('catatan bila di bawah 90%', () => {
    expect(j1([{ status: 'complete', jumlah: '8' }, { status: 'failed', jumlah: '2' }]).status).toBe('catatan');
  });

  it('gagal bila ada yang terjadwal tapi 0 complete', () => {
    expect(j1([{ status: 'pending', jumlah: '5' }]).status).toBe('gagal');
  });

  it('catatan bila tidak ada satu pun reminder terjadwal', () => {
    expect(j1([]).status).toBe('catatan');
  });
});

describe('J2 job macet', () => {
  it('baris yang dikembalikan tanpa kolom gagal melempar, tidak lolos', () => {
    expect(() => periksaJ2(buatKonteks({ sql: { j2_job: [{ hook: 'praktiqu_session_auto_complete', macet: '0', selesai: '0' }] } }))).toThrow(/Kolom gagal tidak ada/);
  });

  it('lolos dan menampilkan keempat hook meski tidak ada barisnya', () => {
    const h = periksaJ2(buatKonteks({ sql: { j2_job: [{ hook: 'praktiqu_booking_unpaid_cancel', macet: '0', gagal: '0', selesai: '5' }] } }));
    expect(h.status).toBe('lolos');
    const tabel = h.bukti[0];
    expect(tabel.jenis === 'tabel' && tabel.baris.length).toBe(4);
  });

  it('gagal bila ada yang macet atau gagal', () => {
    const h = periksaJ2(buatKonteks({ sql: { j2_job: [{ hook: 'praktiqu_session_auto_complete', macet: '3', gagal: '0', selesai: '0' }] } }));
    expect(h.status).toBe('gagal');
    expect(h.deskripsi).toContain('praktiqu_session_auto_complete');
  });

  it('catatan bila keempat hook tidak punya satu pun job selesai 7 hari terakhir', () => {
    const h = periksaJ2(buatKonteks({ sql: { j2_job: [] } }));
    expect(h.status).toBe('catatan');
    expect(h.deskripsi).toBe('Tidak ada satu pun job otomatis (auto-complete, auto-cancel, unpaid-cancel, pengingat approval) yang selesai 7 hari terakhir. Bisa wajar bila memang sepi, tapi gejala ini persis bug Juli–September.');
    expect(h.tindakLanjut).toBe('Cocokkan dengan jumlah janji minggu lalu. Bila ada janji yang seharusnya selesai atau batal otomatis, periksa penjadwalan Action Scheduler.');
    expect(h.bukti).toHaveLength(1);
  });

  it('lolos bila hanya satu hook yang selesai (selesai > 0), hook lain tidak ada', () => {
    const h = periksaJ2(buatKonteks({ sql: { j2_job: [{ hook: 'praktiqu_session_auto_complete', macet: '0', gagal: '0', selesai: '3' }] } }));
    expect(h.status).toBe('lolos');
  });
});

describe('J3 antrean', () => {
  it('tanpa baris melempar, tidak lolos', () => {
    expect(() => periksaJ3(buatKonteks({ sql: { j3_antrean: [] } }))).toThrow(/tepat 1 baris, dapat 0/);
  });

  it('baris tanpa kolom klaim_lama melempar', () => {
    expect(() => periksaJ3(buatKonteks({ sql: { j3_antrean: [{ macet: '0', gagal: '0' }] } }))).toThrow(/Kolom klaim_lama tidak ada/);
  });

  it('lolos bila semua nol, catatan bila ada yang tidak nol', () => {
    expect(periksaJ3(buatKonteks({ sql: { j3_antrean: [{ macet: '0', gagal: '0', klaim_lama: '0' }] } })).status).toBe('lolos');
    expect(periksaJ3(buatKonteks({ sql: { j3_antrean: [{ macet: '0', gagal: '0', klaim_lama: '2' }] } })).status).toBe('catatan');
  });
});

describe('J4 cron', () => {
  const sekarang = new Date('2026-12-07T01:00:00Z');
  const k = (jadwal: string, google: string) => buatKonteks({ sekarang, berkas: { j4_jadwal: jadwal, j4_google: google } });

  it('umurBarisLog membaca waktu dan kode HTTP', () => {
    expect(umurBarisLog('[2026-12-07T00:00:06+00:00] {"data":{}} HTTP 200', sekarang)).toEqual({ menit: 60, http: '200' });
    expect(umurBarisLog('sampah', sekarang)).toBeNull();
  });

  it('umurBarisLog: waktu 2 jam di masa depan dianggap tidak terbaca (null)', () => {
    expect(umurBarisLog('[2026-12-07T03:00:00+00:00] {} HTTP 200', sekarang)).toBeNull();
  });

  it('lolos bila kedua log segar dan HTTP 200', () => {
    expect(periksaJ4(k('[2026-12-07T00:00:06+00:00] {} HTTP 200', '[2026-12-06T00:00:03+00:00] {} HTTP 200')).status).toBe('lolos');
  });

  it('gagal bila log per jam berumur > 2 jam', () => {
    expect(periksaJ4(k('[2026-12-06T20:00:00+00:00] {} HTTP 200', '[2026-12-06T00:00:03+00:00] {} HTTP 200')).status).toBe('gagal');
  });

  it('gagal bila HTTP bukan 200, atau log kosong', () => {
    expect(periksaJ4(k('[2026-12-07T00:00:06+00:00] {} HTTP 503', '[2026-12-06T00:00:03+00:00] {} HTTP 200')).status).toBe('gagal');
    expect(periksaJ4(k('', '[2026-12-06T00:00:03+00:00] {} HTTP 200')).status).toBe('gagal');
  });
});
