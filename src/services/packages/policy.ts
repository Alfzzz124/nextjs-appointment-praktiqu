// src/services/packages/policy.ts
/**
 * Aturan waktu paket sesi. Murni: tanpa I/O, jam klinik lewat Intl (booking-policy).
 *
 * Spec: docs/superpowers/specs/2026-12-08-paket-sesi-design.md §1, §4
 */
import { DEFAULT_TIMEZONE, buildUtcDateTime } from '@/lib/time';
import { MAX_ADVANCE_DAYS, addDaysTo, localDate, minutesUntil } from '@/services/booking/booking-policy';
import type { SessionQuotaStatus } from '@/repositories/package-purchases.repo';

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

/** Hari terakhir masa berlaku pembelian yang sudah aktif (dari `expiresAt`), atau null = tanpa batas. */
export function purchaseLastValidDate(expiresAt: Date | null, timeZone: string = DEFAULT_TIMEZONE): string | null {
  return expiresAt ? localDate(expiresAt, timeZone) : null;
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

/* ------------------------------------------------------------------ */
/* Fase 3 (spec 2026-12-18 §3): pengingat masa berlaku dan completed   */
/* ------------------------------------------------------------------ */

export type ReminderKind = 'h14' | 'h3';
export const REMINDER_LEAD_DAYS: Record<ReminderKind, number> = { h14: 14, h3: 3 };
export type ReminderPlan = { send: ReminderKind; mark: ReminderKind[] };

const DAY_MS = 86_400_000;
const RETURNED: SessionQuotaStatus = 'returned';
const CONSUMED: SessionQuotaStatus = 'consumed';

/**
 * Pengingat yang jatuh tempo, atau null. Hanya untuk pembelian bermasa berlaku yang belum lewat dan
 * masih bersisa kuota. Kalau H-14 dan H-3 jatuh tempo bersamaan (masa berlaku pendek, atau H-14 belum
 * pernah terkirim), hanya H-3 yang dikirim dan keduanya ditandai.
 */
export function reminderPlan(
  p: { expiresAt: Date | null; reminder14SentAt: Date | null; reminder3SentAt: Date | null },
  remaining: number,
  now: Date,
): ReminderPlan | null {
  if (p.expiresAt === null || remaining <= 0) return null;
  const left = p.expiresAt.getTime() - now.getTime();
  if (left <= 0) return null;
  const due3 = p.reminder3SentAt === null && left <= REMINDER_LEAD_DAYS.h3 * DAY_MS;
  const due14 = p.reminder14SentAt === null && p.reminder3SentAt === null && left <= REMINDER_LEAD_DAYS.h14 * DAY_MS;
  if (due3) return { send: 'h3', mark: p.reminder14SentAt === null ? ['h14', 'h3'] : ['h3'] };
  if (due14) return { send: 'h14', mark: ['h14'] };
  return null;
}

type QuotaItem = { quantity: number; sessions: Array<{ status: string }> };

/** Sisa kuota seluruh pembelian: Σ max(0, quantity − sesi yang tidak returned). */
export function remainingSessions(items: QuotaItem[]): number {
  return items.reduce(
    (n, i) => n + Math.max(0, i.quantity - i.sessions.filter((s) => s.status !== RETURNED).length),
    0,
  );
}

/** Setiap item punya sesi consumed sebanyak quantity-nya → pembelian completed. */
export function isFullyConsumed(items: QuotaItem[]): boolean {
  return items.length > 0 && items.every((i) => i.sessions.filter((s) => s.status === CONSUMED).length >= i.quantity);
}

/* ------------------------------------------------------------------ */
/* Umur token pembayaran `pt` (spec 2026-12-18 §5.3)                   */
/* ------------------------------------------------------------------ */

export const PAY_TOKEN_MAX_AGE_MS = 7 * 86_400_000;
/** Token lama tanpa waktu terbit (terbit sebelum fase 3) diterima sampai saat ini, lalu ditolak. */
export const LEGACY_PAY_TOKEN_UNTIL = new Date('2027-01-15T00:00:00Z');

export function isPayTokenExpired(issuedAt: Date | null, now: Date): boolean {
  if (issuedAt === null) return now.getTime() >= LEGACY_PAY_TOKEN_UNTIL.getTime();
  return now.getTime() - issuedAt.getTime() > PAY_TOKEN_MAX_AGE_MS;
}
