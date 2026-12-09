/**
 * Penulisan status janji paket (satu berkas, terdaftar di status-writers-invariant).
 * confirmPackageAppointment ditambahkan di Task 7.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const writes = vi.hoisted(() => ({ cancelAppointment: vi.fn(), setAppointmentStatus: vi.fn() }));
vi.mock('@/repositories/wp/appointments.write', () => writes);
const approval = vi.hoisted(() => ({
  closeOnCancel: vi.fn(), shouldHoldForApproval: vi.fn(), holdForApproval: vi.fn(), completeApproval: vi.fn(),
}));
vi.mock('@/services/approval/service', () => approval);

import { cancelPackageAppointment } from '@/services/packages/appointments';

beforeEach(() => vi.clearAllMocks());

describe('cancelPackageAppointment', () => {
  it('batal lewat plugin, lalu permintaan persetujuan ditutup TANPA refund', async () => {
    const now = new Date('2026-12-09T03:00:00Z');
    await cancelPackageAppointment(7, 'u_staf', now);
    expect(writes.cancelAppointment).toHaveBeenCalledWith(7);
    expect(approval.closeOnCancel).toHaveBeenCalledWith(7, 'u_staf', now, false);
  });
});
