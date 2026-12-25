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

const push = vi.hoisted(() => ({ pushNewSession: vi.fn(), pushApprovalRequested: vi.fn() }));
vi.mock('@/services/push/events', () => push);

import { bookStaffPackageAppointment, cancelPackageAppointment, confirmPackageAppointment } from '@/services/packages/appointments';
import { APPOINTMENT_STATUS } from '@/repositories/wp/appointments.repo';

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
  writes.setAppointmentStatus.mockReset().mockResolvedValue({ id: 901, status: 1, cancelled: false, payment_confirmed: true, claimed: true });
  approval.shouldHoldForApproval.mockResolvedValue(false);
  sessions.findSessionById.mockResolvedValue(row({ status: SESSION_STATUS.BOOKED }));
  approval.holdForApproval.mockResolvedValue(true);
  // Tidak pernah selesai: tes di berkas ini macet bila ada yang menunggunya. Notifikasi tidak boleh menahan jawaban.
  for (const f of Object.values(push)) f.mockReturnValue(new Promise(() => {}));
});

describe('kabar notifikasi untuk psikolog', () => {
  const BOOKED = row({ status: SESSION_STATUS.BOOKED });
  const silent = () => push.pushNewSession.mock.calls.length + push.pushApprovalRequested.mock.calls.length === 0;

  it('klien menjadwalkan dari tautan paketnya: booking baru, dengan baris hasil baca ulang', async () => {
    await confirmPackageAppointment(row(), ORDER, NOW);
    expect(push.pushNewSession.mock.calls).toEqual([[BOOKED, 'client']]);
  });

  it('psikolog ber-approval: permintaan persetujuan, oleh panggilan yang memasukkannya ke antrean', async () => {
    approval.shouldHoldForApproval.mockResolvedValue(true);
    await confirmPackageAppointment(row(), ORDER, NOW);
    expect(push.pushApprovalRequested.mock.calls).toEqual([[row()]]);

    push.pushApprovalRequested.mockClear();
    approval.holdForApproval.mockResolvedValue(false); // rekonsiliasi lebih dulu
    expect(await confirmPackageAppointment(row(), ORDER, NOW)).toBe('held');
    expect(silent()).toBe(true);
  });

  it('sudah di-BOOKED panggilan lain (plugin: claimed false): tetap "booked", tetapi diam', async () => {
    writes.setAppointmentStatus.mockResolvedValue({ id: 901, status: 1, claimed: false });
    expect(await confirmPackageAppointment(row(), ORDER, NOW)).toBe('booked');
    expect(await bookStaffPackageAppointment(901, ORDER, { role: 'RECEPTIONIST', userId: 'u_res' })).toBe('booked');
    expect(silent()).toBe(true);
  });

  it('sesi awal paket (checkout): diam, karena kabarnya digabung dengan paketnya', async () => {
    await confirmPackageAppointment(row(), ORDER, NOW, 'checkout');
    approval.shouldHoldForApproval.mockResolvedValue(true);
    await confirmPackageAppointment(row(), ORDER, NOW, 'checkout');
    expect(silent()).toBe(true);
  });

  it('Janji Manual dari kuota: dibuat klinik, atas nama stafnya; disusul rekonsiliasi pun begitu', async () => {
    await bookStaffPackageAppointment(901, ORDER, { role: 'RECEPTIONIST', userId: 'u_res' });
    expect(push.pushNewSession.mock.calls).toEqual([[BOOKED, 'staff', { role: 'RECEPTIONIST', userId: 'u_res' }]]);

    push.pushNewSession.mockClear();
    await confirmPackageAppointment(row(), ORDER, NOW, 'staff');
    expect(push.pushNewSession.mock.calls).toEqual([[BOOKED, 'staff', null]]);
  });

  it('keburu dibatalkan, atau plugin gagal: diam', async () => {
    writes.setAppointmentStatus.mockRejectedValueOnce({ code: 'praktiqu_status_conflict' });
    await confirmPackageAppointment(row(), ORDER, NOW);
    writes.setAppointmentStatus.mockRejectedValueOnce(new Error('plugin mati'));
    await expect(bookStaffPackageAppointment(901, ORDER)).rejects.toThrow('plugin mati');
    expect(silent()).toBe(true);
  });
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
  it('sesi staf pada psikolog ber-approval (disusul rekonsiliasi): BOOKED, tidak ditahan', async () => {
    approval.shouldHoldForApproval.mockResolvedValue(true);
    expect(await confirmPackageAppointment(row(), ORDER, NOW, 'staff')).toBe('booked');
    expect(approval.holdForApproval).not.toHaveBeenCalled();
    expect(writes.setAppointmentStatus).toHaveBeenCalledWith(901, 1, expect.anything(), { expectStatus: 2 });
  });
  it('sudah punya catatan APPROVED yang belum sampai: diselesaikan', async () => {
    store.findApproval.mockResolvedValue({ state: 'APPROVED', appointmentId: 901 });
    expect(await confirmPackageAppointment(row(), ORDER, NOW)).toBe('skipped');
    expect(approval.completeApproval).toHaveBeenCalled();
  });
  it('jam mulai sudah lewat: tidak pernah BOOKED, tidak ditahan, APPROVED pun tidak diselesaikan', async () => {
    const past = row({ slotDate: '2026-12-09', startTime: '10:00:00' }); // tepat NOW (10:00 WIB)
    approval.shouldHoldForApproval.mockResolvedValue(false); // psikolog ber-approval, sesi sudah mulai
    for (const origin of ['link', 'checkout', 'staff'] as const) {
      expect(await confirmPackageAppointment(past, ORDER, NOW, origin)).toBe('skipped');
    }
    store.findApproval.mockResolvedValue({ state: 'APPROVED', appointmentId: 901 });
    expect(await confirmPackageAppointment(past, ORDER, NOW)).toBe('skipped');
    expect(writes.setAppointmentStatus).not.toHaveBeenCalled();
    expect(approval.holdForApproval).not.toHaveBeenCalled();
    expect(approval.completeApproval).not.toHaveBeenCalled();
  });
  it('bukan PENDING: tidak disentuh', async () => {
    expect(await confirmPackageAppointment(row({ status: SESSION_STATUS.BOOKED }), ORDER, NOW)).toBe('skipped');
    expect(writes.setAppointmentStatus).not.toHaveBeenCalled();
  });
});

