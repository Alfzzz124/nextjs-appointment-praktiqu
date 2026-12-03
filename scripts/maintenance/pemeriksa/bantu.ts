import type { Bukti, HasilItem, Status } from '../kontrak';
import type { Baris } from '../sumber/ssh-sql';

/** Tabel bukti dengan kolom tetap, sehingga hasil kosong tetap punya judul kolom. */
export function tabelDari(rows: Baris[], kolom: string[]): Bukti {
  return { jenis: 'tabel', kolom, baris: rows.map((r) => kolom.map((k) => r[k] ?? '—')) };
}

export function angka(v: string | null | undefined): number {
  const n = Number(v ?? 0);
  return Number.isFinite(n) ? n : 0;
}

export function hasil(id: string, status: Status, deskripsi: string, extra: Partial<HasilItem> = {}): HasilItem {
  return { id, status, deskripsi, bukti: [], oleh: 'script', ...extra };
}
