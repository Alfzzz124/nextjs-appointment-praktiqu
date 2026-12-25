/**
 * Pembelian paket yang tidak dibayar dilepas setelah TTL yang sama dengan booking publik
 * (spec 2026-12-08 §3): pembelian menjadi cancelled (cancelReason unpaid), janji PENDING-nya
 * dibatalkan lewat plugin, dan sesinya kembali. Pembayaran yang sedang berjalan atau sudah
 * lunas tidak disentuh — sama persis dengan unpaid-booking.ts — termasuk checkout yang baru
 * dibuka (klaim segar, lihat claimPackagePayment).
 *
 * Dijalankan oleh job Action Scheduler `praktiqu_package_unpaid_cancel` (plugin 1.10.0),
 * oleh pembayaran yang gagal/kedaluwarsa, dan oleh rekonsiliasi per jam sebagai cadangan.
 */
import { jobs } from '@/lib/jobs/client';
import { registerJobHandler } from '@/lib/jobs/webhook-handler';
import { logging } from '@/lib/logging';
import {
  PURCHASE_STATUS,
  SESSION_QUOTA_STATUS,
  STAFF_CANCEL_REASON,
  cancelPurchaseIfNoPayment,
  findPurchase,
  resolveSession,
  type PurchaseRow,
} from '@/repositories/package-purchases.repo';
import { SESSION_STATUS, listSessionsByIds, type SessionRow } from '@/repositories/wp/sessions.repo';
import { APPROVAL_STATE, findApprovals } from '@/services/approval/store';
import { unpaidBookingTtlMinutes } from '@/services/public/unpaid-booking';
import { pushCancelled, type PushActor } from '@/services/push/events';
import { cancelPackageAppointment } from './appointments';

/** Hook Action Scheduler. Harus cocok dengan allow-list di Jobs::enqueue() plugin 1.10.0. */
export const PACKAGE_UNPAID_CANCEL_HOOK = 'praktiqu_package_unpaid_cancel' as const;
/** Event webhook yang dikirim Jobs::handle_package_unpaid_cancel(). */
export const PACKAGE_UNPAID_CANCEL_EVENT = 'package.unpaid_cancel' as const;

/** 'staff': admin membatalkan pembelian yang masih pending_payment (spec 2026-12-18 §2). */
export type PurchaseCancelReason = 'unpaid' | 'payment_failed' | 'checkout_failed' | 'staff';

const PURCHASE_ID_RE = /^[a-z0-9]{10,40}$/;

/** Tidak pernah melempar: pembeliannya sudah tertulis, dan 500 akan mengundang pembelian kedua. */
export async function schedulePackageUnpaidCancel(purchaseId: string, now: Date = new Date()): Promise<void> {
  try {
    const ttl = unpaidBookingTtlMinutes();
    if (ttl === 0) return;
    await jobs.enqueue({
      hook: PACKAGE_UNPAID_CANCEL_HOOK,
      runAt: new Date(now.getTime() + ttl * 60_000),
      args: { purchaseId },
    });
  } catch (err) {
    console.error('[package-purchases] pelepasan pembelian tak dibayar gagal dijadwalkan', { purchaseId, err });
  }
}

/**
 * Batalkan janji PENDING atau BOOKED (mis. staf menandainya lunas) yang tidak ditahan untuk
 * persetujuan, lalu kembalikan sesinya; sama dengan sapuan pembelian batal di rekonsiliasi.
 * Janji yang ditahan atau sudah CHECK_IN/CHECK_OUT dibiarkan scheduled (janji hidup tidak
 * boleh kehilangan kuotanya). `releaseAwaiting` (batal staf): janji yang masih menunggu persetujuan
 * ikut dibatalkan, karena pembeliannya tidak pernah lunas dan sudah diputuskan batal.
 *
 * Yang dikabarkan hanya janji yang sudah pernah didengar psikolognya: yang ditandai lunas atau yang
 * menunggu persetujuannya. Yang gagal dibatalkan ikut dikabarkan, karena rekonsiliasi per jam
 * menyelesaikannya tanpa kabar lagi. `by`: staf yang membatalkan, atau null bila otomatis.
 */
