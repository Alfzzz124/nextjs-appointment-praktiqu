/**
 * Slot Janji Manual dari kuota (spec 2026-12-18 §2): masa depan saja (tanpa jeda 60 menit publik),
 * dalam jadwal seperti sesi paket, atau di luar jadwal dengan pemeriksaan bentrok janji saja.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const gen = vi.hoisted(() => ({ generateSlots: vi.fn() }));
vi.mock('@/services/professional/availability.service', () => gen);
const google = vi.hoisted(() => ({ googleBusyForRange: vi.fn() }));
vi.mock('@/services/integrations/google-busy.service', () => google);
const appts = vi.hoisted(() => ({ findConflictingAppointments: vi.fn() }));
vi.mock('@/repositories/wp/appointments.repo', async (orig) => ({ ...(await orig<typeof import('@/repositories/wp/appointments.repo')>()), ...appts }));
vi.mock('@/services/public/public-catalog.service', () => ({ slotsForRange: vi.fn() }));

import { checkStaffPackageSlot } from '@/services/packages/slots';

const NOW = new Date('2026-12-18T03:00:00Z'); // 10:00 WIB
const target = { doctorId: 34, clinicId: 4, serviceId: 3002, durationMinutes: 60 };
const slot = (over: Record<string, unknown> = {}) => ({
  date: '2026-12-18', startTime: '10:30:00', lastDate: '2027-02-16', timeZone: 'Asia/Jakarta', outsideSchedule: false, ...over,
});

beforeEach(() => {
  vi.clearAllMocks();
  gen.generateSlots.mockResolvedValue([{ startTime: '10:30:00' }]);
  google.googleBusyForRange.mockResolvedValue({});
  appts.findConflictingAppointments.mockResolvedValue([]);
});

describe('checkStaffPackageSlot', () => {
  it('30 menit lagi, dalam jadwal: ok (staf tidak terkena jeda 60 menit booking publik); Google dibaca langsung', async () => {
    expect(await checkStaffPackageSlot(target, slot(), NOW)).toBe('ok');
    expect(gen.generateSlots).toHaveBeenCalledWith(34, '2026-12-18', 3002, 4, { durationMinutes: 60 });
    expect(google.googleBusyForRange).toHaveBeenCalledWith(expect.objectContaining({ professionalId: 34, cache: false }));
  });

  it('jam mulai tepat sekarang atau sudah lewat: past', async () => {
    expect(await checkStaffPackageSlot(target, slot({ startTime: '10:00:00' }), NOW)).toBe('past');
    expect(await checkStaffPackageSlot(target, slot({ date: '2026-12-17', startTime: '15:00:00' }), NOW)).toBe('past');
    expect(gen.generateSlots).not.toHaveBeenCalled();
  });

  it('melewati tengah malam: crosses_midnight', async () => {
    expect(await checkStaffPackageSlot(target, slot({ date: '2026-12-19', startTime: '23:30:00' }), NOW)).toBe('crosses_midnight');
  });

  it('setelah lastDate: beyond_validity', async () => {
    expect(await checkStaffPackageSlot(target, slot({ date: '2027-02-17' }), NOW)).toBe('beyond_validity');
  });

  it('dalam jadwal: tidak ada di slot, atau Google sibuk → taken', async () => {
    gen.generateSlots.mockResolvedValueOnce([{ startTime: '11:00:00' }]);
    expect(await checkStaffPackageSlot(target, slot(), NOW)).toBe('taken');
    google.googleBusyForRange.mockResolvedValueOnce({ '2026-12-18': [{ start: 600, end: 660 }] });
    expect(await checkStaffPackageSlot(target, slot(), NOW)).toBe('taken');
  });

  it('di luar jadwal: hanya bentrok janji psikolog yang diperiksa', async () => {
    expect(await checkStaffPackageSlot(target, slot({ startTime: '20:00:00', outsideSchedule: true }), NOW)).toBe('ok');
    expect(gen.generateSlots).not.toHaveBeenCalled();
    expect(google.googleBusyForRange).not.toHaveBeenCalled();
    expect(appts.findConflictingAppointments).toHaveBeenCalledWith({ doctorId: 34n, date: '2026-12-18', startTime: '20:00:00', endTime: '21:00:00' });
    appts.findConflictingAppointments.mockResolvedValueOnce([{ id: 1n }]);
    expect(await checkStaffPackageSlot(target, slot({ startTime: '20:00:00', outsideSchedule: true }), NOW)).toBe('taken');
  });
});
