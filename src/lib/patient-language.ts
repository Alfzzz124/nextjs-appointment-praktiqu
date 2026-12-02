/**
 * Bahasa pasien untuk email yang dikirim kepadanya.
 *
 * Ditentukan FE dari negara pengunjung (atau pilihan pengunjung sendiri) saat booking,
 * dikirim sebagai `locale` ke POST /public/appointments, lalu disimpan plugin
 * praktiqu-endpoint di wp_usermeta `praktiqu_lang` pasien itu. Email yang dikirim
 * belakangan (pengingat, kabar approval) membacanya dari sana, karena saat itu tidak
 * ada peramban yang bisa ditanya.
 *
 * Source of truth: docs/riset/2026-12-02-bahasa-otomatis-geolokasi.md (Fase 2)
 */
export type PatientLanguage = 'id' | 'en';

export const PATIENT_LANGUAGES = ['id', 'en'] as const;

/**
 * Kunci milik kita, bukan `locale` milik WordPress: yang itu bahasa wp-admin akun
 * tersebut, dan memakainya akan ikut mengganti bahasa akun staf yang kebetulan booking.
 */
export const PATIENT_LANGUAGE_META_KEY = 'praktiqu_lang';

/**
 * Apa pun selain 'en' adalah bahasa Indonesia. Pasien tanpa meta ini adalah pasien
 * lama, dan selama ini mereka menerima email berbahasa Indonesia.
 */
export function toPatientLanguage(value: unknown): PatientLanguage {
  return value === 'en' ? 'en' : 'id';
}
