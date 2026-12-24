/**
 * Pembelian paket yang tidak dibayar dilepas setelah TTL (spec 2026-12-08 §3).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';

const repo = vi.hoisted(() => ({ findPurchase: vi.fn(), cancelPurchaseIfNoPayment: vi.fn(), resolveSession: vi.fn() }));
vi.mock('@/repositories/package-purchases.repo', async (orig) => ({ ...(await orig<typeof import('@/repositories/package-purchases.repo')>()), ...repo }));
const sessions = vi.hoisted(() => ({ listSessionsByIds: vi.fn() }));
vi.mock('@/repositories/wp/sessions.repo', async (orig) => ({
  ...(await orig<typeof import('@/repositories/wp/sessions.repo')>()),
  listSessionsByIds: (...a: unknown[]) => sessions.listSessionsByIds(...a),
}));
const store = vi.hoisted(() => ({ findApprovals: vi.fn() }));
vi.mock('@/services/approval/store', async (orig) => ({ ...(await orig<typeof import('@/services/approval/store')>()), ...store }));
const appts = vi.hoisted(() => ({ cancelPackageAppointment: vi.fn() }));
vi.mock('@/services/packages/appointments', () => appts);
const jobsClient = vi.hoisted(() => ({ jobs: { enqueue: vi.fn(), cancel: vi.fn() } }));
vi.mock('@/lib/jobs/client', () => jobsClient);
const log = vi.hoisted(() => ({ logging: { audit: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock('@/lib/logging', () => log);

import {
  PACKAGE_UNPAID_CANCEL_HOOK,
  cancelPurchaseIfUnpaid,
  handlePackageUnpaidCancel,
  schedulePackageUnpaidCancel,
} from '@/services/packages/unpaid';

const PUR = 'clpaket0000000000000000001';
const NOW = new Date('2026-12-09T03:00:00Z');
const purchase = (status = 'pending_payment') => ({
  id: PUR, status,
  items: [{ id: 'it1', sessions: [
    { id: 's1', appointmentId: 901n, status: 'scheduled' },
    { id: 's2', appointmentId: 902n, status: 'returned' },
  ] }],
});

beforeEach(() => {
  vi.clearAllMocks();
  delete process.env.PUBLIC_BOOKING_UNPAID_TTL_MINUTES;
  repo.findPurchase.mockResolvedValue(purchase());
  repo.cancelPurchaseIfNoPayment.mockResolvedValue(true);
  repo.resolveSession.mockResolvedValue(true);
  sessions.listSessionsByIds.mockResolvedValue([{ id: 901, status: 'PENDING' }]);
  store.findApprovals.mockResolvedValue(new Map());
});

describe('schedulePackageUnpaidCancel', () => {
  it('menjadwalkan hook paket dengan args { purchaseId }, TTL 60 menit', async () => {
    await schedulePackageUnpaidCancel(PUR, NOW);
    expect(jobsClient.jobs.enqueue).toHaveBeenCalledWith({
      hook: PACKAGE_UNPAID_CANCEL_HOOK,
      runAt: new Date(NOW.getTime() + 60 * 60_000),
      args: { purchaseId: PUR },
    });
  });
  it('TTL 0 mematikan pelepasan', async () => {
    process.env.PUBLIC_BOOKING_UNPAID_TTL_MINUTES = '0';
    await schedulePackageUnpaidCancel(PUR, NOW);
    expect(jobsClient.jobs.enqueue).not.toHaveBeenCalled();
  });
});

describe('cancelPurchaseIfUnpaid', () => {
  it('membatalkan pembelian, janji PENDING-nya, dan mengembalikan kuota', async () => {
    expect(await cancelPurchaseIfUnpaid(PUR, 'unpaid', NOW)).toBe(true);
    expect(repo.cancelPurchaseIfNoPayment).toHaveBeenCalledWith(PUR, 'unpaid', NOW);
    expect(appts.cancelPackageAppointment).toHaveBeenCalledWith(901, null, NOW);
    expect(repo.resolveSession).toHaveBeenCalledWith('s1', 'returned', NOW);
    expect(repo.resolveSession).toHaveBeenCalledTimes(1);
  });
  it('pembayaran sedang berjalan, sedang dibuka, atau lunas: tidak disentuh', async () => {
    repo.cancelPurchaseIfNoPayment.mockResolvedValue(false);
    expect(await cancelPurchaseIfUnpaid(PUR, 'unpaid', NOW)).toBe(false);
    expect(appts.cancelPackageAppointment).not.toHaveBeenCalled();
    expect(repo.resolveSession).not.toHaveBeenCalled();
  });
  it('pembelian yang sudah aktif: tidak disentuh', async () => {
    repo.findPurchase.mockResolvedValue(purchase('active'));
    expect(await cancelPurchaseIfUnpaid(PUR, 'unpaid', NOW)).toBe(false);
  });
  it('janji yang sudah bukan PENDING tidak dibatalkan lagi, tapi kuotanya tetap kembali', async () => {
    sessions.listSessionsByIds.mockResolvedValue([{ id: 901, status: 'CANCELLED' }]);
    await cancelPurchaseIfUnpaid(PUR, 'payment_failed', NOW);
    expect(appts.cancelPackageAppointment).not.toHaveBeenCalled();
    expect(repo.resolveSession).toHaveBeenCalledWith('s1', 'returned', NOW);
  });
});

describe('releaseSessions: janji BOOKED dan berjalan', () => {
  it('BOOKED tanpa persetujuan (mis. staf menandai lunas): dibatalkan lalu kuota kembali', async () => {
    sessions.listSessionsByIds.mockResolvedValue([{ id: 901, status: 'BOOKED' }]);
    await cancelPurchaseIfUnpaid(PUR, 'unpaid', NOW);
    expect(appts.cancelPackageAppointment).toHaveBeenCalledWith(901, null, NOW);
    expect(repo.resolveSession).toHaveBeenCalledWith('s1', 'returned', NOW);
  });
  it('BOOKED dengan catatan persetujuan: dibiarkan dengan peringatan', async () => {
    sessions.listSessionsByIds.mockResolvedValue([{ id: 901, status: 'BOOKED' }]);
    store.findApprovals.mockResolvedValue(new Map([[901, { state: 'APPROVED' }]]));
    await cancelPurchaseIfUnpaid(PUR, 'unpaid', NOW);
    expect(appts.cancelPackageAppointment).not.toHaveBeenCalled();
    expect(repo.resolveSession).not.toHaveBeenCalled();
    expect(log.logging.warn).toHaveBeenCalled();
  });
  it('CHECK_IN: tidak dibatalkan dan kuota tidak dikembalikan', async () => {
    sessions.listSessionsByIds.mockResolvedValue([{ id: 901, status: 'CHECK_IN' }]);
    await cancelPurchaseIfUnpaid(PUR, 'unpaid', NOW);
    expect(appts.cancelPackageAppointment).not.toHaveBeenCalled();
    expect(repo.resolveSession).not.toHaveBeenCalled();
    expect(log.logging.warn).toHaveBeenCalled();
  });
});

describe('cancelPurchaseIfUnpaid: kegagalan dan janji ditahan', () => {
  const twoScheduled = () => ({
    id: PUR, status: 'pending_payment',
    items: [{ id: 'it1', sessions: [
      { id: 's1', appointmentId: 901n, status: 'scheduled' },
      { id: 's3', appointmentId: 903n, status: 'scheduled' },
    ] }],
  });
  it('satu pembatalan janji gagal: sesi lain kembali, yang gagal tidak diselesaikan, lalu melempar', async () => {
    repo.findPurchase.mockResolvedValue(twoScheduled());
    sessions.listSessionsByIds.mockResolvedValue([{ id: 901, status: 'PENDING' }, { id: 903, status: 'PENDING' }]);
    appts.cancelPackageAppointment.mockImplementation(async (id: number) => {
      if (id === 901) throw new Error('plugin 500');
    });
    await expect(cancelPurchaseIfUnpaid(PUR, 'unpaid', NOW)).rejects.toThrow(/901/);
    expect(appts.cancelPackageAppointment).toHaveBeenCalledTimes(2);
    expect(repo.resolveSession).toHaveBeenCalledWith('s3', 'returned', NOW);
    expect(repo.resolveSession).not.toHaveBeenCalledWith('s1', expect.anything(), expect.anything());
  });
  it('janji dengan catatan persetujuan: tidak dibatalkan dan kuotanya tidak dikembalikan', async () => {
    store.findApprovals.mockResolvedValue(new Map([[901, { id: 1 }]]));
    expect(await cancelPurchaseIfUnpaid(PUR, 'unpaid', NOW)).toBe(true);
    expect(appts.cancelPackageAppointment).not.toHaveBeenCalled();
    expect(repo.resolveSession).not.toHaveBeenCalled();
    expect(log.logging.warn).toHaveBeenCalled();
  });
  it('batal staf: janji yang menunggu persetujuan ikut dibatalkan dan kuotanya kembali; yang sudah APPROVED tetap dibiarkan', async () => {
    repo.findPurchase.mockResolvedValue(twoScheduled());
    sessions.listSessionsByIds.mockResolvedValue([{ id: 901, status: 'PENDING' }, { id: 903, status: 'PENDING' }]);
    appts.cancelPackageAppointment.mockResolvedValue(undefined);
    store.findApprovals.mockResolvedValue(new Map([[901, { state: 'AWAITING' }], [903, { state: 'APPROVED' }]]));
    expect(await cancelPurchaseIfUnpaid(PUR, 'staff', NOW)).toBe(true);
    expect(appts.cancelPackageAppointment.mock.calls).toEqual([[901, null, NOW]]);
    expect(repo.resolveSession.mock.calls).toEqual([['s1', 'returned', NOW]]);
  });
  it('alasan lain: janji AWAITING tetap ditahan', async () => {
    store.findApprovals.mockResolvedValue(new Map([[901, { state: 'AWAITING' }]]));
    await cancelPurchaseIfUnpaid(PUR, 'unpaid', NOW);
    expect(appts.cancelPackageAppointment).not.toHaveBeenCalled();
    expect(repo.resolveSession).not.toHaveBeenCalled();
  });
  it('pemanggilan kedua yang terlambat (cancelPurchaseIfNoPayment false): tidak ada yang disentuh', async () => {
    repo.cancelPurchaseIfNoPayment.mockResolvedValue(false);
    expect(await cancelPurchaseIfUnpaid(PUR, 'unpaid', NOW)).toBe(false);
    expect(appts.cancelPackageAppointment).not.toHaveBeenCalled();
    expect(repo.resolveSession).not.toHaveBeenCalled();
  });
});

describe('handler job', () => {
  it('id tidak sah: dicatat, tidak ada yang dibaca', async () => {
    await handlePackageUnpaidCancel({ purchaseId: 7 });
    expect(log.logging.warn).toHaveBeenCalled();
    expect(repo.findPurchase).not.toHaveBeenCalled();
  });
  it('rute job mengimpor modul ini demi pendaftaran handler-nya', () => {
    const src = readFileSync('src/app/api/v1/webhooks/wordpress-jobs/route.ts', 'utf8');
    expect(src).toContain("import '@/services/packages/unpaid';");
  });
});
