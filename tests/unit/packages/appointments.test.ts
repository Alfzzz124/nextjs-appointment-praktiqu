// tests/unit/packages/appointments.test.ts
/**
 * Penulisan status janji paket (satu berkas, terdaftar di status-writers-invariant).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SESSION_STATUS, type SessionRow } from '@/repositories/wp/sessions.repo';

const writes = vi.hoisted(() => ({
  cancelAppointment: vi.fn(),
  setAppointmentStatus: vi.fn(),
  isStatusConflict: (err: unknown) => (err as { code?: string })?.code === 'praktiqu_status_conflict',
}));
vi.mock('@/repositories/wp/appointments.write', () => writes);
const approval = vi.hoisted(() => ({
  closeOnCancel: vi.fn(), shouldHoldForApproval: vi.fn(), holdForApproval: vi.fn(), completeApproval: vi.fn(),
}));
vi.mock('@/services/approval/service', () => approval);
const store = vi.hoisted(() => ({ findApproval: vi.fn() }));
vi.mock('@/services/approval/store', async (orig) => ({ ...(await orig<typeof import('@/services/approval/store')>()), ...store }));
const sessions = vi.hoisted(() => ({ findSessionById: vi.fn() }));
vi.mock('@/repositories/wp/sessions.repo', async (orig) => ({
  ...(await orig<typeof import('@/repositories/wp/sessions.repo')>()),
  findSessionById: (...a: unknown[]) => sessions.findSessionById(...a),
}));
const reminders = vi.hoisted(() => ({ syncSessionReminders: vi.fn() }));
vi.mock('@/services/session/reminder-schedule', async (orig) => ({
  ...(await orig<typeof import('@/services/session/reminder-schedule')>()),
  syncSessionReminders: (...a: unknown[]) => reminders.syncSessionReminders(...a),
}));

import { cancelPackageAppointment, confirmPackageAppointment } from '@/services/packages/appointments';

const NOW = new Date('2026-12-09T03:00:00Z');
const ORDER = { id: 'po_pkg', gateway: 'xendit', wcOrderId: 4001, transactionId: 'tx1' };
const row = (over: Partial<SessionRow> = {}): SessionRow => ({
  id: 901, clinicId: 4, professionalId: 34, clientId: 522, professionalName: 'Dianda', clientName: 'Ada',
  clientEmail: 'ada@contoh.test', professionalEmail: 'd@k.test', slotDate: '2026-12-11', startTime: '10:00:00',
  endTime: '11:00:00', timezone: 'Asia/Jakarta', status: SESSION_STATUS.PENDING, serviceIds: [3002], description: null,
  createdAt: NOW, ...over,
});

beforeEach(() => {
  vi.clearAllMocks();
  store.findApproval.mockResolvedValue(null);
  approval.shouldHoldForApproval.mockResolvedValue(false);
  sessions.findSessionById.mockResolvedValue(row({ status: SESSION_STATUS.BOOKED }));
});

describe('cancelPackageAppointment', () => {
  it('batal lewat plugin, lalu permintaan persetujuan ditutup TANPA refund', async () => {
    await cancelPackageAppointment(7, 'u_staf', NOW);
    expect(writes.cancelAppointment).toHaveBeenCalledWith(7);
    expect(approval.closeOnCancel).toHaveBeenCalledWith(7, 'u_staf', NOW, false);
  });
});

describe('confirmPackageAppointment', () => {
  it('tanpa persetujuan: BOOKED dengan data pembayaran paket, lalu pengingat', async () => {
    expect(await confirmPackageAppointment(row(), ORDER, NOW)).toBe('booked');
    expect(writes.setAppointmentStatus).toHaveBeenCalledWith(901, 1, { gateway: 'xendit', wcOrderId: 4001, transactionId: 'tx1' }, { expectStatus: 2 });
    expect(reminders.syncSessionReminders).toHaveBeenCalled();
  });
  it('janji sudah bukan PENDING saat ditulis (dibatalkan admin): skipped, tanpa pengingat', async () => {
    writes.setAppointmentStatus.mockRejectedValueOnce({ code: 'praktiqu_status_conflict' });
    expect(await confirmPackageAppointment(row(), ORDER, NOW)).toBe('skipped');
    expect(reminders.syncSessionReminders).not.toHaveBeenCalled();
  });
  it('galat plugin lain tetap dilempar', async () => {
    writes.setAppointmentStatus.mockRejectedValueOnce(new Error('plugin mati'));
    await expect(confirmPackageAppointment(row(), ORDER, NOW)).rejects.toThrow('plugin mati');
  });
  it('psikolog ber-approval: ditahan, email tanpa janji refund', async () => {
    approval.shouldHoldForApproval.mockResolvedValue(true);
    expect(await confirmPackageAppointment(row(), ORDER, NOW)).toBe('held');
    expect(approval.holdForApproval).toHaveBeenCalledWith({ row: row(), paymentOrderId: 'po_pkg', now: NOW, paket: true });
    expect(writes.setAppointmentStatus).not.toHaveBeenCalled();
  });
  it('sudah punya catatan APPROVED yang belum sampai: diselesaikan', async () => {
    store.findApproval.mockResolvedValue({ state: 'APPROVED', appointmentId: 901 });
    expect(await confirmPackageAppointment(row(), ORDER, NOW)).toBe('skipped');
    expect(approval.completeApproval).toHaveBeenCalled();
  });
  it('bukan PENDING: tidak disentuh', async () => {
    expect(await confirmPackageAppointment(row({ status: SESSION_STATUS.BOOKED }), ORDER, NOW)).toBe('skipped');
    expect(writes.setAppointmentStatus).not.toHaveBeenCalled();
  });
});
