// src/services/packages/paid.service.ts
/**
 * Pembayaran paket lunas (spec 2026-12-08 §3, markPaid → applyPaidSideEffectsPackage).
 * Idempoten dan boleh diulang seperti jalur publik: webhook, polling status, dan
 * rekonsiliasi per jam bisa memanggilnya berkali-kali.
 *
 *   - Pembelian pending_payment → active (sekali), purchasedAt = sekarang, expiresAt = akhir
 *     hari terakhir masa berlaku (zona klinik).
 *   - Setiap janji awal yang masih PENDING diproses seperti booking lunas (confirmPackageAppointment).
 *     Janji yang sudah dibatalkan diselesaikan sebagai sesi kuota.
 *   - Email konfirmasi paket dengan tautan penjadwalan: dikirim oleh pemanggil mana pun selama
 *     package_purchases.confirmationSentAt masih NULL, dan hanya ditandai setelah terkirim.
 *   - Uang masuk untuk pembelian yang sudah cancelled → refund ditandai dan admin klinik disurati
 *     (idempoten lewat refundAmount IS NULL, jadi aman diulang).
 *   - Notifikasi hanya dari panggilan yang mengaktifkan pembelian (sesudah semua sesi awalnya
 *     dikonfirmasi) atau yang menandai refundnya.
 */
import { Prisma, type PaymentOrder } from '@prisma/client';
import { sendEmail } from '@/lib/email';
import { jobs } from '@/lib/jobs/client';
import { logging } from '@/lib/logging';
import { scheduleTokenFor } from '@/lib/public/package-token';
import { getPublicAppUrl } from '@/lib/public-url';
import { DEFAULT_TIMEZONE, buildUtcDateTime } from '@/lib/time';
import {
  PURCHASE_STATUS,
  SESSION_QUOTA_STATUS,
  STAFF_CANCEL_REASON,
  activatePurchase,
  findPurchase,
  markConfirmationSent,
  markRefundOwed,
  type PurchaseRow,
  type SessionOrigin,
} from '@/repositories/package-purchases.repo';
import { findDoctorById } from '@/repositories/wp/doctors.repo';
import { findPatientLanguage } from '@/repositories/wp/patient-language.repo';
import { SESSION_STATUS, listSessionsByIds } from '@/repositories/wp/sessions.repo';
import { findWpUserContact } from '@/services/approval/store';
import { toMinutes } from '@/services/booking/slot-math';
import { refundRecipient } from '@/services/payments/paid-after-cancel';
import { pushPackageActivated, pushPackagePaidAfterCancel } from '@/services/push/events';
import { formatWaktu } from '@/services/session/reminder-email';
import { confirmPackageAppointment } from './appointments';
import { buildPackageConfirmationEmail, buildPurchasePaidAfterCancelEmail } from './emails';
import { expiresAtFor } from './policy';
import { sessionStarted } from './refund';
import { settlePackageSessionSafe } from './session-hooks';
import { purchaseView } from './view';

/** Jumlah sesi yang BOOKED atau ditahan untuk persetujuan oleh panggilan ini. */
export async function confirmScheduledSessions(purchase: PurchaseRow, order: PaymentOrder, now: Date): Promise<number> {
  const scheduled = purchase.items.flatMap((i) => i.sessions.filter((s) => s.status === SESSION_QUOTA_STATUS.SCHEDULED));
  if (scheduled.length === 0) return 0;
  const rows = await listSessionsByIds(scheduled.map((s) => Number(s.appointmentId)));
  const origins = new Map(scheduled.map((s) => [Number(s.appointmentId), s.origin as SessionOrigin]));
  let confirmed = 0;
  for (const row of rows) {
    try {
      if (row.status === SESSION_STATUS.CANCELLED) {
        // Dibatalkan sebelum pembelian lunas: kuota tidak pernah terpakai, batas 24 jam tidak berlaku.
        const unactivated = purchase.status === PURCHASE_STATUS.PENDING_PAYMENT;
        await settlePackageSessionSafe(row.id, unactivated ? 'cancelled_unactivated' : 'cancelled', now);
        continue;
      }
      const outcome = await confirmPackageAppointment(row, order, now, origins.get(row.id));
      if (outcome !== 'skipped') confirmed += 1;
    } catch (err) {
      // Dicatat, tidak dilempar: panggilan berikutnya (polling, rekonsiliasi) mengulang sesi ini.
      await logging.error('package: mengonfirmasi sesi paket gagal', err, {
        resource: 'session',
        resourceId: String(row.id),
        metadata: { purchaseId: purchase.id },
      });
    }
  }
  return confirmed;
}

