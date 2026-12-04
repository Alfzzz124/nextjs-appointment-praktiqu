import type { Config } from './config';
import type { HasilItem, ItemUji } from './kontrak';
import type { Baris } from './sumber/ssh-sql';

export interface Konteks {
  config: Config;
  sql: Record<string, Baris[]>;
  berkas: Record<string, string>;
  /** Hash 40 karakter `refs/heads/main` di remote, atau null bila gagal dibaca. */
  mainHash: string | null;
  mingguLalu: HasilItem[] | null;
  sekarang: Date;
  /** Kenapa sebuah sumber mungkin tidak lengkap; ikut ditulis di pesan ⏸. */
  masalahSumber: { sql: string | null; berkas: string | null; git: string | null };
}

export type Pemeriksa = (k: Konteks) => HasilItem;

export class DataTidakAda extends Error {}

export function ambilSql(k: Konteks, id: string): Baris[] {
  const r = k.sql[id];
  if (r === undefined) {
    throw new DataTidakAda(`Hasil kueri ${id} tidak ada.${k.masalahSumber.sql ? ` ${k.masalahSumber.sql}` : ''}`);
  }
  return r;
}

export function ambilBerkas(k: Konteks, id: string): string {
  const r = k.berkas[id];
  if (r === undefined) {
    throw new DataTidakAda(`Data ${id} dari server tidak ada.${k.masalahSumber.berkas ? ` ${k.masalahSumber.berkas}` : ''}`);
  }
  return r;
}

/** Pesan dari lemparan apa pun; tidak boleh ikut melempar, karena itu akan menghentikan seluruh run. */
function pesanLemparan(e: unknown): string {
  if (e instanceof Error) return e.message;
  try {
    return String(e);
  } catch {
    return '(error tidak bisa dibaca)';
  }
}

export function jalankanSemua(items: ItemUji[], pemeriksa: Record<string, Pemeriksa>, k: Konteks): HasilItem[] {
  const hasil: HasilItem[] = [];
  for (const item of items) {
    const fn = pemeriksa[item.id];
    if (!fn) continue;
    try {
      const h = fn(k);
      if (h.id !== item.id) throw new Error(`Pemeriksa ${item.id} mengembalikan id ${h.id}.`);
      if (h.status !== 'lolos' && !h.tindakLanjut) h.tindakLanjut = 'Periksa detail teknis item ini.';
      hasil.push(h);
    } catch (e) {
      hasil.push({
        id: item.id,
        status: 'tidak_diperiksa',
        deskripsi: 'Uji ini tidak berjalan sampai selesai, jadi hasilnya tidak bisa dinyatakan aman.',
        bukti: [],
        teknis: pesanLemparan(e),
        tindakLanjut: 'Perbaiki penyebab di detail teknis, lalu jalankan ulang npm run maintenance:jalankan.',
        oleh: 'script',
      });
    }
  }
  return hasil;
}
