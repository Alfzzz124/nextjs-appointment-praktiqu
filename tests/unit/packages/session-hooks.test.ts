// tests/unit/packages/session-hooks.test.ts
/**
 * settlePackageSession: status kuota mengikuti nasib janjinya (spec 2026-12-08 §4).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const repo = vi.hoisted(() => ({
  findSessionByAppointment: vi.fn(),
  isPackageAppointment: vi.fn(),
  resolveSession: vi.fn(),
}));
vi.mock('@/repositories/package-purchases.repo', async (orig) => ({
  ...(await orig<typeof import('@/repositories/package-purchases.repo')>()),
  ...repo,
}));
const sessions = vi.hoisted(() => ({ findSessionById: vi.fn() }));
vi.mock('@/repositories/wp/sessions.repo', async (orig) => ({
  ...(await orig<typeof import('@/repositories/wp/sessions.repo')>()),
  findSessionById: (...a: unknown[]) => sessions.findSessionById(...a),
}));
const approvals = vi.hoisted(() => ({ findApproval: vi.fn() }));
vi.mock('@/services/approval/store', async (orig) => ({
  ...(await orig<typeof import('@/services/approval/store')>()),
  findApproval: (...a: unknown[]) => approvals.findApproval(...a),
}));
const log = vi.hoisted(() => ({ logging: { audit: vi.fn(), error: vi.fn(), warn: vi.fn() } }));
vi.mock('@/lib/logging', () => log);

import { isPackageAppointmentSafe, settlePackageSession, settlePackageSessionSafe } from '@/services/packages/session-hooks';

const link = (status = 'scheduled') => ({ id: 'ses1', status, purchaseItem: { purchaseId: 'pur1', purchase: { id: 'pur1' } } });
const row = { id: 7, slotDate: '2026-12-10', startTime: '10:00:00', timezone: 'Asia/Jakarta' };

beforeEach(() => {
  vi.clearAllMocks();
  repo.resolveSession.mockResolvedValue(true);
  sessions.findSessionById.mockResolvedValue(row);
  approvals.findApproval.mockResolvedValue(null);
});

describe('settlePackageSession', () => {
  it('janji yang bukan sesi paket: tidak ada yang ditulis', async () => {
    repo.findSessionByAppointment.mockResolvedValue(null);
    expect(await settlePackageSession(7, 'cancelled')).toBeNull();
    expect(repo.resolveSession).not.toHaveBeenCalled();
  });
  it('check-out → consumed', async () => {
    repo.findSessionByAppointment.mockResolvedValue(link());
    const at = new Date('2026-12-10T05:00:00Z');
    expect(await settlePackageSession(7, 'checked_out', at)).toBe('consumed');
    expect(repo.resolveSession).toHaveBeenCalledWith('ses1', 'consumed', at);
  });
  it('ditolak psikolog → returned', async () => {
    repo.findSessionByAppointment.mockResolvedValue(link());
    expect(await settlePackageSession(7, 'rejected', new Date('2026-12-10T02:00:00Z'))).toBe('returned');
  });
  it('dibatalkan lebih dari 24 jam sebelum mulai → returned', async () => {
    repo.findSessionByAppointment.mockResolvedValue(link());
    expect(await settlePackageSession(7, 'cancelled', new Date('2026-12-09T09:00:00+07:00'))).toBe('returned');
  });
  it('dibatalkan dalam 24 jam → consumed', async () => {
    repo.findSessionByAppointment.mockResolvedValue(link());
    expect(await settlePackageSession(7, 'cancelled', new Date('2026-12-09T11:00:00+07:00'))).toBe('consumed');
  });
  it('ditahan menunggu persetujuan (AWAITING) lalu dibatalkan T-2h → returned', async () => {
    repo.findSessionByAppointment.mockResolvedValue(link());
    approvals.findApproval.mockResolvedValue({ state: 'AWAITING' });
    expect(await settlePackageSession(7, 'cancelled', new Date('2026-12-10T08:00:00+07:00'))).toBe('returned');
  });
  it('tidak ditahan (BOOKED, tanpa persetujuan) dibatalkan T-2h → tetap consumed', async () => {
    repo.findSessionByAppointment.mockResolvedValue(link());
    expect(await settlePackageSession(7, 'cancelled', new Date('2026-12-10T08:00:00+07:00'))).toBe('consumed');
  });
  it('persetujuan APPROVED dibatalkan T-2h → consumed (sudah terkonfirmasi)', async () => {
    repo.findSessionByAppointment.mockResolvedValue(link());
    approvals.findApproval.mockResolvedValue({ state: 'APPROVED' });
    expect(await settlePackageSession(7, 'cancelled', new Date('2026-12-10T08:00:00+07:00'))).toBe('consumed');
  });
  it('pembelian masih pending_payment, dibatalkan T-2h (jalur staf/publik/rekonsiliasi) → returned', async () => {
    repo.findSessionByAppointment.mockResolvedValue({ ...link(), purchaseItem: { purchaseId: 'pur1', purchase: { id: 'pur1', status: 'pending_payment' } } });
    expect(await settlePackageSession(7, 'cancelled', new Date('2026-12-10T08:00:00+07:00'))).toBe('returned');
  });
  it('dibatalkan sebelum pembelian aktif, dalam 24 jam → returned', async () => {
    repo.findSessionByAppointment.mockResolvedValue(link());
    expect(await settlePackageSession(7, 'cancelled_unactivated', new Date('2026-12-10T08:00:00+07:00'))).toBe('returned');
  });
  it('dibatalkan sebelum sempat di-BOOKED (Janji Manual), dalam 24 jam → returned', async () => {
    repo.findSessionByAppointment.mockResolvedValue(link());
    expect(await settlePackageSession(7, 'cancelled_unbooked', new Date('2026-12-10T08:00:00+07:00'))).toBe('returned');
  });
  describe('pembelian lunas yang dibatalkan staf: refund saat itu yang menentukan, bukan batas 24 jam', () => {
    const staffCancelled = (cancelledAt: string, over: Record<string, unknown> = {}) => ({
      ...link(),
      purchaseItem: {
        purchaseId: 'pur1',
        purchase: { id: 'pur1', status: 'cancelled', cancelReason: 'staff', purchasedAt: new Date('2026-12-01T00:00:00Z'), cancelledAt: new Date(cancelledAt), ...over },
      },
    });
    const T2H = new Date('2026-12-10T08:00:00+07:00');

    it('batal lewat plugin gagal, lalu admin membatalkannya dari dasbor T-2h → returned (sudah direfund)', async () => {
      sessions.findSessionById.mockResolvedValue({ ...row, status: 'CANCELLED' });
      repo.findSessionByAppointment.mockResolvedValue(staffCancelled('2026-12-10T07:00:00+07:00'));
      expect(await settlePackageSession(7, 'cancelled', T2H)).toBe('returned');
    });
    it('tetap returned walau baru diselesaikan setelah jam mulainya', async () => {
      sessions.findSessionById.mockResolvedValue({ ...row, status: 'CANCELLED' });
      repo.findSessionByAppointment.mockResolvedValue(staffCancelled('2026-12-10T07:00:00+07:00'));
      expect(await settlePackageSession(7, 'cancelled', new Date('2026-12-10T15:00:00+07:00'))).toBe('returned');
    });
    it('sudah mulai saat dibatalkan staf (tidak direfund) → consumed', async () => {
      sessions.findSessionById.mockResolvedValue({ ...row, status: 'CANCELLED' });
      repo.findSessionByAppointment.mockResolvedValue(staffCancelled('2026-12-10T10:30:00+07:00'));
      expect(await settlePackageSession(7, 'cancelled', new Date('2026-12-10T12:00:00+07:00'))).toBe('consumed');
    });
    it('sudah mulai tapi masih menunggu persetujuan saat dibatalkan staf → returned', async () => {
      sessions.findSessionById.mockResolvedValue({ ...row, status: 'CANCELLED' });
      approvals.findApproval.mockResolvedValue({ state: 'CANCELLED', decidedAt: new Date('2026-12-10T10:30:00+07:00') });
      repo.findSessionByAppointment.mockResolvedValue(staffCancelled('2026-12-10T10:30:00+07:00'));
      expect(await settlePackageSession(7, 'cancelled', new Date('2026-12-10T12:00:00+07:00'))).toBe('returned');
    });
    it('check-out tetap consumed', async () => {
      repo.findSessionByAppointment.mockResolvedValue(staffCancelled('2026-12-10T07:00:00+07:00'));
      expect(await settlePackageSession(7, 'checked_out', T2H)).toBe('consumed');
    });
  });
  it('sesi yang sudah diselesaikan tidak disentuh', async () => {
    repo.findSessionByAppointment.mockResolvedValue(link('consumed'));
    expect(await settlePackageSession(7, 'rejected')).toBeNull();
    expect(repo.resolveSession).not.toHaveBeenCalled();
  });
});

describe('varian aman', () => {
  it('settlePackageSessionSafe menelan galat dan mencatatnya', async () => {
    repo.findSessionByAppointment.mockRejectedValue(new Error('db down'));
    expect(await settlePackageSessionSafe(7, 'cancelled')).toBeNull();
    expect(log.logging.error).toHaveBeenCalled();
  });
  it('isPackageAppointmentSafe: galat dibaca "bukan paket"', async () => {
    repo.isPackageAppointment.mockRejectedValue(new Error('db down'));
    expect(await isPackageAppointmentSafe(7)).toBe(false);
    repo.isPackageAppointment.mockResolvedValue(true);
    expect(await isPackageAppointmentSafe(7)).toBe(true);
  });
});