export type ConfirmationDelivery = 'sent' | 'no_email' | 'failed';

/**
 * Kirim email konfirmasi paket (dengan tautan penjadwalan) sekali, tanpa menandai apa pun. Tidak pernah
 * melempar. Dipakai jalur lunas (lewat sendPackageConfirmation) dan "Kirim ulang tautan" staf
 * (spec 2026-12-18 §2), yang mengirim TAUTAN YANG SAMA: token tautan deterministik per pembelian.
 */
export async function deliverPackageConfirmation(purchaseId: string, now: Date = new Date()): Promise<ConfirmationDelivery> {
  try {
    const purchase = await findPurchase(purchaseId);
    // Dibatalkan di antara pemanggil dan sini: tautannya sudah mati, jangan kabari klien paketnya aktif.
    if (!purchase || purchase.status === PURCHASE_STATUS.CANCELLED) return 'failed';
    const contact = await findWpUserContact(Number(purchase.patientId));
    if (!contact) {
      await logging.warn('package: klien tanpa email — konfirmasi paket tidak terkirim', {
        resource: 'package_purchase',
        resourceId: purchaseId,
      });
      return 'no_email';
    }
    const view = await purchaseView(purchase, now);
    const doctor = await findDoctorById(purchase.doctorId);
    const tz = doctor?.timezone || DEFAULT_TIMEZONE;
    const language = await findPatientLanguage(Number(purchase.patientId));
    const scheduledRows = view.sessions.filter((s) => s.status === SESSION_QUOTA_STATUS.SCHEDULED && s.date && s.startTime);
    const fmt = (s: (typeof scheduledRows)[number]) => {
      const w = formatWaktu(buildUtcDateTime(s.date!, toMinutes(s.startTime!), tz), tz, language);
      return { serviceName: s.serviceName, tanggal: w.tanggal, jam: w.jam };
    };
    // Janji PENDING milik pembelian aktif = ditahan untuk persetujuan psikolog, belum terjadwal.
    const held = (s: (typeof scheduledRows)[number]) => s.appointmentStatus === SESSION_STATUS.PENDING;
    // PENDING yang jamnya sudah lewat tidak pernah dikonfirmasi (confirmPackageAppointment) dan tidak akan
    // ditanggapi lagi: tidak ditulis terjadwal maupun menunggu persetujuan.
    const passed = (s: (typeof scheduledRows)[number]) =>
      held(s) && sessionStarted({ slotDate: s.date, startTime: s.startTime, timezone: tz }, now);
    const sessions = scheduledRows.filter((s) => !held(s)).map(fmt);
    const awaitingApproval = scheduledRows.filter((s) => held(s) && !passed(s)).map(fmt);
    const built = buildPackageConfirmationEmail(
      {
        clientName: contact.name,
        packageName: view.packageName,
        professionalName: view.professionalName,
        sessions,
        awaitingApproval,
        remaining: view.items.reduce((n, i) => n + i.remaining, 0),
        expiresOn: purchase.expiresAt ? formatWaktu(purchase.expiresAt, tz, language).tanggal : null,
        link: `${getPublicAppUrl()}/paket/${scheduleTokenFor(purchase.id)}`,
      },
      language,
    );
    const sent = await sendEmail({ to: contact.email, subject: built.subject, html: built.html, text: built.text, template: 'package_confirmation' });
    if (sent && sent.ok === false) {
      await logging.error('package: email konfirmasi paket ditolak pengirim', sent, { resource: 'package_purchase', resourceId: purchaseId });
      return 'failed';
    }
    return 'sent';
  } catch (err) {
    await logging.error('package: email konfirmasi paket gagal', err, { resource: 'package_purchase', resourceId: purchaseId });
    return 'failed';
  }
}

export async function sendPackageConfirmation(purchaseId: string, now: Date = new Date()): Promise<void> {
  if ((await deliverPackageConfirmation(purchaseId, now)) !== 'sent') return;
  // Ditandai hanya setelah terkirim; gagal kirim membiarkannya NULL supaya panggilan berikutnya mengulang.
  // Proses yang mati di antara kirim dan tanda ini mengirim satu email dobel: diterima.
  try {
    await markConfirmationSent(purchaseId, now);
  } catch (err) {
    await logging.error('package: email konfirmasi paket gagal', err, { resource: 'package_purchase', resourceId: purchaseId });
  }
}

