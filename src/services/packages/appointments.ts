// src/services/packages/appointments.ts
/**
 * SEMUA penulisan status janji milik paket sesi ada di berkas ini. Ia terdaftar di
 * tests/unit/approval/status-writers-invariant.test.ts dan memeriksa persetujuan psikolog.
 *
 * Membatalkan sesi paket tidak pernah meninggalkan refund untuk janjinya, karena uangnya
 * melekat pada pembelian (spec 2026-12-08 §4). Mengonfirmasi sesi paket memakai jalur yang
 * sama dengan booking lunas: ditahan untuk psikolog ber-approval, atau BOOKED dengan data
 * pembayaran order paket supaya KiviCare mengirim email booking-nya.
 */
import type { PaymentOrder } from '@prisma/client';
import { APPOINTMENT_STATUS } from '@/repositories/wp/appointments.repo';
import { cancelAppointment, isStatusConflict, setAppointmentStatus } from '@/repositories/wp/appointments.write';
import { SESSION_STATUS, findSessionById, type SessionRow } from '@/repositories/wp/sessions.repo';
import { closeOnCancel, completeApproval, holdForApproval, shouldHoldForApproval } from '@/services/approval/service';
import { APPROVAL_STATE, findApproval } from '@/services/approval/store';
import { syncSessionReminders } from '@/services/session/reminder-schedule';

export type ConfirmOutcome = 'booked' | 'held' | 'skipped';

export async function cancelPackageAppointment(
  appointmentId: number,
  actorId: string | null = null,
  now: Date = new Date(),
): Promise<void> {
  // Lewat plugin: email pembatalan KiviCare, telemed, dan pengingat ikut dibereskan.
  await cancelAppointment(appointmentId);
  await closeOnCancel(appointmentId, actorId, now, false);
}

/**
 * Sesi paket yang sudah dibayar lewat pembeliannya: persetujuan psikolog, atau BOOKED. Idempoten.
 * BOOKED hanya ditulis di atas PENDING (`expectStatus`): janji yang dibatalkan di antara baca dan tulis
 * (mis. admin membatalkan pembeliannya) tidak boleh hidup lagi. Itu dijawab 'skipped'.
 */
export async function confirmPackageAppointment(
  row: SessionRow,
  order: Pick<PaymentOrder, 'id' | 'gateway' | 'wcOrderId' | 'transactionId'>,
  now: Date = new Date(),
): Promise<ConfirmOutcome> {
  if (row.status !== SESSION_STATUS.PENDING) return 'skipped';

  const approval = await findApproval(row.id);
  if (approval) {
    // Disetujui tapi konfirmasinya belum sampai ke plugin: selesaikan. AWAITING: biarkan.
    if (approval.state === APPROVAL_STATE.APPROVED) await completeApproval(approval);
    return 'skipped';
  }
  if (await shouldHoldForApproval(row, now)) {
    await holdForApproval({ row, paymentOrderId: order.id, now, paket: true });
    return 'held';
  }

  try {
    await setAppointmentStatus(
      row.id,
      APPOINTMENT_STATUS.BOOKED,
      { gateway: order.gateway, wcOrderId: order.wcOrderId, transactionId: order.transactionId },
      { expectStatus: APPOINTMENT_STATUS.PENDING },
    );
  } catch (err) {
    if (isStatusConflict(err)) return 'skipped';
    throw err;
  }
  const booked = await findSessionById(row.id);
  if (booked) await syncSessionReminders(booked);
  return 'booked';
}