export async function releaseSessions(
  purchase: PurchaseRow,
  now: Date,
  releaseAwaiting = false,
  by: PushActor | null = null,
): Promise<void> {
  const scheduled = purchase.items.flatMap((i) => i.sessions.filter((s) => s.status === SESSION_QUOTA_STATUS.SCHEDULED));
  if (scheduled.length === 0) return;
  const ids = scheduled.map((s) => Number(s.appointmentId));
  const rows = new Map((await listSessionsByIds(ids)).map((r) => [r.id, r]));
  // Janji paket yang menunggu psikolog tidak ada pada pembelian yang belum lunas;
  // pemeriksaan ini tetap dijaga, sama seperti unpaid-booking.ts.
  const approvals = await findApprovals(ids);
  const failed: number[] = [];
  const news: { row: SessionRow; refundOwed: boolean }[] = [];
  for (const s of scheduled) {
    const id = Number(s.appointmentId);
    const row = rows.get(id);
    if (row && (row.status === SESSION_STATUS.PENDING || row.status === SESSION_STATUS.BOOKED)) {
      const approval = approvals.get(id);
      if (approval && !(releaseAwaiting && approval.state === APPROVAL_STATE.AWAITING)) {
        // Janji masih hidup: kuotanya tidak boleh kembali. Sesi dibiarkan scheduled.
        await logging.warn('package: janji ditahan persetujuan, tidak dilepas bersama pembelian', {
          resource: 'session',
          resourceId: String(id),
        });
        continue;
      }
      if (row.status === SESSION_STATUS.BOOKED || approval) news.push({ row, refundOwed: false });
      try {
        await cancelPackageAppointment(id, null, now);
      } catch (err) {
        // Sesi dibiarkan scheduled supaya rekonsiliasi bisa menemukannya lagi.
        await logging.error('package: janji gagal dibatalkan saat melepas pembelian', err, {
          resource: 'session',
          resourceId: String(id),
        });
        failed.push(id);
        continue;
      }
    } else if (row && row.status !== SESSION_STATUS.CANCELLED) {
      // CHECK_IN / CHECK_OUT: sesinya benar-benar berjalan; kuotanya tidak dikembalikan.
      await logging.warn('package: janji pembelian batal sudah berjalan, tidak dilepas', {
        resource: 'session',
        resourceId: String(id),
        metadata: { status: row.status },
      });
      continue;
    }
    await resolveSession(s.id, SESSION_QUOTA_STATUS.RETURNED, now);
  }
  if (news.length > 0) void pushCancelled(news, by ?? { role: 'SYSTEM' }, by ? undefined : 'unpaid');
  if (failed.length > 0) {
    throw new Error(`package: pembatalan janji gagal untuk appointment ${failed.join(', ')}`);
  }
}

export async function cancelPurchaseIfUnpaid(
  purchaseId: string,
  reason: PurchaseCancelReason,
  now: Date = new Date(),
  by: PushActor | null = null,
): Promise<boolean> {
  const purchase = await findPurchase(purchaseId);
  if (!purchase || purchase.status !== PURCHASE_STATUS.PENDING_PAYMENT) return false;

  // Ditolak karena checkout sedang dibuka: rekonsiliasi per jam mencobanya lagi.
  if (!(await cancelPurchaseIfNoPayment(purchaseId, reason, now))) return false;
  await releaseSessions(purchase, now, reason === STAFF_CANCEL_REASON, by);
  await logging.audit('package_purchase.cancelled', {
    userId: null,
    resource: 'package_purchase',
    resourceId: purchaseId,
    action: 'package_purchase.cancelled',
    metadata: { reason },
  });
  return true;
}

export async function handlePackageUnpaidCancel(data: Record<string, unknown>): Promise<void> {
  const purchaseId = typeof data.purchaseId === 'string' ? data.purchaseId : '';
  if (!PURCHASE_ID_RE.test(purchaseId)) {
    await logging.warn(`${PACKAGE_UNPAID_CANCEL_EVENT}: purchaseId tidak sah`, { metadata: { data } });
    return;
  }
  await cancelPurchaseIfUnpaid(purchaseId, 'unpaid');
}

// Efek samping saat dimuat; rute webhook jobs mengimpor modul ini untuk itu.
registerJobHandler(PACKAGE_UNPAID_CANCEL_EVENT, (data) => handlePackageUnpaidCancel(data));
