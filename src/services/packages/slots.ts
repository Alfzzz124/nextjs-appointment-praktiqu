// src/services/packages/slots.ts
/**
 * Slot untuk sesi paket. Aturannya SAMA dengan booking publik (spec 2026-12-08 §3):
 * isTooSoon, jam praktik, libur, janji lain, Google Calendar (tanpa cache saat menulis),
 * jeda, dan batas tanggal (pemesanan publik atau masa berlaku). Bedanya satu: layanan
 * paket boleh tidak publik, jadi pemeriksaannya lewat generateSlots, bukan pembaca publik.
 */
import { PROFESSIONAL_STATUS, findDoctorById } from '@/repositories/wp/doctors.repo';
import { findConflictingAppointments } from '@/repositories/wp/appointments.repo';
import { isTooSoon, minutesUntil } from '@/services/booking/booking-policy';
import { toMinutes } from '@/services/booking/slot-math';
import { googleBusyForRange } from '@/services/integrations/google-busy.service';
import { generateSlots } from '@/services/professional/availability.service';
import { slotsForRange, type PublicDaySlots } from '@/services/public/public-catalog.service';
import type { PackageError } from './errors';

export type SlotTarget = { doctorId: number; clinicId: number; serviceId: number; durationMinutes: number };
export type SlotVerdict = 'ok' | 'too_soon' | 'beyond_validity' | 'taken';

const pad = (n: number) => String(n).padStart(2, '0');

/** `HH:MM` → `HH:MM:SS`. */
export function hhmmss(t: string): string {
  return t.length === 5 ? `${t}:00` : t;
}

/** Jam + menit, tanpa membungkus tengah malam (pembanding tumpang tindih tetap benar). */
export function plusMinutes(time: string, minutes: number): string {
  const total = toMinutes(time) + minutes;
  return `${pad(Math.floor(total / 60))}:${pad(total % 60)}:00`;
}

export async function packageSlotsForRange(
  target: SlotTarget,
  range: { from: string; to: string; lastDate: string },
  now: Date = new Date(),
): Promise<PublicDaySlots[]> {
  const doctor = await findDoctorById(BigInt(target.doctorId));
  if (!doctor || doctor.status !== PROFESSIONAL_STATUS.ACTIVE) return [];
  if (range.from > range.lastDate) return [];
  const to = range.to < range.lastDate ? range.to : range.lastDate;
  return slotsForRange({
    doctor,
    professionalId: target.doctorId,
    clinicId: BigInt(target.clinicId),
    durationMinutes: target.durationMinutes,
    from: range.from,
    to,
    now,
  });
}

/** Jam praktik lewat generateSlots (libur, janji lain, Google ter-cache, jeda), lalu Google langsung. */
async function freeInSchedule(
  target: SlotTarget,
  slot: { date: string; startTime: string; timeZone: string },
): Promise<'ok' | 'taken'> {
  // Durasi sesinya, bukan durasi layanan saat ini: janjinya dibuat sepanjang itu, dan
  // packageSlotsForRange menawarkan jamnya dengan durasi yang sama.
  const free = await generateSlots(target.doctorId, slot.date, target.serviceId, target.clinicId, {
    durationMinutes: target.durationMinutes,
  });
  const hhmm = slot.startTime.slice(0, 5);
  if (!free.some((s) => s.startTime.slice(0, 5) === hhmm)) return 'taken';

  // Langsung ke Google, bukan cache: ini pemeriksaan terakhir sebelum jam klien dikunci.
  // googleBusyForRange gagal-terbuka, jadi gangguan Google tidak menghentikan penjualan.
  const busy = await googleBusyForRange({
    professionalId: target.doctorId,
    from: slot.date,
    to: slot.date,
    timeZone: slot.timeZone,
    cache: false,
  });
  const start = toMinutes(slot.startTime);
  const end = start + target.durationMinutes;
  if ((busy[slot.date] ?? []).some((b) => b.start < end && b.end > start)) return 'taken';
  return 'ok';
}

export async function checkPackageSlot(
  target: SlotTarget,
  slot: { date: string; startTime: string; lastDate: string; timeZone: string },
  now: Date = new Date(),
): Promise<SlotVerdict> {
  if (isTooSoon(slot.date, slot.startTime, now)) return 'too_soon';
  if (slot.date > slot.lastDate) return 'beyond_validity';
  return freeInSchedule(target, slot);
}

export type StaffSlotVerdict = 'ok' | 'past' | 'crosses_midnight' | 'beyond_validity' | 'taken';

/**
 * Slot Janji Manual dari kuota paket (spec 2026-12-18 §2). Staf tidak terkena jeda minimum booking
 * publik (isTooSoon sengaja hanya untuk publik); jam mulainya cukup di masa depan. Tanpa
 * outsideSchedule: aturan jadwal yang sama dengan sesi paket. Dengan outsideSchedule (aturan "Jam lain
 * / di luar jadwal"): hanya tidak boleh bentrok dengan janji psikolog yang masih hidup.
 */
export async function checkStaffPackageSlot(
  target: SlotTarget,
  slot: { date: string; startTime: string; lastDate: string; timeZone: string; outsideSchedule: boolean },
  now: Date = new Date(),
): Promise<StaffSlotVerdict> {
  if (minutesUntil(slot.date, slot.startTime, now, slot.timeZone) <= 0) return 'past';
  // Jam selesai harus tetap di hari yang sama (TIME KiviCare tidak membungkus tengah malam).
  if (toMinutes(slot.startTime) + target.durationMinutes >= 24 * 60) return 'crosses_midnight';
  if (slot.date > slot.lastDate) return 'beyond_validity';
  if (!slot.outsideSchedule) return freeInSchedule(target, slot);
  const clashes = await findConflictingAppointments({
    doctorId: BigInt(target.doctorId),
    date: slot.date,
    startTime: slot.startTime,
    endTime: plusMinutes(slot.startTime, target.durationMinutes),
  });
  return clashes.length > 0 ? 'taken' : 'ok';
}

/** Galat untuk jawaban 409/422 yang menyebut sesi mana (`packageItemId`/`purchaseItemId`, `date`, `startTime`). */
export function slotProblem(verdict: Exclude<SlotVerdict, 'ok'>, at: Record<string, string>): PackageError {
  switch (verdict) {
    case 'too_soon':
      return {
        _tag: 'conflict',
        code: 'booking_too_soon',
        message: 'Jadwal ini terlalu dekat untuk dipesan online. Pilih jam yang lebih siang.',
        extra: at,
      };
    case 'beyond_validity':
      return { _tag: 'unprocessable', code: 'beyond_validity', message: 'Tanggal ini melewati masa berlaku paket.', extra: at };
    case 'taken':
      return { _tag: 'conflict', code: 'slot_taken', message: 'Jadwal ini baru saja terisi. Pilih jam lain.', extra: at };
  }
}
