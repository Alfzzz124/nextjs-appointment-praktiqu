import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { HasilItem } from './kontrak';

/** Hasil minggu sebelumnya (folder YYYY-MM-DD terakhir sebelum `tanggal`), atau null. */
export function bacaMingguLalu(outputDir: string, tanggal: string): HasilItem[] | null {
  try {
    const lalu = readdirSync(outputDir)
      .filter((n) => /^\d{4}-\d{2}-\d{2}$/.test(n) && n < tanggal)
      .sort()
      .pop();
    if (!lalu) return null;
    const isi = JSON.parse(readFileSync(join(outputDir, lalu, 'hasil.json'), 'utf8'));
    return Array.isArray(isi.hasil) ? isi.hasil : null;
  } catch {
    return null;
  }
}
