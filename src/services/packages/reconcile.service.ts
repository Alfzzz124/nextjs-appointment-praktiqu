// src/services/packages/reconcile.service.ts
/**
 * Rekonsiliasi per jam paket sesi (spec 2026-12-08 §4), lewat cron server, bukan Action
 * Scheduler. Action Scheduler di instalasi ini pernah macet berminggu-minggu, dan satu baris
 * crontab sembuh sendiri.
 *
 *   - Sesi scheduled yang janjinya sudah CANCELLED → returned (sebelum batas waktu) atau consumed.
 *   - Sesi scheduled yang janjinya sudah CHECK_OUT → consumed.
 *   - Sesi PENDING milik pembelian active atau expired (konfirmasinya gagal) → dikonfirmasi ulang; sesi yang
 *     dijadwalkan staf langsung BOOKED, tanpa persetujuan psikolog. Hanya selama jam mulainya belum
 *     lewat: lewat kurang dari 24 jam dibiarkan (staf masih bisa check-in); lewat 24 jam atau lebih
 *     berarti tidak pernah terkonfirmasi, jadi dibatalkan dan returned.
 *   - Sesi scheduled milik pembelian cancelled (pembatalan janjinya gagal saat pelepasan):
 *     janji PENDING/BOOKED dibatalkan lalu sesi → returned; janji yang sudah batal → returned;
 *     janji yang ditahan untuk persetujuan psikolog dibiarkan (kuota tidak pernah dikembalikan
 *     untuk janji yang masih hidup), kecuali staf yang membatalkan pembeliannya. Pembelian lunas yang dibatalkan staf mengikuti aturan refundnya
 *     (sessionUsesQuota): sesi yang memakai kuota diselesaikan dengan aturan biasa, sisanya — termasuk
 *     yang menunggu persetujuan — dibatalkan dan returned.
 *   - Pembelian pending_payment yang lewat TTL + 15 menit → dilepas (cadangan job tak-dibayar). Kalau
 *     ditolak karena ada ordernya, ordernya dicek ke WooCommerce (recoverStalePackagePayment): lunas →
 *     diaktifkan, tidak pernah dibayar → dilepas.
 *   - Fase 3 (spec 2026-12-18 §3): pembelian active yang kuotanya habis terpakai → completed, yang lewat
 *     masa berlaku → expired, lalu email pengingat H-14/H-3.
 */
import type { PaymentOrder } from '@prisma/client';
import { logging } from '@/lib/logging';
import { DEFAULT_TIMEZONE } from '@/lib/time';
import {
  PURCHASE_STATUS,
  SESSION_QUOTA_STATUS,
  STAFF_CANCEL_REASON,
  acquireReconcileLease,
  listActivePurchasesNeedingConfirmation,
  releaseReconcileLease,
  findPaidOrderForPurchase,
  countScheduledSessionsWithoutAppointment,
  listScheduledSessions,
  listScheduledSessionsOfCancelledPurchases,
  listStaleUnpaidPurchaseIds,
  deferStaleUnpaidPurchase,
  resolveSession,
  findSessionByAppointment,
  completePurchase,
  expirePurchase,
  findPurchase,
  listExpiredActivePurchaseIds,
  listFullyConsumedActivePurchaseIds,
  listReminderCandidates,
  markRemindersSent,
  type ScheduledSessionRow,
  type SessionOrigin,
} from '@/repositories/package-purchases.repo';
import { SESSION_STATUS, listSessionsByIds, type SessionRow } from '@/repositories/wp/sessions.repo';
import { APPROVAL_STATE, cancelApproved, findApproval, findApprovals } from '@/services/approval/store';
import { minutesUntil } from '@/services/booking/booking-policy';
import { recoverStalePackagePayment } from '@/services/payments/payment.service';
import { unpaidBookingTtlMinutes } from '@/services/public/unpaid-booking';
import { cancelPackageAppointment, confirmPackageAppointment } from './appointments';
import { settlePackageSession } from './session-hooks';
import { applyPaidSideEffectsPackage } from './paid.service';
import { awaitingApprovalIds, sessionUsesQuota, staffRefundedAt } from './refund';
import { cancelPurchaseIfUnpaid } from './unpaid';
import { isFullyConsumed, reminderPlan, remainingSessions } from './policy';
import { deliverPackageReminder } from './reminders';

