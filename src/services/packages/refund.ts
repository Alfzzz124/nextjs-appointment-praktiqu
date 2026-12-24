// src/services/packages/refund.ts
/**
 * Refund pembatalan staf (spec 2026-12-18 §2). Murni.
 *
 * refundAmount = harga − nilai sesi yang memakai kuota (sessionUsesQuota). Aturan yang sama menentukan
 * janji mana yang dibatalkan (staff-cancel.service.ts), refundPreview (staff-view.ts), dan apa yang
 * dilakukan sapuan per jam terhadap sisanya (reconcile.service.ts).
 * Dihitung dalam satuan terkecil (rupiah atau sen), dalam mata uang pembelian.
 */
import { Prisma } from '@prisma/client';
import { DEFAULT_TIMEZONE } from '@/lib/time';
import type { STAFF_CANCEL_REASON, SessionQuotaStatus } from '@/repositories/package-purchases.repo';
import type { SessionStatus } from '@/repositories/wp/sessions.repo';
import type { ApprovalState } from '@/services/approval/store';
import { minutesUntil } from '@/services/booking/booking-policy';
import { fromMinor, toMinor, type PurchaseCurrency } from './allocation';

const CONSUMED: SessionQuotaStatus = 'consumed';
const SCHEDULED: SessionQuotaStatus = 'scheduled';
const CHECK_IN: SessionStatus = 'CHECK_IN';
const CHECK_OUT: SessionStatus = 'CHECK_OUT';
const BOOKED: SessionStatus = 'BOOKED';
const PENDING: SessionStatus = 'PENDING';
const AWAITING: ApprovalState = 'AWAITING';
const APPROVED: ApprovalState = 'APPROVED';
const STAFF: typeof STAFF_CANCEL_REASON = 'staff';

export type StartRow = { slotDate: string | null; startTime: string | null; timezone: string };
export type QuotaRow = StartRow & { status: SessionStatus };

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

/**
 * Waktu batal staf untuk pembelian yang sudah lunas, atau null. Refundnya dihitung pada saat itu, jadi
 * nasib sesinya diputuskan dengan sessionUsesQuota pada saat itu juga, bukan dengan batas 24 jam.
 */
export function staffRefundedAt(p: { cancelReason: string | null; purchasedAt: Date | null; cancelledAt: Date | null }): Date | null {
  return p.cancelReason === STAFF && p.purchasedAt ? (p.cancelledAt ?? null) : null;
}

/**
 * Sesi yang tetap terpakai bila staf membatalkan pembelian pada `at`: tidak direfund dan janjinya tidak
 * dibatalkan. Yaitu sesi consumed, atau sesi scheduled yang
 *   - janjinya CHECK_IN / CHECK_OUT, berapa pun jamnya (sesinya nyata berjalan), atau
 *   - jam mulainya sudah lewat dan pernah terkonfirmasi.
 * Sesi scheduled lainnya dibatalkan, returned, dan direfund. Janji yang masih PENDING tidak pernah
 * terkonfirmasi, jadi tidak pernah terjadi, apa pun jamnya (mis. sesi pertama yang mulai sebelum
 * paketnya lunas); begitu juga janji yang batal selagi AWAITING. Catatan AWAITING diabaikan bila
 * janjinya sudah BOOKED: ia dikonfirmasi dari dasbor KiviCare dan catatannya belum menyusul.
 */
export function sessionUsesQuota(
  quotaStatus: string,
  row: QuotaRow | undefined,
  awaitingApproval: boolean,
  at: Date,
): boolean {
  if (quotaStatus === CONSUMED) return true;
  if (quotaStatus !== SCHEDULED) return false;
  if (row?.status === CHECK_IN || row?.status === CHECK_OUT) return true;
  if (row?.status === PENDING) return false;
  return sessionStarted(row, at) && !(awaitingApproval && row?.status !== BOOKED);
}

/**
 * Janji yang menunggu persetujuan psikolog pada `at`. Persetujuan yang diputuskan pada atau sesudah `at`
 * ikut: pembatalan paket sendiri menutupnya dengan waktu `at`, dan sapuan harus tetap mengenalinya.
 * Kecuali APPROVED: sesi yang sudah lewat jam tidak bisa disetujui lagi di aplikasi, jadi itu catatan
 * yang menyusul janji yang sudah BOOKED (settleExternal).
 */
export function awaitingApprovalIds(
  approvals: Map<number, { state: string; decidedAt: Date | null }>,
  at: Date,
): Set<number> {
  return new Set(
    [...approvals]
      .filter(([, a]) => a.state === AWAITING || (a.state !== APPROVED && a.decidedAt !== null && a.decidedAt.getTime() >= at.getTime()))
      .map(([id]) => id),
  );
}

/** Nilai sesi yang tetap terpakai walau pembelian dibatalkan sekarang. `rows`/`awaiting` dikunci appointmentId. */
export function keptAmounts(
  p: RefundPurchase,
  rows: Map<number, QuotaRow>,
  awaiting: ReadonlySet<number>,
  now: Date,
): Prisma.Decimal[] {
  return p.items
    .flatMap((i) => i.sessions)
    .filter((s) => {
      const id = Number(s.appointmentId);
      return sessionUsesQuota(s.status, rows.get(id), awaiting.has(id), now);
    })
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
