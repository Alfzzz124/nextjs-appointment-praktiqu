/**
 * Janji Manual dari kuota (spec 2026-12-18 keputusan 4, §2): sukses, kuota habis, layanan nonaktif,
 * di luar jadwal, batal admin di tengah jalan, dan slot staf. Urutan: plugin → recordSession → BOOKED.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Actor } from '@/lib/auth';
import type { ServiceScope } from '@/services/service-catalog/scope';

const repo = vi.hoisted(() => ({ findPurchase: vi.fn(), recordSession: vi.fn(), findPaidOrderForPurchase: vi.fn(), returnRefundedSession: vi.fn() }));
vi.mock('@/repositories/package-purchases.repo', async (orig) => ({ ...(await orig<typeof import('@/repositories/package-purchases.repo')>()), ...repo }));
const services = vi.hoisted(() => ({ findMappingsByIds: vi.fn() }));
vi.mock('@/repositories/wp/services.repo', async (orig) => ({ ...(await orig<typeof import('@/repositories/wp/services.repo')>()), ...services }));
const doctors = vi.hoisted(() => ({ findDoctorById: vi.fn() }));
vi.mock('@/repositories/wp/doctors.repo', async (orig) => ({ ...(await orig<typeof import('@/repositories/wp/doctors.repo')>()), ...doctors }));
const slots = vi.hoisted(() => ({ checkStaffPackageSlot: vi.fn(), packageSlotsForRange: vi.fn() }));
vi.mock('@/services/packages/slots', async (orig) => ({ ...(await orig<typeof import('@/services/packages/slots')>()), ...slots }));
const writes = vi.hoisted(() => ({ createAppointment: vi.fn() }));
vi.mock('@/repositories/wp/appointments.write', () => writes);
const appts = vi.hoisted(() => ({ cancelPackageAppointment: vi.fn(), bookStaffPackageAppointment: vi.fn() }));
vi.mock('@/services/packages/appointments', () => appts);
const hooks = vi.hoisted(() => ({ settlePackageSession: vi.fn() }));
vi.mock('@/services/packages/session-hooks', () => hooks);
const sessions = vi.hoisted(() => ({ listSessionsByIds: vi.fn(), findSessionById: vi.fn() }));
vi.mock('@/repositories/wp/sessions.repo', async (orig) => ({
  ...(await orig<typeof import('@/repositories/wp/sessions.repo')>()),
  listSessionsByIds: (...a: unknown[]) => sessions.listSessionsByIds(...a),
  findSessionById: (...a: unknown[]) => sessions.findSessionById(...a),
}));
const log = vi.hoisted(() => ({ audit: vi.fn(), logging: { audit: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock('@/lib/logging', () => log);

import { WpEndpointError } from '@/lib/wp-endpoint';
import { findStaffSessionAt, scheduleByStaff, staffSlots } from '@/services/packages/staff-sessions.service';

const NOW = new Date('2026-12-18T03:00:00Z'); // 10:00 WIB
const PUR = 'clpembelian000000000000001';
const ITEM = 'clpitem0000000000000000001';
const ACTOR = { id: 'u-resepsionis', role: 'RECEPTIONIST', practiceId: null } as Actor;
const SCOPE: ServiceScope = { clinicId: 4n, doctorId: null, empty: false };
const ORDER = { id: 'po1', gateway: 'xendit', wcOrderId: 4001, transactionId: 'tx' };

const ses = (appointmentId: number, status: string, origin = 'link') => ({ id: `s${appointmentId}`, appointmentId: BigInt(appointmentId), status, origin });
const purchase = (over: Record<string, unknown> = {}, sessionsList = [ses(901, 'consumed'), ses(960, 'scheduled', 'staff')]) => ({
  id: PUR, status: 'active', doctorId: 34n, clinicId: 4n, patientId: 522n, expiresAt: new Date('2027-03-01T16:59:59.999Z'),
  items: [{ id: ITEM, mappingId: 502n, serviceId: 3002n, serviceName: 'Konseling Individu', durationMinutes: 60, quantity: 4, sessions: sessionsList }],
  ...over,
});
const input = (over: Record<string, unknown> = {}) => ({ purchaseItemId: ITEM, date: '2026-12-22', startTime: '10:00', outsideSchedule: false, ...over });

beforeEach(() => {
  vi.clearAllMocks();
  repo.findPurchase.mockResolvedValue(purchase());
  repo.recordSession.mockResolvedValue({ ok: true, session: { id: 'ses-baru' } });
  repo.findPaidOrderForPurchase.mockResolvedValue(ORDER);
  services.findMappingsByIds.mockResolvedValue([{ id: 502n, serviceId: 3002n, doctorId: 34n, clinicId: 4n, isActive: true, optionOf: null }]);
  doctors.findDoctorById.mockResolvedValue({ id: 34n, timezone: 'Asia/Jakarta' });
  slots.checkStaffPackageSlot.mockResolvedValue('ok');
  writes.createAppointment.mockResolvedValue({ id: 950, status: 2 });
  appts.cancelPackageAppointment.mockResolvedValue(undefined);
  appts.bookStaffPackageAppointment.mockResolvedValue('booked');
  sessions.findSessionById.mockResolvedValue({ id: 950, status: 'CANCELLED' });
  hooks.settlePackageSession.mockResolvedValue('returned');
  repo.returnRefundedSession.mockResolvedValue(true);
});

describe('scheduleByStaff', () => {
  it('sukses: janji lewat plugin → kuota origin staff → BOOKED dengan order paket; audit', async () => {
    expect(await scheduleByStaff(PUR, SCOPE, ACTOR, input(), NOW)).toEqual({ appointmentId: 950 });
    expect(slots.checkStaffPackageSlot).toHaveBeenCalledWith(
      { doctorId: 34, clinicId: 4, serviceId: 3002, durationMinutes: 60 },
      { date: '2026-12-22', startTime: '10:00:00', lastDate: '2027-02-16', timeZone: 'Asia/Jakarta', outsideSchedule: false },
      NOW,
    );
    expect(writes.createAppointment).toHaveBeenCalledWith({
      clinicId: 4, doctorId: 34, patientId: 522, startDate: '2026-12-22', startTime: '10:00:00', endDate: '2026-12-22', endTime: '11:00:00', serviceIds: [3002],
    });
    expect(repo.recordSession).toHaveBeenCalledWith({ purchaseItemId: ITEM, appointmentId: 950, origin: 'staff', openStatuses: ['active'] });
    expect(appts.bookStaffPackageAppointment).toHaveBeenCalledWith(950, ORDER, { role: 'RECEPTIONIST', userId: 'u-resepsionis' });
    const order = [writes.createAppointment, repo.recordSession, appts.bookStaffPackageAppointment].map((f) => f.mock.invocationCallOrder[0]);
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(log.logging.audit).toHaveBeenCalledWith(
      'package_session.staff_scheduled',
      expect.objectContaining({ userId: 'u-resepsionis', resourceId: PUR, metadata: expect.objectContaining({ appointmentId: 950, outsideSchedule: false }) }),
    );
  });

  it('catatan diteruskan ke description janji, seperti Janji Manual (spec §5b)', async () => {
    await scheduleByStaff(PUR, SCOPE, ACTOR, input({ notes: 'Klien minta sesi daring' }), NOW);
    expect(writes.createAppointment).toHaveBeenCalledWith(expect.objectContaining({ description: 'Klien minta sesi daring' }));
  });

  it('di luar jadwal: flag diteruskan ke pemeriksa slot', async () => {
    await scheduleByStaff(PUR, SCOPE, ACTOR, input({ startTime: '19:30', outsideSchedule: true }), NOW);
    expect(slots.checkStaffPackageSlot.mock.calls[0][1]).toMatchObject({ startTime: '19:30:00', outsideSchedule: true });
  });

  it('kuota habis saat dicatat (staf lain lebih dulu): janji dibatalkan lagi, 409 quota_exhausted', async () => {
    repo.recordSession.mockResolvedValue({ ok: false, reason: 'quota_exhausted' });
    await expect(scheduleByStaff(PUR, SCOPE, ACTOR, input(), NOW)).rejects.toMatchObject({ code: 'quota_exhausted' });
    expect(appts.cancelPackageAppointment).toHaveBeenCalledWith(950, null, NOW);
    expect(appts.bookStaffPackageAppointment).not.toHaveBeenCalled();
  });

  it('admin membatalkan pembelian di antara pemeriksaan dan kunci: janji dibatalkan, 409 purchase_not_active', async () => {
    repo.recordSession.mockResolvedValue({ ok: false, reason: 'purchase_not_open' });
    await expect(scheduleByStaff(PUR, SCOPE, ACTOR, input(), NOW)).rejects.toMatchObject({ code: 'purchase_not_active' });
    expect(appts.cancelPackageAppointment).toHaveBeenCalledWith(950, null, NOW);
  });

  it('recordSession melempar: janji dibatalkan, galat asli diteruskan (5xx)', async () => {
    repo.recordSession.mockRejectedValue(new Error('deadlock'));
    await expect(scheduleByStaff(PUR, SCOPE, ACTOR, input(), NOW)).rejects.toThrow('deadlock');
    expect(appts.cancelPackageAppointment).toHaveBeenCalledWith(950, null, NOW);
  });

  it('melepas janji yatim gagal: dicatat level error, galat kuota tetap 409', async () => {
    repo.recordSession.mockResolvedValue({ ok: false, reason: 'quota_exhausted' });
    appts.cancelPackageAppointment.mockRejectedValue(new Error('plugin 503'));
    await expect(scheduleByStaff(PUR, SCOPE, ACTOR, input(), NOW)).rejects.toMatchObject({ code: 'quota_exhausted' });
    expect(log.logging.error).toHaveBeenCalled();
  });

  it('layanan nonaktif: 422 service_unavailable tanpa membuat janji', async () => {
    services.findMappingsByIds.mockResolvedValue([{ id: 502n, serviceId: 3002n, doctorId: 34n, clinicId: 4n, isActive: false, optionOf: null }]);
    await expect(scheduleByStaff(PUR, SCOPE, ACTOR, input(), NOW)).rejects.toMatchObject({ code: 'service_unavailable' });
    expect(writes.createAppointment).not.toHaveBeenCalled();
  });

  it('kuota sudah penuh (pemeriksaan awal): 409 quota_exhausted tanpa membuat janji', async () => {
    repo.findPurchase.mockResolvedValue(purchase({}, [ses(901, 'consumed'), ses(902, 'scheduled'), ses(903, 'scheduled'), ses(904, 'consumed')]));
    await expect(scheduleByStaff(PUR, SCOPE, ACTOR, input(), NOW)).rejects.toMatchObject({ code: 'quota_exhausted' });
    expect(writes.createAppointment).not.toHaveBeenCalled();
  });

  it('item bukan milik pembelian: 422 validation_failed', async () => {
    await expect(scheduleByStaff(PUR, SCOPE, ACTOR, input({ purchaseItemId: 'clitemlain00000000000001' }), NOW)).rejects.toMatchObject({
      _tag: 'validation',
    });
  });

  it.each([
    ['past', 'slot_in_past'],
    ['crosses_midnight', 'crosses_midnight'],
    ['beyond_validity', 'beyond_validity'],
    ['taken', 'slot_taken'],
  ])('slot %s → %s dengan info sesi', async (verdict, code) => {
    slots.checkStaffPackageSlot.mockResolvedValue(verdict);
    await expect(scheduleByStaff(PUR, SCOPE, ACTOR, input(), NOW)).rejects.toMatchObject({
      code,
      extra: { purchaseItemId: ITEM, date: '2026-12-22', startTime: '10:00' },
    });
    expect(writes.createAppointment).not.toHaveBeenCalled();
  });

  it('plugin menyatakan slot terisi: 409 slot_taken', async () => {
    writes.createAppointment.mockRejectedValue(new WpEndpointError('jadwal bentrok', 409, 'praktiqu_schedule_conflict'));
    await expect(scheduleByStaff(PUR, SCOPE, ACTOR, input(), NOW)).rejects.toMatchObject({ code: 'slot_taken' });
  });

  it('BOOKED gagal SETELAH kuota tercatat: tidak melempar (rekonsiliasi per jam menyusul)', async () => {
    appts.bookStaffPackageAppointment.mockRejectedValue(new Error('plugin 503'));
    expect(await scheduleByStaff(PUR, SCOPE, ACTOR, input(), NOW)).toEqual({ appointmentId: 950 });
    expect(log.logging.error).toHaveBeenCalled();
  });

  it.each(['skipped', 'booked'])('admin membatalkan pembelian selagi janji di-BOOKED (%s): 409 purchase_not_active, bukan "terjadwal"', async (outcome) => {
    appts.bookStaffPackageAppointment.mockResolvedValue(outcome);
    repo.findPurchase.mockResolvedValueOnce(purchase()).mockResolvedValue(purchase({ status: 'cancelled' }));
    await expect(scheduleByStaff(PUR, SCOPE, ACTOR, input(), NOW)).rejects.toMatchObject({ code: 'purchase_not_active' });
  });

  it('BOOKED gagal dan pembeliannya dibatalkan admin: 409 purchase_not_active', async () => {
    appts.bookStaffPackageAppointment.mockRejectedValue(new Error('plugin 503'));
    repo.findPurchase.mockResolvedValueOnce(purchase()).mockResolvedValue(purchase({ status: 'cancelled' }));
    await expect(scheduleByStaff(PUR, SCOPE, ACTOR, input(), NOW)).rejects.toMatchObject({ code: 'purchase_not_active' });
  });

  it('janjinya dibatalkan orang lain, pembelian masih active: 409 upstream_write_rejected, bukan "terjadwal"', async () => {
    appts.bookStaffPackageAppointment.mockResolvedValue('skipped');
    await expect(scheduleByStaff(PUR, SCOPE, ACTOR, input(), NOW)).rejects.toMatchObject({ _tag: 'conflict', code: 'upstream_write_rejected' });
    // Kuotanya langsung kembali: kiriman ulang untuk sesi terakhir tidak boleh mendapat quota_exhausted.
    expect(hooks.settlePackageSession).toHaveBeenCalledWith(950, 'cancelled_unbooked', NOW);
    expect(repo.returnRefundedSession).not.toHaveBeenCalled();
  });

  it('jalur batal lain sudah lebih dulu menghitungnya consumed: dikembalikan', async () => {
    appts.bookStaffPackageAppointment.mockResolvedValue('skipped');
    hooks.settlePackageSession.mockResolvedValue(null);
    await expect(scheduleByStaff(PUR, SCOPE, ACTOR, input(), NOW)).rejects.toMatchObject({ code: 'upstream_write_rejected' });
    expect(repo.returnRefundedSession).toHaveBeenCalledWith('ses-baru', NOW);
  });

  it('mengembalikan kuota gagal: tetap 409 dan dicatat (rekonsiliasi menyusul)', async () => {
    appts.bookStaffPackageAppointment.mockResolvedValue('skipped');
    hooks.settlePackageSession.mockRejectedValue(new Error('db down'));
    await expect(scheduleByStaff(PUR, SCOPE, ACTOR, input(), NOW)).rejects.toMatchObject({ code: 'upstream_write_rejected' });
    expect(log.logging.error).toHaveBeenCalled();
  });

  it.each(['CHECK_IN', 'CHECK_OUT'])('janjinya sudah %s (bukan batal): sukses, kuota tidak dikembalikan', async (status) => {
    appts.bookStaffPackageAppointment.mockResolvedValue('skipped');
    sessions.findSessionById.mockResolvedValue({ id: 950, status });
    expect(await scheduleByStaff(PUR, SCOPE, ACTOR, input(), NOW)).toEqual({ appointmentId: 950 });
    expect(hooks.settlePackageSession).not.toHaveBeenCalled();
    expect(repo.returnRefundedSession).not.toHaveBeenCalled();
  });

  it.each([['hilang', async () => null], ['gagal dibaca', async () => { throw new Error('db down'); }]])(
    'status janjinya tidak diketahui (%s): 409 tanpa menyebut dibatalkan, kuota tidak dikembalikan',
    async (_nama, read) => {
      appts.bookStaffPackageAppointment.mockResolvedValue('skipped');
      sessions.findSessionById.mockImplementation(read);
      const err = await scheduleByStaff(PUR, SCOPE, ACTOR, input(), NOW).catch((e) => e);
      expect(err).toMatchObject({ _tag: 'conflict', code: 'upstream_write_rejected' });
      expect(err.message).not.toMatch(/batal/i);
      expect(hooks.settlePackageSession).not.toHaveBeenCalled();
    },
  );

  it('membaca ulang pembelian gagal: sesi yang sudah BOOKED tetap sukses; yang konflik tetap ditolak', async () => {
    repo.findPurchase.mockResolvedValueOnce(purchase()).mockRejectedValueOnce(new Error('db down'));
    expect(await scheduleByStaff(PUR, SCOPE, ACTOR, input(), NOW)).toEqual({ appointmentId: 950 });
    appts.bookStaffPackageAppointment.mockResolvedValue('skipped');
    repo.findPurchase.mockResolvedValueOnce(purchase()).mockRejectedValueOnce(new Error('db down'));
    await expect(scheduleByStaff(PUR, SCOPE, ACTOR, input(), NOW)).rejects.toMatchObject({ code: 'upstream_write_rejected' });
  });

  it.each(['pending_payment', 'expired', 'completed', 'cancelled'])('pembelian %s: 409 purchase_not_active', async (status) => {
    repo.findPurchase.mockResolvedValue(purchase({ status }));
    await expect(scheduleByStaff(PUR, SCOPE, ACTOR, input(), NOW)).rejects.toMatchObject({ code: 'purchase_not_active' });
  });

  it('klinik lain: 404 purchase_not_found', async () => {
    await expect(scheduleByStaff(PUR, { clinicId: 5n, doctorId: null, empty: false }, ACTOR, input(), NOW)).rejects.toMatchObject({ code: 'purchase_not_found' });
  });
});

describe('staffSlots', () => {
  it('slot paket dipotong di lastDate', async () => {
    slots.packageSlotsForRange.mockResolvedValue([{ date: '2026-12-22', slots: [] }]);
    expect(await staffSlots(PUR, SCOPE, ITEM, '2026-12-20', '2026-12-31', NOW)).toEqual({
      purchaseItemId: ITEM, lastDate: '2027-02-16', days: [{ date: '2026-12-22', slots: [] }],
    });
    expect(slots.packageSlotsForRange).toHaveBeenCalledWith(
      { doctorId: 34, clinicId: 4, serviceId: 3002, durationMinutes: 60 },
      { from: '2026-12-20', to: '2026-12-31', lastDate: '2027-02-16' },
      NOW,
    );
  });

  it('pembelian tidak active atau layanan tidak tersedia: kosong; item asing: 404 item_not_found', async () => {
    repo.findPurchase.mockResolvedValueOnce(purchase({ status: 'expired' }));
    expect(await staffSlots(PUR, SCOPE, ITEM, '2026-12-20', '2026-12-31', NOW)).toEqual({ purchaseItemId: ITEM, lastDate: null, days: [] });
    await expect(staffSlots(PUR, SCOPE, 'clitemlain00000000000001', '2026-12-20', '2026-12-31', NOW)).rejects.toMatchObject({ code: 'item_not_found' });
  });
});

describe('findStaffSessionAt (pengambilalihan Idempotency-Key basi)', () => {
  it('janji staf yang hidup di tanggal dan jam itu, atau null', async () => {
    sessions.listSessionsByIds.mockResolvedValue([{ id: 960, slotDate: '2026-12-22', startTime: '10:00:00', status: 'BOOKED' }]);
    expect(await findStaffSessionAt(PUR, ITEM, '2026-12-22', '10:00')).toBe(960);
    expect(await findStaffSessionAt(PUR, ITEM, '2026-12-22', '11:00')).toBeNull();
    expect(sessions.listSessionsByIds).toHaveBeenCalledWith([960]);
  });
});