export type ReconcileResult = {
  checked: number;
  returned: number;
  consumed: number;
  confirmed: number;
  /** Sesi milik pembelian cancelled yang dikembalikan ke kuota oleh sapuan ini. */
  cancelledSwept: number;
  unpaidCancelled: number;
  /** Pembelian basi berorder pending/paid yang pembayarannya dicek lari ini (paling banyak PAYMENT_CHECKS_PER_RUN). */
  paymentsChecked: number;
  /** Di antaranya: ternyata lunas, dan pembeliannya sekarang aktif. */
  paymentsRecovered: number;
  /** Di antaranya: uangnya masuk tapi pembeliannya tidak bisa diaktifkan (perlu diperiksa manual). */
  paymentsStuck: number;
  /** Pembelian aktif yang email konfirmasinya diulang (applyPaidSideEffectsPackage). */
  confirmationsRetried: number;
  /** Sesi di main loop yang dilewati: janjinya hilang di KiviCare, atau PENDING yang jamnya baru lewat / tanpa jam. */
  skipped: number;
  /** Sesi scheduled yang janjinya hilang di KiviCare (tidak masuk jendela rekonsiliasi). */
  orphaned: number;
  /** Fase 3: pembelian active yang masa berlakunya lewat → expired. */
  expired: number;
  /** Fase 3: email pengingat H-14/H-3 yang terkirim. */
  remindersSent: number;
  /** Fase 3: pembelian yang semua kuotanya consumed → completed. */
  completed: number;
  failed: number;
  /** Terisi bila lari ini tidak jalan karena lari lain masih memegang kunci. */
  lockedOut?: true;
};

// Lease cukup panjang untuk lari terlama (batch 500 + panggilan plugin), dan basi sendiri bila proses mati.
const LOCK_TTL_MS = 30 * 60_000;

const BATCH = 500;
const STALE_GRACE_MINUTES = 15;
/** Tiap pengecekan = satu panggilan WooCommerce, berurutan; sisanya jam berikutnya. */
const PAYMENT_CHECKS_PER_RUN = 20;
/** Janji PENDING yang jam mulainya sudah lewat selama ini tidak pernah terkonfirmasi → dibatalkan. */
const UNCONFIRMED_CANCEL_AFTER_MINUTES = 24 * 60;
// expired ikut: sesinya dibayar dan dijadwalkan dalam masa berlaku, jadi konfirmasi yang gagal tetap diulang.
const CONFIRMABLE: string[] = [PURCHASE_STATUS.ACTIVE, PURCHASE_STATUS.EXPIRED];

async function sweepCancelledPurchases(now: Date, result: ReconcileResult): Promise<void> {
  const stuck = await listScheduledSessionsOfCancelledPurchases(100);
  if (stuck.length === 0) return;
  const rows = new Map((await listSessionsByIds(stuck.map((s) => Number(s.appointmentId)))).map((r) => [r.id, r]));

  // Pembelian lunas yang dibatalkan staf: refundnya sudah dihitung, jadi keadaan persetujuan saat itu ikut menentukan.
  const approvals = await findApprovals(stuck.filter((s) => staffRefundedAt(s)).map((s) => Number(s.appointmentId)));

  for (const s of stuck) {
    const id = Number(s.appointmentId);
    try {
      const row = rows.get(id);
      if (!row) {
        await logging.warn('package: sesi pembelian batal tanpa janji di KiviCare — dilewati', {
          resource: 'session',
          resourceId: String(id),
          metadata: { purchaseId: s.purchaseId },
        });
        continue;
      }
      const refundedAt = staffRefundedAt(s);
      if (refundedAt && sessionUsesQuota(SESSION_QUOTA_STATUS.SCHEDULED, row, awaitingApprovalIds(approvals, refundedAt).has(id), refundedAt)) {
        // Sesi ini memakai kuota saat staf membatalkan (spec 2026-12-18 §2 butir 5) dan tidak direfund,
        // jadi ia diselesaikan dengan aturan biasa, bukan dikembalikan ke kuota.
        // Batal (setelah batas waktu) atau check-out → consumed; BOOKED/CHECK_IN dibiarkan menunggu.
        // Check-out selalu consumed, juga bila mendahului jam mulai: sesinya nyata terjadi.
        if (row.status === SESSION_STATUS.CANCELLED || row.status === SESSION_STATUS.CHECK_OUT) {
          const settled = await settlePackageSession(id, row.status === SESSION_STATUS.CHECK_OUT ? 'checked_out' : 'cancelled', now);
          if (settled) result[settled] += 1;
        }
        continue;
      }
      if (row.status === SESSION_STATUS.PENDING || row.status === SESSION_STATUS.BOOKED) {
        const approval = !refundedAt && row.status === SESSION_STATUS.PENDING ? await findApproval(id) : null;
        // Batal staf sebelum lunas: yang masih menunggu persetujuan ikut dibatalkan, sama dengan releaseSessions.
        const held =
          approval?.state === APPROVAL_STATE.APPROVED ||
          (approval?.state === APPROVAL_STATE.AWAITING && s.cancelReason !== STAFF_CANCEL_REASON);
        if (approval && held) {
          await logging.warn('package: janji pembelian batal masih ditahan untuk persetujuan — kuota tidak dikembalikan', {
            resource: 'session',
            resourceId: String(id),
            metadata: { purchaseId: s.purchaseId, approvalState: approval.state },
          });
          continue;
        }
        await cancelPackageAppointment(id, null, now);
      } else if (row.status !== SESSION_STATUS.CANCELLED) {
        // CHECK_IN / CHECK_OUT: sesinya benar-benar berjalan; bukan urusan sapuan ini.
        await logging.warn('package: janji pembelian batal sudah berjalan — dilewati', {
          resource: 'session',
          resourceId: String(id),
          metadata: { purchaseId: s.purchaseId, status: row.status },
        });
        continue;
      }
      const link = await findSessionByAppointment(id);
      if (link && link.status === SESSION_QUOTA_STATUS.SCHEDULED && (await resolveSession(link.id, SESSION_QUOTA_STATUS.RETURNED, now))) {
        result.returned += 1;
        result.cancelledSwept += 1;
      }
    } catch (err) {
      result.failed += 1;
      await logging.error('package: menyapu sesi pembelian batal gagal', err, {
        resource: 'session',
        resourceId: String(id),
        metadata: { purchaseId: s.purchaseId },
      });
    }
  }
}

