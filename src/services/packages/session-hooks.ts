// src/services/packages/session-hooks.ts
/**
 * Satu kait untuk semua jalur yang mengubah nasib janji paket (spec 2026-12-08 §4):
 * batal publik/tautan, batal staf, tolak persetujuan, check-out, dan rekonsiliasi per jam.
 *
 *   consumed: check-out; dibatalkan setelah batas waktu (termasuk KiviCare membatalkan janji
 *             yang tidak di-check-in setelah jamnya lewat).
 *   returned: dibatalkan sebelum batas waktu, dibatalkan selagi menunggu persetujuan psikolog,
 *             atau ditolak psikolog.
 *
 * Pembelian lunas yang dibatalkan staf: refundnya sudah dihitung saat itu, jadi janji yang dibatalkan
 * sesudahnya consumed hanya bila sesinya memang tidak direfund (sessionUsesQuota pada cancelledAt).
 *
 * Varian *Safe tidak pernah melempar: jalur pemanggilnya (batal, tolak) sudah terjadi, dan
 * pembukuan kuota yang gagal disusul rekonsiliasi per jam.
 */
import { DEFAULT_TIMEZONE } from '@/lib/time';
import { logging } from '@/lib/logging';
import { findDoctorById } from '@/repositories/wp/doctors.repo';
import { findSessionById } from '@/repositories/wp/sessions.repo';
import {
  PURCHASE_STATUS,
  SESSION_QUOTA_STATUS,
  findSessionByAppointment,
  isPackageAppointment,
  resolveSession,
} from '@/repositories/package-purchases.repo';
import { APPROVAL_STATE, findApproval } from '@/services/approval/store';
import { isBeforeCancelCutoff, purchaseLastValidDate } from './policy';
import { awaitingApprovalIds, sessionUsesQuota, staffRefundedAt } from './refund';

/**
 * 'cancelled_unactivated': dipakai jalur yang baru saja mengaktifkan pembelian (confirmScheduledSessions):
 * saat itu baris pembelian sudah active, jadi status pending_payment tidak lagi terbaca dari DB.
 * 'cancelled_unbooked': Janji Manual yang dibatalkan sebelum sempat di-BOOKED (staff-sessions.service). Sesinya
 * tidak pernah terkonfirmasi, jadi batas 24 jam tidak berlaku.
 */
export type SettleEvent = 'cancelled' | 'cancelled_unactivated' | 'cancelled_unbooked' | 'rejected' | 'checked_out';
export type SettledStatus = 'consumed' | 'returned';

export async function settlePackageSession(
  appointmentId: number,
  event: SettleEvent,
  at: Date = new Date(),
): Promise<SettledStatus | null> {
  const link = await findSessionByAppointment(appointmentId);
  if (!link || link.status !== SESSION_QUOTA_STATUS.SCHEDULED) return null;

  const refundedAt = staffRefundedAt(link.purchaseItem.purchase);
  let next: SettledStatus;
  if (event === 'checked_out') next = 'consumed';
  else if (event === 'rejected' || event === 'cancelled_unactivated' || event === 'cancelled_unbooked') next = 'returned';
  else if (link.purchaseItem.purchase.status === PURCHASE_STATUS.PENDING_PAYMENT) {
    // Pembelian belum pernah lunas: sesi ini tidak pernah memakai kuota, berapa pun jaraknya ke jam mulai.
    next = 'returned';
  } else if (refundedAt) {
    const row = await findSessionById(appointmentId);
    const approval = await findApproval(appointmentId);
    const awaiting = approval ? awaitingApprovalIds(new Map([[appointmentId, approval]]), refundedAt).has(appointmentId) : false;
    next = sessionUsesQuota(link.status, row ?? undefined, awaiting, refundedAt) ? 'consumed' : 'returned';
  } else if ((await findApproval(appointmentId))?.state === APPROVAL_STATE.AWAITING) {
    // Ditahan untuk persetujuan psikolog dan belum pernah terkonfirmasi: sesinya tidak pernah
    // terjadi, sama seperti ditolak. Pemanggil harus menyelesaikan SEBELUM menutup persetujuannya.
    next = 'returned';
  } else {
    const row = await findSessionById(appointmentId);
    const before =
      !!row?.slotDate &&
      !!row.startTime &&
      isBeforeCancelCutoff(row.slotDate, row.startTime, at, row.timezone || DEFAULT_TIMEZONE);
    next = before ? 'returned' : 'consumed';
  }

  if (!(await resolveSession(link.id, next, at))) return null;
  await logging.audit('package_session.settled', {
    userId: null,
    resource: 'package_purchase',
    resourceId: link.purchaseItem.purchaseId,
    action: 'package_session.settled',
    metadata: { appointmentId, event, status: next },
  });
  return next;
}

export async function settlePackageSessionSafe(
  appointmentId: number,
  event: SettleEvent,
  at: Date = new Date(),
): Promise<SettledStatus | null> {
  try {
    return await settlePackageSession(appointmentId, event, at);
  } catch (err) {
    await logging.error('package: menyelesaikan sesi kuota gagal — rekonsiliasi per jam akan menyusul', err, {
      resource: 'session',
      resourceId: String(appointmentId),
      metadata: { event },
    });
    return null;
  }
}

/**
 * Tanggal terakhir (YYYY-MM-DD, zona psikolog) sesi paket boleh berlangsung, atau null: bukan janji
 * paket, atau pembeliannya tanpa masa berlaku. Hanya masa berlaku; batas pemesanan publik tidak ikut.
 * Galat pencarian sengaja merambat: sesi paket tidak boleh lolos melewati masa berlaku.
 */
export async function packageLastValidDate(appointmentId: number): Promise<string | null> {
  const purchase = (await findSessionByAppointment(appointmentId))?.purchaseItem.purchase;
  if (!purchase?.expiresAt) return null;
  const doctor = await findDoctorById(purchase.doctorId);
  return purchaseLastValidDate(purchase.expiresAt, doctor?.timezone || DEFAULT_TIMEZONE);
}

/** "Lunas via paket?" Galat dibaca tidak, supaya jalur batal tetap berjalan seperti sebelumnya. */
export async function isPackageAppointmentSafe(appointmentId: number): Promise<boolean> {
  try {
    return await isPackageAppointment(appointmentId);
  } catch (err) {
    await logging.error('package: memeriksa sesi paket gagal — diperlakukan sebagai janji biasa', err, {
      resource: 'session',
      resourceId: String(appointmentId),
    });
    return false;
  }
}
