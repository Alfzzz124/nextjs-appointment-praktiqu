import { describe, expect, it } from 'vitest';
import type { ItemUji } from '../../scripts/maintenance/kontrak';
import { ambilBerkas, ambilSql, jalankanSemua } from '../../scripts/maintenance/runner';
import { hasil } from '../../scripts/maintenance/pemeriksa/bantu';
import { buatKonteks } from './bantu-konteks';

const item = (id: string): ItemUji => ({ id, area: 'J', judul: id, kritis: true, cara: 'otomatis', alasan: 'x.' });

describe('jalankanSemua', () => {
  it('melewati item tanpa pemeriksa (item manual)', () => {
    const r = jalankanSemua([item('J1'), item('B2')], { J1: () => hasil('J1', 'lolos', 'ok') }, buatKonteks());
    expect(r.map((h) => h.id)).toEqual(['J1']);
  });

  it('exception → tidak_diperiksa dengan pesan di teknis, item lain tetap jalan', () => {
    const r = jalankanSemua(
      [item('J1'), item('J2')],
      { J1: () => { throw new Error('meledak'); }, J2: () => hasil('J2', 'lolos', 'ok') },
      buatKonteks(),
    );
    expect(r[0]).toMatchObject({ id: 'J1', status: 'tidak_diperiksa', teknis: 'meledak', oleh: 'script' });
    expect(r[0].tindakLanjut).toBeTruthy();
    expect(r[1].status).toBe('lolos');
  });

  it('data SQL yang hilang → tidak_diperiksa, menyebut masalah SSH', () => {
    const k = buatKonteks({ masalahSumber: { sql: 'SSH ke Hostinger gagal. Matikan Cloudflare WARP.', berkas: null, git: null } });
    const r = jalankanSemua([item('J1')], { J1: (kk) => { ambilSql(kk, 'j1_reminder'); return hasil('J1', 'lolos', 'ok'); } }, k);
    expect(r[0].status).toBe('tidak_diperiksa');
    expect(r[0].teknis).toMatch(/j1_reminder[\s\S]*WARP/);
  });

  it('status bukan lolos tanpa tindak lanjut diberi tindak lanjut bawaan', () => {
    const r = jalankanSemua([item('J1')], { J1: () => hasil('J1', 'catatan', 'hmm') }, buatKonteks());
    expect(r[0].tindakLanjut).toBe('Periksa detail teknis item ini.');
  });

  it('pemeriksa yang mengembalikan id lain dianggap rusak', () => {
    const r = jalankanSemua([item('J1')], { J1: () => hasil('J9', 'lolos', 'ok') }, buatKonteks());
    expect(r[0]).toMatchObject({ id: 'J1', status: 'tidak_diperiksa' });
  });
});

describe('jalankanSemua: catch yang aman', () => {
  it('lemparan berupa objek tanpa prototipe → tidak_diperiksa, run tidak ikut berhenti', () => {
    const r = jalankanSemua(
      [item('J1'), item('J2')],
      { J1: () => { throw Object.create(null); }, J2: () => hasil('J2', 'lolos', 'ok') },
      buatKonteks(),
    );
    expect(r[0]).toMatchObject({ id: 'J1', status: 'tidak_diperiksa', teknis: '(error tidak bisa dibaca)' });
    expect(r[1].status).toBe('lolos');
  });

  it('lemparan string → teknis berisi string itu', () => {
    const r = jalankanSemua([item('J1')], { J1: () => { throw 'boom'; } }, buatKonteks());
    expect(r[0]).toMatchObject({ id: 'J1', status: 'tidak_diperiksa', teknis: 'boom' });
  });
});

describe('ambilBerkas', () => {
  it('kunci tidak ada → lempar, pesan menyertakan masalahSumber.berkas', () => {
    const k = buatKonteks({ masalahSumber: { sql: null, berkas: 'SSH ke server gagal.', git: null } });
    expect(() => ambilBerkas(k, 'log_error')).toThrow(/log_error[\s\S]*SSH ke server gagal\./);
  });

  it('nilai string kosong tidak dianggap hilang → kembali ""', () => {
    const k = buatKonteks({ berkas: { log_error: '' } });
    expect(ambilBerkas(k, 'log_error')).toBe('');
  });
});