/**
 * Janji sesi paket yang masih PENDING. Dikonfirmasi ulang hanya selama belum mulai. Baris yang lewat 24 jam
 * dibatalkan supaya tidak memegang jendela BATCH selamanya.
 */
async function handlePending(
  s: ScheduledSessionRow,
  row: SessionRow,
  orders: Map<string, PaymentOrder | null>,
  now: Date,
  result: ReconcileResult,
): Promise<void> {
  const purchaseId = s.purchaseItem.purchaseId;
  const meta = { resource: 'session', resourceId: String(row.id), metadata: { purchaseId } };
  if (!row.slotDate || !row.startTime) {
    result.skipped += 1;
    await logging.warn('package: janji PENDING tanpa tanggal/jam — dibiarkan', meta);
    return;
  }
  const until = minutesUntil(row.slotDate, row.startTime, now, row.timezone || DEFAULT_TIMEZONE);
  if (until > 0) {
    if (!orders.has(purchaseId)) orders.set(purchaseId, await findPaidOrderForPurchase(purchaseId));
    const order = orders.get(purchaseId);
    if (order && (await confirmPackageAppointment(row, order, now, s.origin as SessionOrigin)) !== 'skipped') result.confirmed += 1;
    return;
  }
  if (-until < UNCONFIRMED_CANCEL_AFTER_MINUTES) {
    result.skipped += 1;
    return;
  }
  // Disetujui tetapi konfirmasinya tidak pernah sampai: catatannya ditutup juga, tanpa refund (uangnya
  // melekat pada pembelian). Penulisan BOOKED yang menyusul ditolak plugin (hanya di atas PENDING).
  const approval = await findApproval(row.id);
  await cancelPackageAppointment(row.id, null, now);
  if (approval?.state === APPROVAL_STATE.APPROVED) await cancelApproved(row.id, now, null, false);
  if (await settlePackageSession(row.id, 'cancelled_unbooked', now)) result.returned += 1;
  await logging.warn('package: janji tidak pernah terkonfirmasi sampai 24 jam lewat jam mulai — dibatalkan, kuota dikembalikan', meta);
}

async function retryConfirmations(result: ReconcileResult, now: Date): Promise<void> {
  for (const purchaseId of await listActivePurchasesNeedingConfirmation(100)) {
    try {
      const order = await findPaidOrderForPurchase(purchaseId);
      if (!order) continue;
      await applyPaidSideEffectsPackage(order, { justPaid: false }, now);
      result.confirmationsRetried += 1;
    } catch (err) {
      result.failed += 1;
      await logging.error('package: mengulang konfirmasi pembelian gagal', err, { resource: 'package_purchase', resourceId: purchaseId });
    }
  }
}

