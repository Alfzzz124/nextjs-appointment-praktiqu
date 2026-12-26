import { describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { muatConfig } from '../../scripts/maintenance/config';
import { susunSkripBerkas, uraiBerkas } from '../../scripts/maintenance/sumber/ssh-berkas';

const c = muatConfig({ TEST_CLINIC_ID: '45', PLUGIN_VERSION: '1.8.6', DISK_LIMIT_GB: '100' });

describe('susunSkripBerkas', () => {
  it('memakai path dari config dan mencetak semua penanda', () => {
    const s = susunSkripBerkas(c);
    expect(s).toContain('"$HOME/domains/endpoint.praktiqu.com"/hbuilds/current');
    expect(s).toContain('https://api-appointment.praktiqu.com/wp-json/');
    for (const k of ['s1_build', 's2_api', 's2_wp', 's3_du', 's3_tolak', 'j4_jadwal', 'j4_google', 'a3_versi', 'a3_http']) {
      expect(s).toContain(`p ${k};`);
    }
    expect(s.trimEnd().endsWith('p selesai')).toBe(true);
  });
});

describe('uraiBerkas', () => {
  it('memotong per penanda dan membuang newline di akhir', () => {
    const out = '\n@@BERKAS:s1_build\nChecking out commit a51ae17\n\n@@BERKAS:s3_du\n9500000\n\n@@BERKAS:j4_jadwal\n\n@@BERKAS:selesai\n';
    expect(uraiBerkas(out)).toEqual({ s1_build: 'Checking out commit a51ae17', s3_du: '9500000', j4_jadwal: '', selesai: '' });
  });

  it('bagian terakhir dibuang bila penanda selesai tidak tercetak (keluaran terpotong)', () => {
    const out = '\n@@BERKAS:s1_build\nChecking out commit a51ae17\n\n@@BERKAS:s2_api\n"timestamp":"2026-12-01T00:00:00Z"\n';
    expect(uraiBerkas(out)).toEqual({ s1_build: 'Checking out commit a51ae17' });
  });
});

describe('susunSkripBerkas: log yang tak terbaca', () => {
  it('s2_api hanya dicetak bila console.log terbaca', () => {
    const s = susunSkripBerkas(c);
    expect(s).toMatch(/if \[ -r "\$F" \]; then p s2_api;/);
  });

  it('s2_wp: tidak ada berkas = kosong sah; ada tapi tak terbaca = tanpa bagian', () => {
    const s = susunSkripBerkas(c);
    expect(s).toContain('if [ ! -e "$F" ]; then p s2_wp; elif [ -r "$F" ]; then p s2_wp;');
  });

  it('dijalankan di HOME kosong: s2_api hilang, s2_wp kosong, selesai ada', () => {
    const home = mkdtempSync(join(tmpdir(), 'mt-'));
    const cfg = muatConfig({ TEST_CLINIC_ID: '45', PLUGIN_VERSION: '1.8.6', DISK_LIMIT_GB: '100', WP_URL: 'https://localhost.invalid' });
    const r = spawnSync('bash', ['-s'], { input: susunSkripBerkas(cfg), env: { ...process.env, HOME: home }, encoding: 'utf8', timeout: 30000 });
    const hasil = uraiBerkas(r.stdout);
    expect('s2_api' in hasil).toBe(false);
    expect(hasil.s2_wp).toBe('');
    expect('selesai' in hasil).toBe(true);
  }, 35000);
});
