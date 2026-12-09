/**
 * SEMUA penulisan status janji milik paket sesi ada di berkas ini. Ia terdaftar di
 * tests/unit/approval/status-writers-invariant.test.ts dan memeriksa persetujuan psikolog.
 *
 * Membatalkan sesi paket tidak pernah meninggalkan refund untuk janjinya, karena uangnya
 * melekat pada pembelian (spec 2026-12-08 §4). Permintaan persetujuan yang masih menunggu
 * ditutup dengan refundOwed=false.
 */
import { cancelAppointment } from '@/repositories/wp/appointments.write';
import { closeOnCancel } from '@/services/approval/service';

export async function cancelPackageAppointment(
  appointmentId: number,
  actorId: string | null = null,
  now: Date = new Date(),
): Promise<void> {
  // Lewat plugin: email pembatalan KiviCare, telemed, dan pengingat ikut dibereskan.
  await cancelAppointment(appointmentId);
  await closeOnCancel(appointmentId, actorId, now, false);
}
