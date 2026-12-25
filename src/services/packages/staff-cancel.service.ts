// src/services/packages/staff-cancel.service.ts
/**
 * "Batalkan pembelian" oleh admin klinik atau super admin (spec 2026-12-18 §2).
 *
 *   pending_payment → jalur batal-tak-dibayar fase 2 (cancelReason 'staff'): janji PENDING dilepas,
 *                     termasuk yang menunggu persetujuan, tanpa refund. Pembayaran yang sedang berjalan → 409 payment_in_progress.
 *   active          → di bawah kunci baris: status cancelled (cancelReason 'staff') + refund = harga −
 *                     nilai sesi yang memakai kuota (sessionUsesQuota di refund.ts). Sesudahnya sesi
 *                     scheduled lainnya dibatalkan satu per satu → returned. Sesi yang memakai kuota
 *                     dibiarkan; rekonsiliasi per jam menyelesaikannya.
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
  returnRefundedSession,
  type PurchaseRow,
} from '@/repositories/package-purchases.repo';
import { SESSION_STATUS, listSessionsByIds, type SessionRow } from '@/repositories/wp/sessions.repo';
import { findApprovals } from '@/services/approval/store';
import { pushPackageCancelled } from '@/services/push/events';
import type { ServiceScope } from '@/services/service-catalog/scope';
import { cancelPackageAppointment } from './appointments';
import { PurchaseViewFailedError, type PackageError } from './errors';
import { awaitingApprovalIds, keptAmounts, refundAmountFor, sessionUsesQuota } from './refund';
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
/** Janji yang gagal dibatalkan sesudah pembatalannya tercatat; diulang sapuan per jam. */
export const STAFF_CANCEL_INCOMPLETE_ACTION = 'package_purchase.staff_cancel_incomplete';

export type StaffCancelOutcome = { purchase: StaffPurchaseDetail; failedAppointmentIds: number[] };

const scheduledOf = (p: PurchaseRow) =>
  p.items.flatMap((i) => i.sessions.filter((s) => s.status === SESSION_QUOTA_STATUS.SCHEDULED));

async function appointmentRows(p: PurchaseRow): Promise<Map<number, SessionRow>> {
  const ids = scheduledOf(p).map((s) => Number(s.appointmentId));
  return new Map((ids.length > 0 ? await listSessionsByIds(ids) : []).map((r) => [r.id, r] as const));
}

const isAlive = (row: SessionRow | undefined): boolean =>
  row?.status === SESSION_STATUS.PENDING || row?.status === SESSION_STATUS.BOOKED;

/** Keadaan janji saat refund dihitung. Refund dan pembatalan janji memutuskan dari data yang sama ini. */
type QuotaContext = { rows: Map<number, SessionRow>; awaiting: Set<number> };

async function quotaContext(p: PurchaseRow, now: Date): Promise<QuotaContext> {
  const rows = await appointmentRows(p);
  return { rows, awaiting: awaitingApprovalIds(await findApprovals(scheduledOf(p).map((s) => Number(s.appointmentId))), now) };
}

/**
 * Sesi scheduled yang tidak memakai kuota (sessionUsesQuota): janji dibatalkan lewat plugin, lalu sesi
 * → returned. Tidak pernah melempar: pembatalan dan refundnya sudah tertulis, jadi galat di sini hanya
 * dilaporkan (`failed`) dan diulang sapuan per jam. `before` = keadaan yang dipakai menghitung refundnya.
 * `released` = janji hidup yang dilepas, termasuk yang gagal: sapuan menyelesaikannya tanpa kabar lagi.
 */
async function releaseUnusedSessions(
  p: PurchaseRow,
  before: QuotaContext,
  actorId: string,
  now: Date,
): Promise<{ failed: number[]; released: SessionRow[] }> {
  const release = scheduledOf(p).filter((s) => {
    const id = Number(s.appointmentId);
    return !sessionUsesQuota(s.status, before.rows.get(id), before.awaiting.has(id), now);
  });
  let rows: Map<number, SessionRow>;
  try {
    rows = await appointmentRows(p); // dibaca ulang: sesi yang tercatat bersamaan belum ada di `before`
  } catch (err) {
    await logging.error('package: janji gagal dibaca setelah staf membatalkan pembelian — sapuan per jam mengulang', err, {
      resource: 'package_purchase',
      resourceId: p.id,
    });
    const failed = release.map((s) => Number(s.appointmentId));
    return { failed, released: failed.map((id) => before.rows.get(id)).filter(isAlive) };
  }
  const failed: number[] = [];
  const released: SessionRow[] = [];
  for (const s of release) {
    const id = Number(s.appointmentId);
    const row = rows.get(id);
    if (isAlive(row)) {
      released.push(row);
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
      await logging.warn('package: janji di-check-in/out selagi pembeliannya dibatalkan (nilainya sudah ikut direfund) — dibiarkan', {
        resource: 'session',
        resourceId: String(id),
        metadata: { purchaseId: p.id, status: row.status },
      });
      continue;
    }
    try {
      // false: pemanggil lain keburu menyelesaikannya. Nilainya sudah direfund, jadi tidak boleh tetap consumed.
      if (!(await resolveSession(s.id, SESSION_QUOTA_STATUS.RETURNED, now))) await returnRefundedSession(s.id, now);
    } catch (err) {
      await logging.error('package: sesi gagal dikembalikan setelah staf membatalkan pembelian — sapuan per jam mengulang', err, {
        resource: 'session',
        resourceId: String(id),
        metadata: { purchaseId: p.id },
      });
      failed.push(id);
    }
  }
  return { failed, released };
}

