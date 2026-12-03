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

/** Mengambil satu-satunya baris hasil kueri; 0 atau lebih dari 1 baris dilempar agar tidak lolos diam-diam. */
export function satuBaris(rows: Baris[], id: string): Baris {
  if (rows.length !== 1) throw new Error(`Kueri ${id} harus mengembalikan tepat 1 baris, dapat ${rows.length}.`);
  return rows[0];
}

/** Membaca kolom wajib dari satu baris; kolom yang tidak ada dilempar, kolom null dihitung 0. */
export function wajib(r: Baris, kolom: string): number {
  if (!(kolom in r)) throw new Error(`Kolom ${kolom} tidak ada di hasil kueri.`);
  return angka(r[kolom]);
}

export function hasil(id: string, status: Status, deskripsi: string, extra: Partial<HasilItem> = {}): HasilItem {
  return { id, status, deskripsi, bukti: [], oleh: 'script', ...extra };
}
