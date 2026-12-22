import { describe, expect, it } from 'vitest';
import { PEMERIKSA } from '../../scripts/maintenance/pemeriksa';
import { ambilCommitLive, periksaA3, periksaS1, periksaS2, periksaS3, waktuErrorLogWp } from '../../scripts/maintenance/pemeriksa/server';
import { buatKonteks } from './bantu-konteks';

describe('A3 plugin', () => {
  const k = (aktif: string, versi: string, http: string) =>
    buatKonteks({ sql: { a3_plugin: [{ aktif }] }, berkas: { a3_versi: ` * Version:           ${versi}`, a3_http: http } });

  it('lolos bila aktif, versi sesuai, HTTP 200', () => expect(periksaA3(k('1', '1.8.6', '200')).status).toBe('lolos'));
  it('gagal bila plugin tidak aktif', () => expect(periksaA3(k('0', '1.8.6', '200')).status).toBe('gagal'));
  it('gagal bila WordPress tidak menjawab 200', () => expect(periksaA3(k('1', '1.8.6', '503')).status).toBe('gagal'));
  it('catatan bila versi berbeda dari config', () => expect(periksaA3(k('1', '1.8.7', '200')).status).toBe('catatan'));
});

describe('S1 versi live', () => {
  it('ambilCommitLive', () => {
    expect(ambilCommitLive('Checking out commit a51ae17')).toBe('a51ae17');
    expect(ambilCommitLive('')).toBeNull();
    expect(ambilCommitLive(undefined)).toBeNull();
  });

  it('lolos bila hash live adalah awalan hash main', () => {
    const k = buatKonteks({ berkas: { s1_build: 'Checking out commit a51ae17' }, mainHash: 'a51ae17' + '0'.repeat(33) });
    expect(periksaS1(k).status).toBe('lolos');
  });

  it('catatan bila berbeda', () => {
    const k = buatKonteks({ berkas: { s1_build: 'Checking out commit 1234567' }, mainHash: 'a51ae17' + '0'.repeat(33) });
    expect(periksaS1(k).status).toBe('catatan');
  });

  it('melempar (→ tidak diperiksa) bila hash main tidak terbaca', () => {
    expect(() => periksaS1(buatKonteks({ berkas: { s1_build: 'Checking out commit a51ae17' } }))).toThrow();
  });
});

describe('S2 error log', () => {
  const sekarang = new Date('2026-12-07T01:00:00Z');

  it('waktuErrorLogWp', () => {
    expect(waktuErrorLogWp('[16-Oct-2026 11:43:00 UTC]')).toBe(Date.UTC(2026, 9, 16, 11, 43, 0));
    expect(waktuErrorLogWp('[sampah]')).toBeNull();
  });

  it('hanya menghitung 7 hari terakhir, lolos di bawah ambang', () => {
    const k = buatKonteks({
      sekarang,
      berkas: {
        s2_api: '"timestamp":"2026-12-06T08:05:05.287Z"\n"timestamp":"2026-11-01T00:00:00.000Z"',
        s2_wp: '[05-Dec-2026 10:00:00 UTC]\n[16-Oct-2026 11:43:00 UTC]',
      },
    });
    const h = periksaS2(k);
    expect(h.status).toBe('lolos');
    expect(h.metrik).toEqual({ api: 1, wp: 1, total: 2 });
  });

  it('baris log WP dengan zona waktu lain -> tidak diperiksa (throw)', () => {
    const k = buatKonteks({ sekarang, berkas: { s2_api: '', s2_wp: '[16-Oct-2026 18:43:00 Asia/Jakarta] PHP Fatal' } });
    expect(() => periksaS2(k)).toThrow(/s2_wp/);
  });

  it('baris log API dengan timestamp rusak -> throw', () => {
    const k = buatKonteks({ sekarang, berkas: { s2_api: '"timestamp":"garbage"', s2_wp: '' } });
    expect(() => periksaS2(k)).toThrow(/s2_api/);
  });

  it('berkas kosong -> 0 error', () => {
    const h = periksaS2(buatKonteks({ sekarang, berkas: { s2_api: '', s2_wp: '' } }));
    expect(h.metrik).toEqual({ api: 0, wp: 0, total: 0 });
  });

  it('catatan bila melewati ambang', () => {
    const api = Array.from({ length: 21 }, () => '"timestamp":"2026-12-06T08:00:00.000Z"').join('\n');
    expect(periksaS2(buatKonteks({ sekarang, berkas: { s2_api: api, s2_wp: '' } })).status).toBe('catatan');
  });

  it('catatan bila naik lebih dari 1,5× minggu lalu', () => {
    const api = Array.from({ length: 10 }, () => '"timestamp":"2026-12-06T08:00:00.000Z"').join('\n');
    const mingguLalu = [{ id: 'S2', status: 'lolos' as const, deskripsi: '', bukti: [], oleh: 'script' as const, metrik: { total: 4 } }];
    expect(periksaS2(buatKonteks({ sekarang, berkas: { s2_api: api, s2_wp: '' }, mingguLalu })).status).toBe('catatan');
  });
});

