/**
 * A paid booking was cancelled: the client's money has to go back, so the booking joins
 * the refund list (the Refund tab of the Persetujuan page) and the clinic admin is told.
 *
 * Before this only a booking still waiting for its psychologist was flagged
 * (closeOnCancel). A booking the psychologist had already approved, or one that never
 * went through approval (switch off), was cancelled with the money in and no trace — test
 * booking 3431 in the 2026-12-07 maintenance report. Every cancel path now calls this one
 * function after its own cancellation: a staff or psychologist status change, a bulk
 * cancel, and the client's own cancel link (decided 2026-12-07: a client's cancel is
 * flagged too, and the clinic admin decides per case).
 *
 * "Paid" means one of two things (decided 2026-12-07): a session_approvals record, which
 * only a paid booking gets (online, or marked paid by staff with the switch on); or a paid
 * payment_orders row. A booking staff marked paid by hand with the switch off leaves
 * neither, so it is not flagged — the app cannot tell it from an unpaid manual booking.
 *
 * Only the call that makes the refund owed writes the audit row and sends the mail, so
 * this is safe to call twice, or alongside a payment that lands after the cancel
 * (paid-after-cancel), which uses the same record.
 */
import type { PaymentOrder } from '@prisma/client';
import { prisma } from '@/lib/db';
import { sendEmail } from '@/lib/email';
import { logging } from '@/lib/logging';
import { getPublicAppUrl } from '@/lib/public-url';
import { findClinicById } from '@/repositories/wp/clinics.repo';
import { findSessionById, type SessionRow } from '@/repositories/wp/sessions.repo';
import { closeOnCancel } from '@/services/approval/service';
import { isPackageAppointmentSafe } from '@/services/packages/session-hooks';
import {
  APPROVAL_STATE,
  cancelApproved,
  findApproval,
  paymentOrdersByIds,
  recordRefundNeeded,
  type PaymentSummary,
} from '@/services/approval/store';
import { escapeHtml } from '@/services/session/reminder-email';
import { refundRecipient } from './paid-after-cancel';

/** Who cancelled. A client's own cancel link has no app user; wpUserId is null then. */
export type Canceller = {
  userId: string | null;
  wpUserId: number | null;
  role: 'CLIENT' | 'PROFESSIONAL' | 'CLINIC_ADMIN' | 'SUPER_ADMIN' | 'RECEPTIONIST' | string;
};

export const CLIENT_CANCELLER: Canceller = { userId: null, wpUserId: null, role: 'CLIENT' };

/**
 * Call after the appointment is CANCELLED. True when this call put the booking on the
 * refund list; false when it was unpaid, or already owed, or already refunded.
 */
export async function flagRefundOnCancel(
  appointmentId: number,
  by: Canceller,
  now: Date = new Date(),
): Promise<boolean> {
  // Sesi paket (spec 2026-12-08 §4): uangnya melekat pada pembelian, bukan pada janji ini.
  // Permintaan persetujuan yang masih menunggu ditutup TANPA refund, dan tidak ada yang
  // disurati. Batal setelah batas waktu menghabiskan kuota, bukan uang.
  if (await isPackageAppointmentSafe(appointmentId)) {
    await closeOnCancel(appointmentId, by.userId, now, false);
    return false;
  }
  const owed = await markOwed(appointmentId, by, now);
  if (!owed) return false;

  await logging.audit('session.cancelled_paid', {
    userId: by.userId,
    resource: 'session',
    resourceId: String(appointmentId),
    action: 'session.cancelled_paid',
    metadata: { refundStatus: 'NEEDED', via: owed.via, cancelledBy: by.role, paymentOrderId: owed.paymentOrderId },
  });

  try {
    await tellClinic(appointmentId, by, owed.paymentOrderId);
  } catch (err) {
    // The record is what matters; the Refund tab shows it whether or not the mail went.
    await logging.error('Refund on cancel: the mail to the clinic failed', err, {
      resource: 'session',
      resourceId: String(appointmentId),
    });
  }
  return true;
}

type Owed = { via: 'awaiting' | 'approved' | 'paid_order'; paymentOrderId: string | null };

