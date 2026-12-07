// scripts/maintenance/render.ts
/**
 * npm run maintenance:render [YYYY-MM-DD]
 * Menggabungkan hasil.json (script) + manual.yaml (manusia) menjadi laporan.html dan laporan.pdf.
 */
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium } from '@playwright/test';
import { bacaConfig } from './config';
import { DAFTAR } from './daftar';
import type { BerkasHasil } from './kontrak';
import { bacaManual, hasilDariManual, periksaManual } from './manual';
import { susunHtml } from './render/html';
import { tanggalWib } from './tanggal';

async function utama(): Promise<void> {
  const c = bacaConfig();
  const tanggal = process.argv[2] ?? tanggalWib(new Date());
  const folder = resolve(c.outputDir, tanggal);
  // Hapus keluaran lama dulu: render yang gagal tidak boleh meninggalkan PDF minggu lalu untuk terkirim.
  rmSync(join(folder, 'laporan.pdf'), { force: true });
  rmSync(join(folder, 'laporan.html'), { force: true });
  const pathHasil = join(folder, 'hasil.json');
  const pathManual = join(folder, 'manual.yaml');
  if (!existsSync(pathHasil)) throw new Error(`${pathHasil} tidak ada. Jalankan npm run maintenance:jalankan dulu.`);
  if (!existsSync(pathManual)) throw new Error(`${pathManual} tidak ada.`);

  const data = JSON.parse(readFileSync(pathHasil, 'utf8')) as BerkasHasil;
  const isi = bacaManual(readFileSync(pathManual, 'utf8'));
  const salah = periksaManual(
    isi,
    (f) => existsSync(join(folder, 'manual', f)),
    DAFTAR.filter((i) => !data.hasil.some((h) => h.id === i.id)).map((i) => i.id),
  );

  const hasil = [...data.hasil, ...hasilDariManual(isi)];
  const tanpaHasil = DAFTAR.filter((i) => !hasil.some((h) => h.id === i.id)).map((i) => i.id);
  if (tanpaHasil.length) salah.push(`item tanpa hasil maupun isian manual: ${tanpaHasil.join(', ')}`);
  if (salah.length) throw new Error(`manual.yaml belum siap:\n- ${salah.join('\n- ')}`);

  const html = susunHtml({ tanggal, pemeriksa: isi.pemeriksa, commitLive: data.commitLive, kesimpulan: isi.kesimpulan, perbaikan: isi.perbaikan ?? [], items: DAFTAR, hasil });
  const pathHtml = join(folder, 'laporan.html');
  writeFileSync(pathHtml, html);

  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    // goto file://, bukan setContent: setContent memblokir gambar file:// tanpa pesan.
    await page.goto(pathToFileURL(pathHtml).href, { waitUntil: 'load' });
    const rusak = await page.evaluate(() =>
      Array.from(document.images).filter((i) => !i.complete || i.naturalWidth === 0).map((i) => i.getAttribute('src')),
    );
    if (rusak.length) throw new Error(`Gambar gagal dimuat: ${rusak.join(', ')}`);
    await page.pdf({
      path: join(folder, 'laporan.pdf'),
      format: 'A4',
      printBackground: true,
      margin: { top: '14mm', bottom: '14mm', left: '12mm', right: '12mm' },
    });
  } finally {
    await browser.close();
  }
  console.log(`Selesai: ${join(folder, 'laporan.pdf')}`);
}

utama().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