/** Pembelian terbaru untuk jawaban; `fallback` bila gagal dibaca. Dipanggil setelah pembatalan tertulis, jadi tidak melempar. */
async function reread(fallback: PurchaseRow): Promise<PurchaseRow> {
  try {
    return (await findPurchase(fallback.id)) ?? fallback;
  } catch (err) {
    await logging.error('package: pembelian yang baru dibatalkan staf gagal dibaca ulang', err, {
      resource: 'package_purchase',
      resourceId: fallback.id,
    });
    return fallback;
  }
}

async function outcome(p: PurchaseRow, failed: number[], now: Date): Promise<StaffCancelOutcome> {
  try {
    return { purchase: await staffDetail(p, now), failedAppointmentIds: failed };
  } catch (err) {
    await logging.error('package: rincian pembelian yang baru dibatalkan staf gagal dibangun', err, {
      resource: 'package_purchase',
      resourceId: p.id,
      metadata: { failedAppointmentIds: failed },
    });
    throw new PurchaseViewFailedError(
      'Pembelian SUDAH dibatalkan, tetapi rinciannya gagal dimuat. Muat ulang halaman ini; pembatalan tidak perlu diulang.',
    );
  }
}

async function audit(actor: Actor, id: string, metadata: Record<string, unknown>, action: string = STAFF_CANCELLED_ACTION): Promise<void> {
  await logging.audit(action, {
    userId: actor.id,
    resource: 'package_purchase',
    resourceId: id,
    action,
    metadata,
  });
}

async function cancelActive(p: PurchaseRow, actor: Actor, reason: string, now: Date): Promise<StaffCancelOutcome> {
  // Janji WP dan persetujuan dibaca SEBELUM transaksi: di dalamnya hanya klien tx (pool produksi bisa 1 koneksi).
  // Sesi yang tercatat bersamaan dan tidak ada di peta ini belum mulai (penjadwalan selalu ke masa
  // depan), jadi memang tidak ikut terpakai.
  const before = await quotaContext(p, now);
  const res = await cancelActivePurchaseLocked(p.id, now, (locked) =>
    refundAmountFor(locked, keptAmounts(locked, before.rows, before.awaiting, now)),
  );
  if (!res.ok) throw NOT_CANCELLABLE;

  // Sebelum janji dibatalkan lewat plugin (lambat, satu per satu): proses yang mati di sana tidak boleh
  // menghilangkan alasan, pelaku, dan refundnya.
  await audit(actor, p.id, {
    from: PURCHASE_STATUS.ACTIVE,
    reason,
    refundAmount: res.refundAmount.toFixed(2),
    currency: res.purchase.currency,
    refundStatus: res.purchase.refundStatus,
  });
  const { failed, released } = await releaseUnusedSessions(res.purchase, before, actor.id, now);
  void pushPackageCancelled(res.purchase, released, res.refundAmount.gt(0), { role: actor.role, userId: actor.id });
  if (failed.length > 0) await audit(actor, p.id, { failedAppointmentIds: failed }, STAFF_CANCEL_INCOMPLETE_ACTION);
  return outcome(await reread(res.purchase), failed, now);
}

/** Pembelian pending setelah batal-tak-dibayar berhasil: cancelled, sesi scheduled-nya returned. */
function releasedView(p: PurchaseRow, now: Date): PurchaseRow {
  return {
    ...p,
    status: PURCHASE_STATUS.CANCELLED,
    cancelReason: STAFF_CANCEL_REASON,
    cancelledAt: now,
    items: p.items.map((i) => ({
      ...i,
      sessions: i.sessions.map((s) =>
        s.status === SESSION_QUOTA_STATUS.SCHEDULED ? { ...s, status: SESSION_QUOTA_STATUS.RETURNED, resolvedAt: now } : s,
      ),
    })),
  };
}

async function cancelPending(p: PurchaseRow, actor: Actor, reason: string, now: Date): Promise<StaffCancelOutcome> {
  let cancelled: boolean;
  // Dipakai bila pembacaan ulang gagal: pelepasan yang selesai tanpa galat berarti sesinya sudah returned.
  let known = releasedView(p, now);
  try {
    cancelled = await cancelPurchaseIfUnpaid(p.id, STAFF_CANCEL_REASON, now, { role: actor.role, userId: actor.id });
  } catch (err) {
    // releaseSessions melempar SETELAH status cancelled tertulis: pembatalannya tetap terjadi.
    const after = await findPurchase(p.id).catch(() => null);
    if (after?.status !== PURCHASE_STATUS.CANCELLED) throw err;
    await logging.error('package: sebagian janji gagal dilepas saat staf membatalkan pembelian pending', err, {
      resource: 'package_purchase',
      resourceId: p.id,
    });
    cancelled = true;
    known = after;
  }

  if (!cancelled) {
    const again = await findPurchase(p.id);
    // Lunas di antara baca dan batal: pembeliannya sekarang active, jadi refund berlaku.
    if (again?.status === PURCHASE_STATUS.ACTIVE) return cancelActive(again, actor, reason, now);
    if (again?.status === PURCHASE_STATUS.PENDING_PAYMENT) throw PAYMENT_IN_PROGRESS;
    throw NOT_CANCELLABLE;
  }

  const fresh = await reread(known);
  const failed = scheduledOf(fresh).map((s) => Number(s.appointmentId));
  await audit(actor, p.id, { from: PURCHASE_STATUS.PENDING_PAYMENT, reason, refundAmount: null, failedAppointmentIds: failed });
  return outcome(fresh, failed, now);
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
