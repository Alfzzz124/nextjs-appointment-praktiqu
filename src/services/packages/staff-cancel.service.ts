// src/services/packages/staff-cancel.service.ts
/**
 * "Batalkan pembelian" oleh admin klinik atau super admin (spec 2026-12-18 §2).
 *
 *   pending_payment → jalur batal-tak-dibayar fase 2 (cancelReason 'staff'): janji PENDING dilepas,
 *                     tanpa refund. Pembayaran yang sedang berjalan → 409 payment_in_progress.
 *   active          → di bawah kunci baris: status cancelled (cancelReason 'staff') + refund = harga −
 *                     nilai sesi yang memakai kuota (refund.ts). Sesudahnya sesi scheduled yang belum
 *                     mulai dibatalkan satu per satu → returned. Sesi yang sudah mulai dibiarkan;
 *                     rekonsiliasi per jam menyelesaikannya.
 *   lainnya         → 409 purchase_not_cancellable.
 *
 * Satu janji yang gagal dibatalkan dicatat dan tidak menggagalkan pembatalan: sapuan pembelian
 * cancelled di rekonsiliasi per jam mengulangnya.
 */
import type { Actor } from '@/lib/auth';
import { logging } from '@/lib/logging';
import {
  PURCHASE_STATUS,
  SESSION_QUOTA_STATUS,
  STAFF_CANCEL_REASON,
  cancelActivePurchaseLocked,
  findPurchase,
  resolveSession,
  type PurchaseRow,
} from '@/repositories/package-purchases.repo';
import { SESSION_STATUS, listSessionsByIds, type SessionRow } from '@/repositories/wp/sessions.repo';
import type { ServiceScope } from '@/services/service-catalog/scope';
import { cancelPackageAppointment } from './appointments';
import type { PackageError } from './errors';
import { keptAmounts, refundAmountFor, sessionStarted } from './refund';
import { loadInScope } from './staff.service';
import { staffDetail, type StaffPurchaseDetail } from './staff-view';
import { cancelPurchaseIfUnpaid } from './unpaid';

const NOT_CANCELLABLE: PackageError = {
  _tag: 'conflict',
  code: 'purchase_not_cancellable',
  message: 'Pembelian ini tidak bisa dibatalkan lagi.',
};
const PAYMENT_IN_PROGRESS: PackageError = {
  _tag: 'conflict',
  code: 'payment_in_progress',
  message: 'Klien sedang membayar paket ini. Coba lagi beberapa menit lagi.',
};

export const STAFF_CANCELLED_ACTION = 'package_purchase.staff_cancelled';

export type StaffCancelOutcome = { purchase: StaffPurchaseDetail; failedAppointmentIds: number[] };

const scheduledOf = (p: PurchaseRow) =>
  p.items.flatMap((i) => i.sessions.filter((s) => s.status === SESSION_QUOTA_STATUS.SCHEDULED));

async function appointmentRows(p: PurchaseRow): Promise<Map<number, SessionRow>> {
  const ids = scheduledOf(p).map((s) => Number(s.appointmentId));
  return new Map((ids.length > 0 ? await listSessionsByIds(ids) : []).map((r) => [r.id, r] as const));
}

/**
 * Sesi scheduled yang belum mulai: janji dibatalkan lewat plugin, lalu sesi → returned. Mengembalikan
 * janji yang gagal. Tidak pernah melempar: pembatalan dan refundnya sudah tertulis, jadi galat di sini
 * hanya dilaporkan dan diulang sapuan per jam. `before` = janji yang terbaca sebelum transaksi.
 */
async function releaseFutureSessions(
  p: PurchaseRow,
  before: Map<number, SessionRow>,
  actorId: string,
  now: Date,
): Promise<number[]> {
  let rows: Map<number, SessionRow>;
  try {
    rows = await appointmentRows(p); // dibaca ulang: sesi yang tercatat bersamaan belum ada di `before`
  } catch (err) {
    await logging.error('package: janji gagal dibaca setelah staf membatalkan pembelian — sapuan per jam mengulang', err, {
      resource: 'package_purchase',
      resourceId: p.id,
    });
    return scheduledOf(p)
      .map((s) => Number(s.appointmentId))
      .filter((id) => !sessionStarted(before.get(id), now));
  }
  const failed: number[] = [];
  for (const s of scheduledOf(p)) {
    const id = Number(s.appointmentId);
    const row = rows.get(id);
    if (row && sessionStarted(row, now)) continue; // sudah mulai: diselesaikan rekonsiliasi
    if (row && (row.status === SESSION_STATUS.PENDING || row.status === SESSION_STATUS.BOOKED)) {
      try {
        await cancelPackageAppointment(id, actorId, now);
      } catch (err) {
        await logging.error('package: janji gagal dibatalkan saat staf membatalkan pembelian — sapuan per jam mengulang', err, {
          resource: 'session',
          resourceId: String(id),
          metadata: { purchaseId: p.id },
        });
        failed.push(id);
        continue;
      }
    } else if (row && row.status !== SESSION_STATUS.CANCELLED) {
      await logging.warn('package: janji belum mulai tapi sudah CHECK_IN/CHECK_OUT — dibiarkan', {
        resource: 'session',
        resourceId: String(id),
        metadata: { purchaseId: p.id, status: row.status },
      });
      continue;
    }
    try {
      await resolveSession(s.id, SESSION_QUOTA_STATUS.RETURNED, now);
    } catch (err) {
      await logging.error('package: sesi gagal dikembalikan setelah staf membatalkan pembelian — sapuan per jam mengulang', err, {
        resource: 'session',
        resourceId: String(id),
        metadata: { purchaseId: p.id },
      });
      failed.push(id);
    }
  }
  return failed;
}