describe('bookStaffPackageAppointment (Janji Manual dari kuota, spec 2026-12-18 keputusan 4)', () => {
  it('BOOKED dengan data pembayaran order paket, pengingat disinkronkan, tanpa menanyakan persetujuan', async () => {
    sessions.findSessionById.mockResolvedValue(row({ status: SESSION_STATUS.BOOKED }));
    expect(await bookStaffPackageAppointment(901, ORDER)).toBe('booked');
    expect(writes.setAppointmentStatus).toHaveBeenCalledWith(
      901,
      APPOINTMENT_STATUS.BOOKED,
      { gateway: 'xendit', wcOrderId: 4001, transactionId: 'tx1' },
      { expectStatus: APPOINTMENT_STATUS.PENDING },
    );
    expect(reminders.syncSessionReminders).toHaveBeenCalledWith(expect.objectContaining({ id: 901 }));
    expect(approval.shouldHoldForApproval).not.toHaveBeenCalled();
    expect(approval.holdForApproval).not.toHaveBeenCalled();
  });

  it('janji sudah bukan PENDING (dibatalkan di tengah jalan): skipped, tanpa pengingat; galat lain dilempar', async () => {
    writes.setAppointmentStatus.mockRejectedValueOnce({ code: 'praktiqu_status_conflict' });
    expect(await bookStaffPackageAppointment(901, ORDER)).toBe('skipped');
    expect(reminders.syncSessionReminders).not.toHaveBeenCalled();
    writes.setAppointmentStatus.mockRejectedValueOnce(new Error('plugin mati'));
    await expect(bookStaffPackageAppointment(901, ORDER)).rejects.toThrow('plugin mati');
  });
});
