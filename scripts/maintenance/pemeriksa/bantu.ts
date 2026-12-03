import type { Bukti, HasilItem, Status } from '../kontrak';
import type { Baris } from '../sumber/ssh-sql';

/** Tabel bukti dengan kolom tetap, sehingga hasil kosong tetap punya judul kolom. */
export function tabelDari(rows: Baris[], kolom: string[]): Bukti {
  return { jenis: 'tabel', kolom, baris: rows.map((r) => kolom.map((k) => r[k] ?? '—')) };
}

/**
 * Mengubah keluaran SQL/SSH menjadi angka. Data yang tidak bisa dibaca dilempar, bukan jadi 0,
 * supaya runner menandai item tidak_diperiksa alih-alih meluluskannya secara keliru.
 */
export function angka(v: string | null | undefined): number {
  if (v === null || v === undefined) return 0;
  if (/^-?\d+(\.\d+)?$/.test(v)) return Number(v);
  throw new Error(`Angka tidak valid dari server: "${v}"`);
}

export function hasil(id: string, status: Status, deskripsi: string, extra: Partial<HasilItem> = {}): HasilItem {
  return { id, status, deskripsi, bukti: [], oleh: 'script', ...extra };
}
