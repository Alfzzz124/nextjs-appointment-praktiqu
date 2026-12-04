import { describe, expect, it } from 'vitest';
import { muatConfig } from '../../scripts/maintenance/config';
import { susunKueri } from '../../scripts/maintenance/kueri';

const k = susunKueri(muatConfig({ TEST_CLINIC_ID: '45', PLUGIN_VERSION: '1.8.6', DISK_LIMIT_GB: '100' }));

describe('susunKueri', () => {
  it('berisi semua id yang dipakai pemeriksa', () => {
    expect(Object.keys(k).sort()).toEqual([
      'a3_plugin', 'd1_pending_lewat', 'd2_bentrok', 'd3_tanpa_harga', 'd4_approval_lama',
      'g1_google', 'j1_reminder', 'j2_job', 'j3_antrean', 'p3_bayar_nyangkut', 's3_db',
    ]);
  });

  it('setiap kueri adalah satu SELECT, tanpa perintah tulis', () => {
    for (const [id, sql] of Object.entries(k)) {
      expect(sql.trim().toUpperCase().startsWith('SELECT'), id).toBe(true);
      expect(sql, id).not.toMatch(/\b(INSERT|UPDATE|DELETE|REPLACE|ALTER|DROP|CREATE|TRUNCATE|GRANT)\b/i);
      expect(sql.replace(/;\s*$/, ''), id).not.toContain(';');
    }
  });

  it('D1 hanya menilai janji pending dalam 90 hari terakhir', () => {
    expect(k.d1_pending_lewat).toContain('a.appointment_start_date >= DATE(UTC_TIMESTAMP() + INTERVAL 7 HOUR) - INTERVAL 90 DAY');
  });

  it('kueri yang mengecualikan klinik uji memakai TEST_CLINIC_ID', () => {
    expect(k.d1_pending_lewat).toContain('<> 45');
    expect(k.d4_approval_lama).toContain('<> 45');
  });

  it('kueri D2 hanya membandingkan janji aktif (1, 2, 4)', () => {
    expect(k.d2_bentrok).toContain('a.status IN (1, 2, 4)');
    expect(k.d2_bentrok).toContain('b.status IN (1, 2, 4)');
  });
});