/** Pembelian basi yang ditolak dibatalkan. Yang belum selesai dipindah ke belakang antrean, juga saat galat. */
async function recoverPayment(purchaseId: string, now: Date, result: ReconcileResult): Promise<void> {
  result.paymentsChecked += 1;
  let settled = false;
  try {
    const outcome = await recoverStalePackagePayment(purchaseId, now);
    settled = outcome !== 'waiting' && outcome !== 'stuck';
    if (outcome === 'activated') result.paymentsRecovered += 1;
    else if (outcome === 'released') result.unpaidCancelled += 1;
    else if (outcome === 'stuck') result.paymentsStuck += 1;
  } finally {
    if (!settled) {
      await deferStaleUnpaidPurchase(purchaseId, now).catch((err) =>
        logging.error('package: memindah pembelian basi ke belakang antrean gagal', err, { resource: 'package_purchase', resourceId: purchaseId }),
      );
    }
  }
}

/** Satu lari sekaligus: lihat acquireReconcileLease untuk alasan memilih lease di DB, bukan GET_LOCK. */
export async function reconcilePackageSessions(now: Date = new Date()): Promise<ReconcileResult> {
  const token = await acquireReconcileLease(now, LOCK_TTL_MS);
  if (!token) {
    await logging.warn('package: rekonsiliasi dilewati, lari lain masih berjalan', { resource: 'package_purchase' });
    return { ...emptyResult(), lockedOut: true };
  }
  try {
    return await runReconcile(now);
  } finally {
    await releaseReconcileLease(token).catch((err) =>
      logging.error('package: melepas kunci rekonsiliasi gagal (basi sendiri setelah 30 menit)', err, { resource: 'package_purchase' }),
    );
  }
}

const emptyResult = (): ReconcileResult => ({
  checked: 0,
  returned: 0,
  consumed: 0,
  confirmed: 0,
  cancelledSwept: 0,
  unpaidCancelled: 0,
  paymentsChecked: 0,
  paymentsRecovered: 0,
  paymentsStuck: 0,
  confirmationsRetried: 0,
  skipped: 0,
  orphaned: 0,
  expired: 0,
  remindersSent: 0,
  completed: 0,
  failed: 0,
});

async function runReconcile(now: Date): Promise<ReconcileResult> {
  const result = emptyResult();

  // Sesi milik pembelian cancelled ditangani sapuan khusus di bawah: aturan batas waktu bisa
  // menghitungnya consumed, padahal pembelian yang batal tidak pernah memakai kuota.
  // (Disaring di SQL oleh listScheduledSessions.)
  try {
    result.orphaned = await countScheduledSessionsWithoutAppointment();
    if (result.orphaned > 0) {
      await logging.warn('package: sesi paket tanpa janji di KiviCare — dilewati rekonsiliasi', {
        resource: 'package_purchase',
        metadata: { orphaned: result.orphaned },
      });
    }
  } catch (err) {
    await logging.error('package: menghitung sesi tanpa janji gagal', err, { resource: 'package_purchase' });
  }
  const scheduled = await listScheduledSessions(BATCH);
  const rows = new Map(
    (scheduled.length > 0 ? await listSessionsByIds(scheduled.map((s) => Number(s.appointmentId))) : []).map((r) => [r.id, r]),
  );
  const orders = new Map<string, PaymentOrder | null>();

  for (const s of scheduled) {
    const id = Number(s.appointmentId);
    const row = rows.get(id);
    if (!row) {
      result.skipped += 1;
      await logging.warn('package: sesi paket tanpa janji di KiviCare — dilewati', {
        resource: 'session',
        resourceId: String(id),
        metadata: { purchaseId: s.purchaseItem.purchaseId },
      });
      continue;
    }
    result.checked += 1;
    try {
      if (row.status === SESSION_STATUS.CANCELLED) {
        const settled = await settlePackageSession(id, 'cancelled', now);
        if (settled) result[settled] += 1;
      } else if (row.status === SESSION_STATUS.CHECK_OUT) {
        const settled = await settlePackageSession(id, 'checked_out', now);
        if (settled) result[settled] += 1;
      } else if (row.status === SESSION_STATUS.PENDING && CONFIRMABLE.includes(s.purchaseItem.purchase.status)) {
        await handlePending(s, row, orders, now, result);
      }
    } catch (err) {
      result.failed += 1;
      await logging.error('package: rekonsiliasi satu sesi gagal', err, { resource: 'session', resourceId: String(id) });
    }
  }

  try {
    await sweepCancelledPurchases(now, result);
  } catch (err) {
    result.failed += 1;
    await logging.error('package: sapuan pembelian batal gagal', err, { resource: 'package_purchase' });
  }

  try {
    await retryConfirmations(result, now);
  } catch (err) {
    result.failed += 1;
    await logging.error('package: pengulangan konfirmasi gagal', err, { resource: 'package_purchase' });
  }

  const ttl = unpaidBookingTtlMinutes();
  if (ttl > 0) {
    const before = new Date(now.getTime() - (ttl + STALE_GRACE_MINUTES) * 60_000);
    for (const purchaseId of await listStaleUnpaidPurchaseIds(before, 100)) {
      try {
        if (await cancelPurchaseIfUnpaid(purchaseId, 'unpaid', now)) result.unpaidCancelled += 1;
        else if (result.paymentsChecked < PAYMENT_CHECKS_PER_RUN) await recoverPayment(purchaseId, now, result);
      } catch (err) {
        result.failed += 1;
        await logging.error('package: pelepasan pembelian basi gagal', err, { resource: 'package_purchase', resourceId: purchaseId });
      }
    }
  }

  // Fase 3 (spec 2026-12-18 §3). Selesai lebih dulu: pembelian yang kuotanya habis terpakai tepat saat
  // masa berlakunya lewat dihitung completed, bukan expired.
  await step('selesai', result, () => completeFinished(result));
  await step('kedaluwarsa', result, () => expireOverdue(result, now));
  await step('pengingat', result, () => sendReminders(result, now));
  return result;
}