export async function recordPurchasePaidAfterCancel(purchase: PurchaseRow, order: PaymentOrder, now: Date): Promise<void> {
  const usd = purchase.currency === 'USD' && purchase.priceUsd !== null;
  const amount = usd ? purchase.priceUsd! : new Prisma.Decimal(purchase.price);
  // Catatan lebih dulu: replay yang datang selagi email dikirim harus sudah menemukannya.
  if (!(await markRefundOwed(purchase.id, amount))) return;

  await logging.audit('package_purchase.paid_after_cancel', {
    userId: null,
    resource: 'package_purchase',
    resourceId: purchase.id,
    action: 'package_purchase.paid_after_cancel',
    metadata: { wcOrderId: order.wcOrderId, paymentOrderId: order.id, refundAmount: amount.toFixed(2), at: now.toISOString() },
  });
  void pushPackagePaidAfterCancel(purchase);

  const to = await refundRecipient(Number(purchase.clinicId));
  if (!to) {
    await logging.warn('Paket dibayar setelah batal: klinik tanpa admin atau email', {
      resource: 'package_purchase',
      resourceId: purchase.id,
    });
    return;
  }
  try {
    const contact = await findWpUserContact(Number(purchase.patientId));
    const built = buildPurchasePaidAfterCancelEmail({
      name: to.name,
      clientName: contact?.name ?? 'Klien',
      packageName: purchase.packageName,
      purchaseId: purchase.id,
      wcOrderId: order.wcOrderId,
      gateway: order.gateway,
      amount: usd ? `USD ${amount.toFixed(2)}` : `Rp ${purchase.price.toLocaleString('id-ID')}`,
    });
    await sendEmail({ to: to.email, subject: built.subject, html: built.html, text: built.text, template: 'package-paid-after-cancel' });
  } catch (err) {
    await logging.error('Paket dibayar setelah batal: email ke klinik gagal', err, {
      resource: 'package_purchase',
      resourceId: purchase.id,
    });
  }
}

/**
 * Order lunas milik pembelian cancelled. Dibatalkan staf SETELAH lunas (fase 3): uangnya sudah
 * diperhitungkan di refund pembatalan itu, jadi replay webhook/polling bukan pembayaran-setelah-batal.
 * Selain itu: pembayaran-setelah-batal. Tanpa gerbang justPaid: bila proses mati setelah markPaid,
 * polling/rekonsiliasi berikutnya tetap mencatatnya (markRefundOwed idempoten).
 */
async function paidWhileCancelled(purchase: PurchaseRow, order: PaymentOrder, now: Date): Promise<void> {
  if (purchase.cancelReason === STAFF_CANCEL_REASON && purchase.purchasedAt) return;
  await recordPurchasePaidAfterCancel(purchase, order, now);
}

export async function applyPaidSideEffectsPackage(
  order: PaymentOrder,
  opts: { justPaid?: boolean } = {},
  now: Date = new Date(),
): Promise<void> {
  if (!order.packagePurchaseId) return;
  const purchase = await findPurchase(order.packagePurchaseId);
  if (!purchase) return;

  if (purchase.status === PURCHASE_STATUS.CANCELLED) {
    await paidWhileCancelled(purchase, order, now);
    return;
  }

  let activated = false;
  if (purchase.status === PURCHASE_STATUS.PENDING_PAYMENT) {
    const doctor = await findDoctorById(purchase.doctorId);
    activated = await activatePurchase(
      purchase.id,
      now,
      expiresAtFor(now, purchase.validityDays, doctor?.timezone || DEFAULT_TIMEZONE),
    );
    if (!activated) {
      // Pemanggil lain mengaktifkannya di antara baca dan tulis (ia yang mengirim email), atau
      // pembeliannya baru saja dibatalkan: uangnya sudah masuk, jadi harus tercatat untuk dikembalikan.
      const again = await findPurchase(purchase.id);
      if (again?.status === PURCHASE_STATUS.CANCELLED) await paidWhileCancelled(again, order, now);
      if (!again || again.status !== PURCHASE_STATUS.ACTIVE) return;
    }
  } else if (purchase.status !== PURCHASE_STATUS.ACTIVE) {
    return;
  }

  await jobs.cancel({ hook: 'praktiqu_payment_auto_cancel', args: { wcOrderId: order.wcOrderId } });
  await confirmScheduledSessions(purchase, order, now);
  if (activated) void pushPackageActivated(purchase, Number(order.expectedAmount) === 0);
  // Pembelian aktif yang konfirmasinya belum terkirim (termasuk karena proses sebelumnya terhenti).
  const current = purchase.status === PURCHASE_STATUS.ACTIVE ? purchase : await findPurchase(purchase.id);
  if (current && !current.confirmationSentAt) await sendPackageConfirmation(purchase.id, now);
}
