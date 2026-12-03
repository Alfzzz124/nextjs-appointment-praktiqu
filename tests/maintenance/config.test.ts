import { describe, expect, it } from 'vitest';
import { muatConfig, uraiEnv } from '../../scripts/maintenance/config';

const LENGKAP = { TEST_CLINIC_ID: '45', PLUGIN_VERSION: '1.8.6', DISK_LIMIT_GB: '100' };

describe('uraiEnv', () => {
  it('membaca KEY=VALUE, melewati komentar dan baris kosong, membuang kutip', () => {
    expect(uraiEnv('# komentar\n\nA=1\nB="dua"\nC=\'tiga\'\r\nD = empat \n')).toEqual({ A: '1', B: 'dua', C: 'tiga', D: 'empat' });
  });
});

describe('muatConfig', () => {
  it('mengisi bawaan dan membaca angka', () => {
    const c = muatConfig(LENGKAP);
    expect(c.sshHost).toBe('praktiqu-hostinger');
    expect(c.testClinicId).toBe(45);
    expect(c.testDoctorId).toBe(120);
    expect(c.ambangErrorLog).toBe(20);
    expect(c.wpUrl).toBe('https://api-appointment.praktiqu.com');
  });

  it('menyebut semua kunci wajib yang hilang sekaligus', () => {
    expect(() => muatConfig({})).toThrow(/TEST_CLINIC_ID wajib diisi[\s\S]*PLUGIN_VERSION wajib diisi[\s\S]*DISK_LIMIT_GB wajib diisi/);
  });

  it('menolak nilai yang tidak aman dipakai di perintah shell', () => {
    expect(() => muatConfig({ ...LENGKAP, WP_DIR: 'a; rm -rf ~' })).toThrow(/WP_DIR hanya boleh/);
  });

  it('menolak angka bukan bilangan bulat positif', () => {
    expect(() => muatConfig({ ...LENGKAP, TEST_CLINIC_ID: '4x' })).toThrow(/TEST_CLINIC_ID harus bilangan bulat positif/);
  });

  it('menolak WP_URL bukan https', () => {
    expect(() => muatConfig({ ...LENGKAP, WP_URL: 'http://x.com' })).toThrow(/WP_URL/);
  });
});