/** Batch tiap langkah fase 3: paling banyak sekian pembelian per jam; sisanya jam berikutnya. */
const PURCHASE_BATCH = 100;

async function step(name: string, result: ReconcileResult, run: () => Promise<void>): Promise<void> {
  try {
    await run();
  } catch (err) {
    result.failed += 1;
    await logging.error(`package: langkah rekonsiliasi ${name} gagal`, err, { resource: 'package_purchase' });
  }
}

async function completeFinished(result: ReconcileResult): Promise<void> {
  for (const id of await listFullyConsumedActivePurchaseIds(PURCHASE_BATCH)) {
    try {
      const p = await findPurchase(id);
      if (!p || p.status !== PURCHASE_STATUS.ACTIVE || !isFullyConsumed(p.items)) continue;
      if (!(await completePurchase(id))) continue;
      result.completed += 1;
      await logging.audit('package_purchase.completed', {
        userId: null,
        resource: 'package_purchase',
        resourceId: id,
        action: 'package_purchase.completed',
      });
    } catch (err) {
      result.failed += 1;
      await logging.error('package: menandai pembelian selesai gagal', err, { resource: 'package_purchase', resourceId: id });
    }
  }
}

/** Sisa kuota hangus, tanpa refund (keputusan 8 spec awal). Sesi scheduled tetap diselesaikan loop utama. */
async function expireOverdue(result: ReconcileResult, now: Date): Promise<void> {
  for (const id of await listExpiredActivePurchaseIds(now, PURCHASE_BATCH)) {
    try {
      if (!(await expirePurchase(id, now))) continue;
      result.expired += 1;
      await logging.audit('package_purchase.expired', {
        userId: null,
        resource: 'package_purchase',
        resourceId: id,
        action: 'package_purchase.expired',
        metadata: { at: now.toISOString() },
      });
    } catch (err) {
      result.failed += 1;
      await logging.error('package: menandai pembelian kedaluwarsa gagal', err, { resource: 'package_purchase', resourceId: id });
    }
  }
}

/**
 * Penanda diisi SETELAH kirim berhasil; kegagalan kirim dicoba lagi jam berikutnya. Klien tanpa email
 * ditandai juga (dengan peringatan di log), supaya tidak memenuhi batch setiap jam.
 */
async function sendReminders(result: ReconcileResult, now: Date): Promise<void> {
  for (const p of await listReminderCandidates(now, PURCHASE_BATCH)) {
    try {
      const plan = reminderPlan(p, remainingSessions(p.items), now);
      if (!plan) continue;
      const outcome = await deliverPackageReminder(p);
      if (outcome === 'failed') continue;
      await markRemindersSent(p.id, plan.mark, now);
      if (outcome !== 'sent') continue;
      result.remindersSent += 1;
      await logging.audit('package_purchase.reminder_sent', {
        userId: null,
        resource: 'package_purchase',
        resourceId: p.id,
        action: 'package_purchase.reminder_sent',
        metadata: { kind: plan.send, marked: plan.mark },
      });
    } catch (err) {
      result.failed += 1;
      await logging.error('package: pengingat masa berlaku gagal', err, { resource: 'package_purchase', resourceId: p.id });
    }
  }
}
