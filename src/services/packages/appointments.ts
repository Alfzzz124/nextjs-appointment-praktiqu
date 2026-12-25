// src/services/packages/appointments.ts
/**
 * SEMUA penulisan status janji milik paket sesi ada di berkas ini. Ia terdaftar di
 * tests/unit/approval/status-writers-invariant.test.ts dan memeriksa persetujuan psikolog.
 *
 * Membatalkan sesi paket tidak pernah meninggalkan refund untuk janjinya, karena uangnya
 * melekat pada pembelian (spec 2026-12-08 §4). Mengonfirmasi sesi paket memakai jalur yang
 * sama dengan booking lunas: ditahan untuk psikolog ber-approval, atau BOOKED dengan data
 * pembayaran order paket supaya KiviCare mengirim email booking-nya. Sesi yang dijadwalkan staf
 * (origin 'staff') tidak pernah ditahan (spec 2026-12-18 keputusan 4).
 *
 * Notifikasi psikolog untuk sesi yang terkonfirmasi juga berangkat dari sini, karena hanya di sini
 * diketahui panggilan mana yang benar-benar memindahkan statusnya: 'booked' dan 'held' dijawab juga
 * kepada panggilan yang kalah.
 */
import type { PaymentOrder } from '@prisma/client';
import type { SessionOrigin } from '@/repositories/package-purchases.repo';
import { APPOINTMENT_STATUS } from '@/repositories/wp/appointments.repo';
import { cancelAppointment, isStatusConflict, setAppointmentStatus } from '@/repositories/wp/appointments.write';
import { SESSION_STATUS, findSessionById, type SessionRow } from '@/repositories/wp/sessions.repo';
import { closeOnCancel, completeApproval, holdForApproval, shouldHoldForApproval } from '@/services/approval/service';
import { APPROVAL_STATE, findApproval } from '@/services/approval/store';
import { pushApprovalRequested, pushNewSession, type PushActor } from '@/services/push/events';
import { syncSessionReminders } from '@/services/session/reminder-schedule';
import { sessionStarted } from './refund';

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
 * BOOKED dengan data pembayaran order paket, lalu pengingat. Hanya ditulis di atas PENDING
 * (`expectStatus`): janji yang dibatalkan di antara baca dan tulis (mis. admin membatalkan pembeliannya)
 * tidak boleh hidup lagi. Itu dijawab 'skipped'. `announce`: dipanggil hanya bila panggilan ini yang
 * memindahkan statusnya.
 */
async function bookPending(
  appointmentId: number,
  order: Pick<PaymentOrder, 'gateway' | 'wcOrderId' | 'transactionId'>,
  announce: (booked: SessionRow) => void,
): Promise<'booked' | 'skipped'> {
  let res: Awaited<ReturnType<typeof setAppointmentStatus>>;
  try {
    res = await setAppointmentStatus(
      appointmentId,
      APPOINTMENT_STATUS.BOOKED,
      { gateway: order.gateway, wcOrderId: order.wcOrderId, transactionId: order.transactionId },
      { expectStatus: APPOINTMENT_STATUS.PENDING },
    );
  } catch (err) {
    if (isStatusConflict(err)) return 'skipped';
    throw err;
  }
  const booked = await findSessionById(appointmentId);
  if (booked) {
    await syncSessionReminders(booked);
    if (res?.claimed !== false) announce(booked);
  }
  return 'booked';
}

/**
 * Sesi paket yang sudah dibayar lewat pembeliannya: persetujuan psikolog, atau BOOKED. Idempoten.
 * Sesi yang jam mulainya sudah lewat tidak pernah dikonfirmasi lewat sini (juga dari jalur lunas dan
 * pengulangan konfirmasi): tanpa penjaga ini psikolog ber-approval terlewati dan KiviCare menyurati
 * booking untuk sesi yang sudah lewat. Rekonsiliasi per jam yang membereskannya.
 * `origin` sesi 'staff' melewati persetujuan: ia sampai di sini hanya kalau BOOKED-nya gagal ditulis
 * saat staf menjadwalkan. Sesi 'checkout' tidak dikabarkan dari sini: satu notifikasi untuk semua sesi
 * awal paket dikirim bersama aktivasinya (applyPaidSideEffectsPackage).
 */
export async function confirmPackageAppointment(
  row: SessionRow,
  order: Pick<PaymentOrder, 'id' | 'gateway' | 'wcOrderId' | 'transactionId'>,
  now: Date = new Date(),
  origin: SessionOrigin = 'link',
): Promise<ConfirmOutcome> {
  if (row.status !== SESSION_STATUS.PENDING || sessionStarted(row, now)) return 'skipped';

  const approval = await findApproval(row.id);
  if (approval) {
    // Disetujui tapi konfirmasinya belum sampai ke plugin: selesaikan. AWAITING: biarkan.
    if (approval.state === APPROVAL_STATE.APPROVED) await completeApproval(approval);
    return 'skipped';
  }
  if (origin !== 'staff' && (await shouldHoldForApproval(row, now))) {
    const held = await holdForApproval({ row, paymentOrderId: order.id, now, paket: true });
    if (held && origin === 'link') void pushApprovalRequested(row);
    return 'held';
  }

  return bookPending(row.id, order, (booked) => {
    if (origin === 'link') void pushNewSession(booked, 'client');
    else if (origin === 'staff') void pushNewSession(booked, 'staff', null);
  });
}

/**
 * Janji Manual dari kuota paket (spec 2026-12-18 keputusan 4): langsung BOOKED tanpa persetujuan
 * psikolog. Sengaja tidak memanggil shouldHoldForApproval: staf yang menjadwalkan, bukan klien.
 * 'skipped' = janjinya sudah dibatalkan sejak dibuat; pemanggil tidak boleh melaporkannya terjadwal.
 */
export async function bookStaffPackageAppointment(
  appointmentId: number,
  order: Pick<PaymentOrder, 'gateway' | 'wcOrderId' | 'transactionId'>,
  by: PushActor | null = null,
): Promise<'booked' | 'skipped'> {
  return bookPending(appointmentId, order, (booked) => void pushNewSession(booked, 'staff', by));
}