describe('S3 kapasitas', () => {
  const k = (kb: string) => buatKonteks({
    berkas: { s3_du: kb },
    sql: { s3_db: [{ ukuran_mb: '850', batas_koneksi: '75', koneksi_user: '3' }] },
  });
  // DISK_LIMIT_GB = 100 di buatKonteks
  it('lolos < 80%', () => expect(periksaS3(k(String(50 * 1024 * 1024))).status).toBe('lolos'));
  it('catatan ≥ 80%', () => expect(periksaS3(k(String(85 * 1024 * 1024))).status).toBe('catatan'));
  it('gagal ≥ 90%', () => expect(periksaS3(k(String(95 * 1024 * 1024))).status).toBe('gagal'));
  it('melempar bila du kosong', () => expect(() => periksaS3(k(''))).toThrow());
  it('melempar bila s3_db kosong, bukan ditampilkan sebagai 0 MB', () => {
    const tanpaDb = buatKonteks({ berkas: { s3_du: String(50 * 1024 * 1024) }, sql: { s3_db: [] } });
    expect(() => periksaS3(tanpaDb)).toThrow();
  });

  // ~/.logs/mysql_connection_limit.log: Hostinger menolak > 20 koneksi MySQL baru per detik.
  const tolak = (log: string | undefined) => buatKonteks({
    berkas: { s3_du: String(50 * 1024 * 1024), ...(log === undefined ? {} : { s3_tolak: log }) },
    sql: { s3_db: [{ ukuran_mb: '850', batas_koneksi: '75', koneksi_user: '3' }] },
  });
  const LOG = [
    '[29-Nov-2026 10:00:00 UTC] MySQL connection limit reached: 30 new connections in one second (limit 20 per second), 9 refused in the last 5 seconds. Last refused process: lsphp (pid 1)',
    '[03-Dec-2026 16:22:40 UTC] MySQL connection limit reached: 26 new connections in one second (limit 20 per second), 6 refused in the last 5 seconds. Last refused process: lsphp (pid 2)',
    '[05-Dec-2026 05:31:56 UTC] MySQL connection limit reached: 23 new connections in one second (limit 20 per second), 3 refused in the last 5 seconds. Last refused process: lsphp (pid 3)',
  ].join('\n');

  it('catatan bila koneksi database ditolak dalam 7 hari terakhir, hanya menghitung minggu ini', () => {
    const r = periksaS3(tolak(LOG));
    expect(r.status).toBe('catatan');
    expect(r.deskripsi).toContain('2 kali');
    expect(r.metrik).toMatchObject({ tolakKejadian: 2, tolakKoneksi: 9 });
  });

  it('lolos dan mencatat 0 bila log kosong (berkas baru dibuat saat ada penolakan)', () => {
    const r = periksaS3(tolak(''));
    expect(r.status).toBe('lolos');
    expect(r.metrik).toMatchObject({ tolakKejadian: 0 });
  });

  it('log tak terbaca tidak dianggap 0: ditulis tidak terbaca, status disk tetap', () => {
    const r = periksaS3(tolak(undefined));
    expect(r.status).toBe('lolos');
    expect(JSON.stringify(r.bukti)).toContain('tidak terbaca');
    expect(r.metrik?.tolakKejadian).toBeUndefined();
  });

  it('baris yang tak terbaca waktunya membuat bagian ini tidak terbaca, bukan diabaikan', () => {
    const r = periksaS3(tolak('baris aneh tanpa tanggal'));
    expect(JSON.stringify(r.bukti)).toContain('tidak terbaca');
  });

  it('disk ≥ 80% tetap menang atas catatan penolakan', () => {
    const k80 = buatKonteks({
      berkas: { s3_du: String(95 * 1024 * 1024), s3_tolak: LOG },
      sql: { s3_db: [{ ukuran_mb: '850', batas_koneksi: '75', koneksi_user: '3' }] },
    });
    expect(periksaS3(k80).status).toBe('gagal');
  });
});

describe('PEMERIKSA', () => {
  it('mendaftarkan 14 item otomatis Fase 1', () => {
    expect(Object.keys(PEMERIKSA).sort()).toEqual(['A3', 'D1', 'D2', 'D3', 'D4', 'G1', 'J1', 'J2', 'J3', 'J4', 'P3', 'S1', 'S2', 'S3']);
  });
});