async function audit(actor: Actor, id: string, metadata: Record<string, unknown>): Promise<void> {
  await logging.audit(STAFF_CANCELLED_ACTION, {
    userId: actor.id,
    resource: 'package_purchase',
    resourceId: id,
    action: STAFF_CANCELLED_ACTION,
    metadata,
  });
}

async function cancelActive(p: PurchaseRow, actor: Actor, reason: string, now: Date): Promise<StaffCancelOutcome> {
  // Janji WP dibaca SEBELUM transaksi: di dalamnya hanya klien tx (pool produksi bisa 1 koneksi).
  // Sesi yang tercatat bersamaan dan tidak ada di peta ini belum mulai (penjadwalan selalu ke masa
  // depan), jadi memang tidak ikut terpakai.
  const rows = await appointmentRows(p);
  const res = await cancelActivePurchaseLocked(p.id, now, (locked) => refundAmountFor(locked, keptAmounts(locked, rows, now)));
  if (!res.ok) throw NOT_CANCELLABLE;

  const failed = await releaseFutureSessions(res.purchase, rows, actor.id, now);
  await audit(actor, p.id, {
    from: PURCHASE_STATUS.ACTIVE,
    reason,
    refundAmount: res.refundAmount.toFixed(2),
    currency: res.purchase.currency,
    refundStatus: res.purchase.refundStatus,
    failedAppointmentIds: failed,
  });
  const fresh = (await findPurchase(p.id)) ?? res.purchase;
  return { purchase: await staffDetail(fresh, now), failedAppointmentIds: failed };
}

async function cancelPending(p: PurchaseRow, actor: Actor, reason: string, now: Date): Promise<StaffCancelOutcome> {
  let cancelled: boolean;
  try {
    cancelled = await cancelPurchaseIfUnpaid(p.id, STAFF_CANCEL_REASON, now);
  } catch (err) {
    // releaseSessions melempar SETELAH status cancelled tertulis: pembatalannya tetap terjadi.
    const after = await findPurchase(p.id);
    if (after?.status !== PURCHASE_STATUS.CANCELLED) throw err;
    await logging.error('package: sebagian janji gagal dilepas saat staf membatalkan pembelian pending', err, {
      resource: 'package_purchase',
      resourceId: p.id,
    });
    cancelled = true;
  }

  if (!cancelled) {
    const again = await findPurchase(p.id);
    // Lunas di antara baca dan batal: pembeliannya sekarang active, jadi refund berlaku.
    if (again?.status === PURCHASE_STATUS.ACTIVE) return cancelActive(again, actor, reason, now);
    if (again?.status === PURCHASE_STATUS.PENDING_PAYMENT) throw PAYMENT_IN_PROGRESS;
    throw NOT_CANCELLABLE;
  }

  const fresh = (await findPurchase(p.id)) ?? p;
  const failed = scheduledOf(fresh).map((s) => Number(s.appointmentId));
  await audit(actor, p.id, { from: PURCHASE_STATUS.PENDING_PAYMENT, reason, refundAmount: null, failedAppointmentIds: failed });
  return { purchase: await staffDetail(fresh, now), failedAppointmentIds: failed };
}

export async function cancelPurchaseByStaff(
  id: string,
  scope: ServiceScope,
  actor: Actor,
  reason: string,
  now: Date = new Date(),
): Promise<StaffCancelOutcome> {
  const p = await loadInScope(id, scope);
  if (p.status === PURCHASE_STATUS.PENDING_PAYMENT) return cancelPending(p, actor, reason, now);
  if (p.status === PURCHASE_STATUS.ACTIVE) return cancelActive(p, actor, reason, now);
  throw NOT_CANCELLABLE;
}
