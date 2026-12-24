/**
 * Slot sesi paket diperiksa dengan durasi yang DIBELI, bukan durasi layanan saat ini: janjinya dibuat
 * sepanjang item pembelian, dan GET slots juga memakai durasi item. generateSlots, slotsForRange, dan
 * pemeriksa slotnya asli; hanya pembacaan DB dan panggilan plugin yang dipalsukan.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Actor } from '@/lib/auth';

const doctors = vi.hoisted(() => ({ findDoctorById: vi.fn() }));
vi.mock('@/repositories/wp/doctors.repo', async (orig) => ({ ...(await orig<typeof import('@/repositories/wp/doctors.repo')>()), ...doctors }));
const services = vi.hoisted(() => ({ listServicesForDoctor: vi.fn(), findMappingsByIds: vi.fn() }));
vi.mock('@/repositories/wp/services.repo', async (orig) => ({ ...(await orig<typeof import('@/repositories/wp/services.repo')>()), ...services }));
const sessions = vi.hoisted(() => ({ listClinicSessions: vi.fn() }));
vi.mock('@/repositories/wp/clinic-sessions.repo', async (orig) => ({ ...(await orig<typeof import('@/repositories/wp/clinic-sessions.repo')>()), ...sessions }));
const blocked = vi.hoisted(() => ({ collectBlockedRanges: vi.fn() }));
vi.mock('@/services/booking/blocked-ranges.service', () => blocked);
const approval = vi.hoisted(() => ({ requiresApproval: vi.fn() }));
vi.mock('@/services/approval/settings', async (orig) => ({ ...(await orig<typeof import('@/services/approval/settings')>()), ...approval }));
vi.mock('@/services/integrations/google-busy.service', () => ({ googleBusyForRange: async () => ({}) }));
const repo = vi.hoisted(() => ({ findPurchase: vi.fn(), recordSession: vi.fn(), findPaidOrderForPurchase: vi.fn() }));
vi.mock('@/repositories/package-purchases.repo', async (orig) => ({ ...(await orig<typeof import('@/repositories/package-purchases.repo')>()), ...repo }));
const writes = vi.hoisted(() => ({ createAppointment: vi.fn() }));
vi.mock('@/repositories/wp/appointments.write', () => writes);
vi.mock('@/services/packages/appointments', () => ({ bookStaffPackageAppointment: async () => 'booked', cancelPackageAppointment: vi.fn() }));
vi.mock('@/lib/logging', () => ({ logging: { audit: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

import { generateSlots } from '@/services/professional/availability.service';
import { eachDate } from '@/services/booking/slot-math';
import { checkPackageSlot, checkStaffPackageSlot } from '@/services/packages/slots';
import { scheduleByStaff, staffSlots } from '@/services/packages/staff-sessions.service';

const NOW = new Date('2026-12-18T03:00:00Z');
const MONDAY = '2026-12-21';
const PUR = 'clpembelian000000000000001';
const ITEM = 'clpitem0000000000000000001';
const SCOPE = { clinicId: 4n, doctorId: null, empty: false };
const ACTOR = { id: 'u1', role: 'RECEPTIONIST', practiceId: null } as Actor;

/** Layanannya kini berdurasi `current` menit; itemnya dibeli dengan `bought` menit. Praktik 09:00–12:00, kisi 60. */
function durations(current: number, bought: number) {
  services.listServicesForDoctor.mockResolvedValue([{ serviceId: 3002n, clinicId: 4n, durationMinutes: current, isActive: true }]);
  repo.findPurchase.mockResolvedValue({
    id: PUR, status: 'active', doctorId: 34n, clinicId: 4n, patientId: 522n, expiresAt: null,
    items: [{ id: ITEM, mappingId: 502n, durationMinutes: bought, quantity: 4, sessions: [] }],
  });
  return { doctorId: 34, clinicId: 4, serviceId: 3002, durationMinutes: bought };
}
const at = (startTime: string) => ({ date: MONDAY, startTime, lastDate: '2027-02-16', timeZone: 'Asia/Jakarta' });

