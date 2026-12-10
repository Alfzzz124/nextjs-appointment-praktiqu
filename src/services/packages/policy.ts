// src/services/packages/policy.ts
/**
 * Aturan waktu paket sesi. Murni: tanpa I/O, jam klinik lewat Intl (booking-policy).
 *
 * Spec: docs/superpowers/specs/2026-12-08-paket-sesi-design.md §1, §4
 */
import { DEFAULT_TIMEZONE, buildUtcDateTime } from '@/lib/time';
import { MAX_ADVANCE_DAYS, addDaysTo, localDate, minutesUntil } from '@/services/booking/booking-policy';

/**
 * Batas waktu pembatalan sesi paket oleh klien: 24 jam sebelum jam mulai. Sebelum batas
 * ini kuota kembali; sesudahnya (atau tidak datang) kuota terpakai.
 */
export const PACKAGE_CANCEL_CUTOFF_MINUTES = 1440;

/** True selama `at` masih lebih awal dari jam mulai − batas waktu. */
export function isBeforeCancelCutoff(
  date: string,
  startTime: string,
  at: Date,
  timeZone: string = DEFAULT_TIMEZONE,
): boolean {
  return minutesUntil(date, startTime, at, timeZone) > PACKAGE_CANCEL_CUTOFF_MINUTES;
}

/** Hari terakhir sesi boleh berlangsung: tanggal lokal `from` + masa berlaku. null = tanpa batas. */
export function validityLastDate(
  from: Date,
  validityDays: number | null,
  timeZone: string = DEFAULT_TIMEZONE,
): string | null {
  if (validityDays === null || validityDays === undefined) return null;
  return addDaysTo(localDate(from, timeZone), validityDays);
}

/** `expires_at`: akhir hari terakhir masa berlaku (23:59:59.999 waktu klinik), atau null. */
export function expiresAtFor(
  purchasedAt: Date,
  validityDays: number | null,
  timeZone: string = DEFAULT_TIMEZONE,
): Date | null {
  const last = validityLastDate(purchasedAt, validityDays, timeZone);
  if (last === null) return null;
  return new Date(buildUtcDateTime(addDaysTo(last, 1), 0, timeZone).getTime() - 1);
}

/** Tanggal terakhir yang boleh dijadwalkan: batas pemesanan publik atau masa berlaku, yang lebih awal. */
export function lastSchedulableDate(
  now: Date,
  validityLast: string | null,
  timeZone: string = DEFAULT_TIMEZONE,
): string {
  const horizon = addDaysTo(localDate(now, timeZone), MAX_ADVANCE_DAYS);
  return validityLast !== null && validityLast < horizon ? validityLast : horizon;
}