async function markOwed(appointmentId: number, by: Canceller, now: Date): Promise<Owed | null> {
  // Waiting for its psychologist: the record closes as CANCELLED with the refund NEEDED.
  if (await closeOnCancel(appointmentId, by.userId, now)) {
    return { via: 'awaiting', paymentOrderId: (await findApproval(appointmentId))?.paymentOrderId ?? null };
  }

  const approval = await findApproval(appointmentId);
  if (approval) {
    // Approved and booked, then cancelled. Any other record already owes the refund, has
    // paid it, or is AWAITING because closeOnCancel just lost a race — nothing to add.
    if (approval.state !== APPROVAL_STATE.APPROVED) return null;
    if (!(await cancelApproved(appointmentId, now, by.userId))) return null;
    return { via: 'approved', paymentOrderId: approval.paymentOrderId };
  }

  // No approval record: the psychologist approves nothing, so only a paid order says the
  // money is in.
  const order = await latestPaidOrder(appointmentId);
  if (!order) return null;
  const row = await findSessionById(appointmentId);
  if (!row) return null;
  const created = await recordRefundNeeded({
    appointmentId,
    doctorWpUserId: row.professionalId,
    clinicId: row.clinicId,
    paymentOrderId: order.id,
    now,
  });
  return created ? { via: 'paid_order', paymentOrderId: order.id } : null;
}

async function latestPaidOrder(appointmentId: number): Promise<PaymentOrder | null> {
  return prisma.paymentOrder.findFirst({
    where: { appointmentId: String(appointmentId), status: 'paid' },
    orderBy: [{ paidAt: 'desc' }, { createdAt: 'desc' }],
  });
}

async function tellClinic(appointmentId: number, by: Canceller, paymentOrderId: string | null): Promise<void> {
  const row = await findSessionById(appointmentId);
  if (!row) return;
  // The clinic's admin cancelled it themself: they know, and the Refund tab shows it.
  if (by.wpUserId !== null) {
    const clinic = await findClinicById(BigInt(row.clinicId));
    if (clinic && clinic.clinicAdminId > 0n && clinic.clinicAdminId === BigInt(by.wpUserId)) return;
  }
  const to = await refundRecipient(row.clinicId);
  if (!to) {
    await logging.warn('Refund on cancel: the clinic has no admin or clinic email to tell', {
      resource: 'session',
      resourceId: String(appointmentId),
      metadata: { clinicId: row.clinicId },
    });
    return;
  }
  const payment = paymentOrderId ? ((await paymentOrdersByIds([paymentOrderId])).get(paymentOrderId) ?? null) : null;
  const built = buildRefundOnCancelEmail(row, by, payment, to.name);
  await sendEmail({ to: to.email, subject: built.subject, html: built.html, text: built.text, template: 'refund-on-cancel' });
}

const WHO: Record<string, string> = {
  CLIENT: 'klien sendiri',
  PROFESSIONAL: 'psikolog',
  CLINIC_ADMIN: 'admin klinik',
  SUPER_ADMIN: 'super admin',
  RECEPTIONIST: 'resepsionis',
};

export function formatPaid(p: PaymentSummary): string {
  const rupiah = `Rp ${p.expectedAmount.toLocaleString('id-ID')}`;
  if (p.chargedCurrency !== 'IDR' && p.chargedAmount !== null) {
    return `${p.chargedCurrency} ${p.chargedAmount.toFixed(2)} (${rupiah})`;
  }
  return rupiah;
}

export function buildRefundOnCancelEmail(
  row: SessionRow,
  by: Canceller,
  payment: PaymentSummary | null,
  name: string,
): { subject: string; text: string; html: string } {
  const when = [row.slotDate, row.startTime?.slice(0, 5)].filter(Boolean).join(' ');
  const link = `${getPublicAppUrl()}/dashboard/persetujuan?tab=refund`;
  const paid = payment
    ? `Pembayaran: ${formatPaid(payment)}, order WooCommerce #${payment.wcOrderId} (${payment.gateway}).`
    : 'Pembayaran ditandai lunas oleh staf, tanpa order online.';
  const paragraphs = [
    `Halo ${name},`,
    `Booking ${row.clientName} yang sudah dibayar dibatalkan oleh ${WHO[by.role] ?? 'staf'}. Dananya perlu dikembalikan ke klien, kecuali kebijakan klinik berkata lain.`,
    `Janji temu: ${when} dengan ${row.professionalName} (ID ${row.id}). ${paid}`,
    'Booking ini sudah masuk tab Refund di halaman Persetujuan. Setelah dananya dikembalikan, tandai selesai di sana; bila tidak direfund, tandai selesai dengan catatan alasannya.',
  ];
  return {
    subject: `Booking lunas dibatalkan, perlu refund: ${row.clientName}`,
    text: [...paragraphs, link].join('\n\n'),
    html:
      paragraphs.map((p) => `<p>${escapeHtml(p)}</p>`).join('\n') +
      `\n<p><a href="${escapeHtml(link)}">Buka tab Refund</a></p>`,
  };
}
