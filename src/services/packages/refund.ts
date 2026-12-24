// src/services/packages/refund.ts
/**
 * Refund pembatalan staf (spec 2026-12-18 §2). Murni.
 *
 * refundAmount = harga − nilai sesi yang memakai kuota: sesi consumed, ditambah sesi scheduled yang
 * jam mulainya sudah lewat (sedang berlangsung atau belum di-check-out). Yang kedua dibiarkan oleh
 * pembatalan dan selalu diselesaikan rekonsiliasi menjadi consumed, jadi tidak ikut dikembalikan.
 * Dihitung dalam satuan terkecil (rupiah atau sen), dalam mata uang pembelian.
 */
import { Prisma } from '@prisma/client';
import { DEFAULT_TIMEZONE } from '@/lib/time';
import type { SessionQuotaStatus } from '@/repositories/package-purchases.repo';
import { minutesUntil } from '@/services/booking/booking-policy';
import { fromMinor, toMinor, type PurchaseCurrency } from './allocation';

const CONSUMED: SessionQuotaStatus = 'consumed';
const SCHEDULED: SessionQuotaStatus = 'scheduled';

export type StartRow = { slotDate: string | null; startTime: string | null; timezone: string };

type RefundPurchase = {
  currency: string;
  price: number;
  priceUsd: Prisma.Decimal | null;
  items: Array<{ sessions: Array<{ appointmentId: bigint; status: string; amount: Prisma.Decimal }> }>;
};

export function purchaseCurrency(p: { currency: string; priceUsd: Prisma.Decimal | null }): PurchaseCurrency {
  return p.currency === 'USD' && p.priceUsd !== null ? 'USD' : 'IDR';
}

/** Jam mulai janji sudah lewat (atau tepat sekarang), di zona janji. Tanpa tanggal/jam → belum. */
export function sessionStarted(row: StartRow | undefined, now: Date): boolean {
  if (!row?.slotDate || !row.startTime) return false;
  return minutesUntil(row.slotDate, row.startTime, now, row.timezone || DEFAULT_TIMEZONE) <= 0;
}

/** Nilai sesi yang tetap terpakai walau pembelian dibatalkan sekarang. `rows` dikunci appointmentId. */
export function keptAmounts(p: RefundPurchase, rows: Map<number, StartRow>, now: Date): Prisma.Decimal[] {
  return p.items
    .flatMap((i) => i.sessions)
    .filter(
      (s) => s.status === CONSUMED || (s.status === SCHEDULED && sessionStarted(rows.get(Number(s.appointmentId)), now)),
    )
    .map((s) => s.amount);
}

export function refundAmountFor(
  p: { currency: string; price: number; priceUsd: Prisma.Decimal | null },
  kept: Prisma.Decimal[],
): Prisma.Decimal {
  const currency = purchaseCurrency(p);
  const total = currency === 'USD' ? toMinor(p.priceUsd!, 'USD') : p.price;
  const used = kept.reduce((sum, a) => sum + toMinor(a, currency), 0);
  return fromMinor(Math.max(0, total - used), currency);
}

/** Uang di JSON staf: IDR bulat, USD dua desimal. */
export function moneyString(amount: Prisma.Decimal | null, currency: PurchaseCurrency): string | null {
  return amount === null ? null : amount.toFixed(currency === 'USD' ? 2 : 0);
}
