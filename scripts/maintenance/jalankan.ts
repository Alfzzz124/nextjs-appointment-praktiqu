// scripts/maintenance/jalankan.ts
/**
 * npm run maintenance:jalankan
 * Menjalankan cek otomatis terhadap produksi (read-only, lewat SSH) dan menyiapkan isian manual.
 * Spec: docs/superpowers/specs/2026-12-02-laporan-maintenance-mingguan-design.md
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { bacaMingguLalu } from './arsip';
import { bacaConfig } from './config';
import { DAFTAR } from './daftar';
import type { BerkasHasil, Status } from './kontrak';
import { susunKueri } from './kueri';
import { susunKerangkaManual } from './manual';
import { PEMERIKSA } from './pemeriksa';
import { ambilCommitLive } from './pemeriksa/server';
import { jalankanSemua, type Konteks } from './runner';
import { jalankanSsh, pesanSsh } from './sumber/ssh';
import { susunSkripBerkas, uraiBerkas } from './sumber/ssh-berkas';
import { perintahMysql, susunBatch, uraiBatch } from './sumber/ssh-sql';
import { tanggalWib } from './tanggal';

const LABEL: Record<Status, string> = {
  lolos: 'LOLOS          ',
  catatan: 'CATATAN        ',
  gagal: 'GAGAL          ',
  tidak_diperiksa: 'TIDAK DIPERIKSA',
};

function hashMain(remote: string): { hash: string | null; masalah: string | null } {
  try {
    const out = execFileSync('git', ['ls-remote', remote, 'refs/heads/main'], { encoding: 'utf8', timeout: 30_000 });
    const hash = out.split(/\s/)[0];
    return /^[0-9a-f]{40}$/.test(hash) ? { hash, masalah: null } : { hash: null, masalah: `git ls-remote tidak mengembalikan hash: ${out.slice(0, 100)}` };
  } catch (e) {
    return { hash: null, masalah: `git ls-remote gagal: ${(e as Error).message.slice(0, 200)}` };
  }
}

async function utama(): Promise<void> {
  const c = bacaConfig();
  const sekarang = new Date();
  const tanggal = tanggalWib(sekarang);
  const folder = resolve(c.outputDir, tanggal);
  mkdirSync(join(folder, 'bukti'), { recursive: true });
  mkdirSync(join(folder, 'manual'), { recursive: true });

  console.log(`Laporan ${tanggal} → ${folder}`);
  console.log('1/3 Menjalankan kueri SQL read-only di Hostinger…');
  const hSql = await jalankanSsh(c.sshHost, perintahMysql(c.mysqlCnf), susunBatch(susunKueri(c)));
  console.log('2/3 Membaca log dan berkas server…');
  const hBerkas = await jalankanSsh(c.sshHost, 'bash -s', susunSkripBerkas(c));
  console.log('3/3 Membaca commit terbaru main…');
  const git = hashMain(c.gitRemote);

  const k: Konteks = {
    config: c,
    sql: uraiBatch(hSql.stdout),
    berkas: uraiBerkas(hBerkas.stdout),
    mainHash: git.hash,
    mingguLalu: bacaMingguLalu(c.outputDir, tanggal),
    sekarang,
    masalahSumber: { sql: pesanSsh(hSql), berkas: pesanSsh(hBerkas), git: git.masalah },
  };
  for (const [nama, pesan] of Object.entries(k.masalahSumber)) if (pesan) console.warn(`PERINGATAN (${nama}): ${pesan}`);
  // stderr mentah hanya ke konsol (bisa memuat nama user DB); tidak pernah ke hasil.json/PDF.
  for (const [nama, h] of [['sql', hSql], ['berkas', hBerkas]] as const) {
    if (h.kode !== 0 && h.stderr.trim()) console.warn(`stderr ${nama}: ${h.stderr.trim().slice(0, 500)}`);
  }

  const hasil = jalankanSemua(DAFTAR, PEMERIKSA, k);
  const isi: BerkasHasil = { tanggal, dibuat: sekarang.toISOString(), commitLive: ambilCommitLive(k.berkas.s1_build), hasil };
  writeFileSync(join(folder, 'hasil.json'), `${JSON.stringify(isi, null, 2)}\n`);

  const itemManual = DAFTAR.filter((i) => !PEMERIKSA[i.id]);
  const pathManual = join(folder, 'manual.yaml');
  if (existsSync(pathManual)) console.log('manual.yaml sudah ada — tidak ditimpa.');
  else writeFileSync(pathManual, susunKerangkaManual(itemManual));

  console.log('\nHasil cek otomatis:');
  for (const h of hasil) console.log(`  ${h.id.padEnd(3)} ${LABEL[h.status]} ${h.deskripsi}`);
  console.log(`\nItem manual (${itemManual.length}): ${itemManual.map((i) => i.id).join(', ')}`);
  console.log(`Langkah berikut: isi ${pathManual}, simpan screenshot di ${join(folder, 'manual')}/, lalu jalankan npm run maintenance:render`);
}

utama().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
