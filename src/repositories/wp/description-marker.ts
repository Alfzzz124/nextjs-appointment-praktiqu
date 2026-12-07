/**
 * Keterangan program satu baris pemetaan layanan.
 *
 * Disimpan di `wp_kc_service_doctor_mapping.extra` (LONGTEXT), kunci `praktiqu_description`,
 * sebagai teks polos. Kolom yang sama dipakai `duration-option-marker.ts`,
 * `usd-price-marker.ts`, dan JSON `product_id` warisan, jadi SETIAP penulisan di sini
 * baca-gabung-tulis.
 *
 * Isi lama yang bukan objek JSON (ada baris produksi berisi catatan admin) TIDAK dibuang:
 * disimpan utuh di `praktiqu_legacy_extra`. Menimpanya berarti menghapus tulisan orang lain
 * tanpa jejak, dan itu ditukar dengan satu fitur teks yang sama sekali tidak butuh isinya.
 *
 * Isi yang tidak sah dibaca sebagai "tidak ada keterangan", tidak pernah melempar: satu baris
 * rusak tidak boleh menjatuhkan daftar layanan.
 *
 * Normalisasi di sini harus identik dengan `ServiceController::rapikanKeterangan` di FE,
 * karena kedua sisi menghitung batas yang sama.
 *
 * Spec: docs/superpowers/specs/2026-12-07-keterangan-program-design.md §1
 */
export const DESCRIPTION_KEY = 'praktiqu_description';
export const LEGACY_EXTRA_KEY = 'praktiqu_legacy_extra';
export const DESCRIPTION_MAX_WORDS = 200;
export const DESCRIPTION_MAX_CHARS = 2000;

/** CRLF → LF, spasi di ujung baris dibuang, paling banyak satu baris kosong, lalu trim. */
export function normalizeDescription(raw: string): string {
  return raw
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function countWords(text: string): number {
  const t = text.trim();
  return t === '' ? 0 : t.split(/\s+/u).length;
}

/** Code point, bukan unit UTF-16: sama dengan `mb_strlen` di FE. */
export function charCount(text: string): number {
  return [...text].length;
}

function parseObject(extra: string | null | undefined): Record<string, unknown> | null {
  if (!extra) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(extra);
  } catch {
    return null;
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null;
  return parsed as Record<string, unknown>;
}

/** Keterangan pada baris ini, atau null. Tidak pernah melempar. */
export function readDescription(extra: string | null | undefined): string | null {
  const raw = parseObject(extra)?.[DESCRIPTION_KEY];
  if (typeof raw !== 'string' || raw.trim() === '') return null;
  return raw;
}

/**
 * `extra` baru dengan keterangan disetel, atau dibuang kalau `text` null/kosong. Kunci lain
 * dipertahankan utuh; isi lama yang bukan objek JSON pindah ke `praktiqu_legacy_extra`.
 */
export function withDescription(extra: string | null | undefined, text: string | null): string {
  const obj =
    parseObject(extra) ?? (extra && extra.trim() !== '' ? { [LEGACY_EXTRA_KEY]: extra } : {});
  if (text === null || text === '') delete obj[DESCRIPTION_KEY];
  else obj[DESCRIPTION_KEY] = text;
  return JSON.stringify(obj);
}