beforeEach(() => {
  vi.clearAllMocks();
  doctors.findDoctorById.mockResolvedValue({ id: 34n, status: 'ACTIVE', timezone: 'Asia/Jakarta' });
  services.findMappingsByIds.mockResolvedValue([{ id: 502n, serviceId: 3002n, doctorId: 34n, clinicId: 4n, isActive: true, optionOf: null }]);
  sessions.listClinicSessions.mockResolvedValue([{ day: 'mon', startTime: '09:00:00', endTime: '12:00:00', slotDurationMinutes: 60 }]);
  blocked.collectBlockedRanges.mockImplementation(async (o: { from: string; to: string }) => Object.fromEntries(eachDate(o.from, o.to).map((d) => [d, []])));
  approval.requiresApproval.mockResolvedValue(false);
  repo.findPaidOrderForPurchase.mockResolvedValue({ id: 'po1', gateway: 'xendit', wcOrderId: 4001, transactionId: 'tx' });
  repo.recordSession.mockResolvedValue({ ok: true, session: { id: 'ses-baru' } });
  writes.createAppointment.mockResolvedValue({ id: 950, status: 2 });
});

describe('durasi yang dibeli berbeda dari durasi layanan sekarang', () => {
  it('dibeli 90, layanan kini 60: jam yang melewati akhir praktik ditolak (tautan, checkout, staf)', async () => {
    const target = durations(60, 90);
    expect(await checkPackageSlot(target, at('11:00:00'), NOW)).toBe('taken');
    expect(await checkStaffPackageSlot(target, { ...at('11:00:00'), outsideSchedule: false }, NOW)).toBe('taken');
    expect(await checkPackageSlot(target, at('10:30:00'), NOW)).toBe('ok');
  });

  it('dibeli 90, layanan kini 60: jam yang masuk ke janji lain ditolak', async () => {
    const target = durations(60, 90);
    blocked.collectBlockedRanges.mockResolvedValue({ [MONDAY]: [{ start: 10 * 60, end: 11 * 60 }] });
    expect(await checkPackageSlot(target, at('09:00:00'), NOW)).toBe('taken');
  });

  it('dibeli 60, layanan kini 90: jam yang ditawarkan diterima', async () => {
    const target = durations(90, 60);
    expect(await checkPackageSlot(target, at('10:00:00'), NOW)).toBe('ok');
    expect(await checkStaffPackageSlot(target, { ...at('10:00:00'), outsideSchedule: false }, NOW)).toBe('ok');
  });

  it.each([[60, 90, ['09:00:00', '10:30:00']], [90, 60, ['09:00:00', '10:00:00', '11:00:00']]])(
    'layanan %i, dibeli %i: setiap jam dari GET slots diterima POST sessions',
    async (current, bought, offered) => {
      durations(current, bought);
      const { days } = await staffSlots(PUR, SCOPE, ITEM, MONDAY, MONDAY, NOW);
      expect(days[0].slots.map((s) => s.startTime)).toEqual(offered);
      for (const s of days[0].slots) {
        await expect(
          scheduleByStaff(PUR, SCOPE, ACTOR, { purchaseItemId: ITEM, date: s.date, startTime: s.startTime, outsideSchedule: false }, NOW),
        ).resolves.toEqual({ appointmentId: 950 });
        expect(writes.createAppointment).toHaveBeenLastCalledWith(expect.objectContaining({ startTime: s.startTime, endTime: s.endTime }));
      }
    },
  );

  it('generateSlots tanpa durasi pengganti tetap memakai durasi layanan (booking publik)', async () => {
    durations(90, 60);
    expect((await generateSlots(34, MONDAY, 3002, 4)).map((s) => s.startTime)).toEqual(['09:00:00', '10:30:00']);
    expect((await generateSlots(34, MONDAY, 3002, 4, { durationMinutes: 60 })).map((s) => s.startTime)).toEqual(['09:00:00', '10:00:00', '11:00:00']);
  });
});
