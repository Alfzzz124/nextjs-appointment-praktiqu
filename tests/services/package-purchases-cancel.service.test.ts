/**
 * Batal pembelian oleh admin (spec 2026-12-18 §2): pending_payment lewat jalur tak-dibayar, active
 * dengan refund terhitung di bawah kunci, sesi yang belum mulai dibatalkan satu per satu, sesi yang
 * sudah mulai dibiarkan, dan satu janji gagal tidak menggagalkan pembatalan.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Prisma } from '@prisma/client';
import type { Actor } from '@/lib/auth';
import type { ServiceScope } from '@/services/service-catalog/scope';

const repo = vi.hoisted(() => ({ findPurchase: vi.fn(), cancelActivePurchaseLocked: vi.fn(), resolveSession: vi.fn(), returnRefundedSession: vi.fn() }));
vi.mock('@/repositories/package-purchases.repo', async (orig) => ({ ...(await orig<typeof import('@/repositories/package-purchases.repo')>()), ...repo }));
const sessions = vi.hoisted(() => ({ listSessionsByIds: vi.fn() }));
vi.mock('@/repositories/wp/sessions.repo', async (orig) => ({
  ...(await orig<typeof import('@/repositories/wp/sessions.repo')>()),
  listSessionsByIds: (...a: unknown[]) => sessions.listSessionsByIds(...a),
}));
const appts = vi.hoisted(() => ({ cancelPackageAppointment: vi.fn() }));
vi.mock('@/services/packages/appointments', () => appts);
const store = vi.hoisted(() => ({ findApprovals: vi.fn() }));
vi.mock('@/services/approval/store', async (orig) => ({ ...(await orig<typeof import('@/services/approval/store')>()), ...store }));
const unpaid = vi.hoisted(() => ({ cancelPurchaseIfUnpaid: vi.fn() }));
vi.mock('@/services/packages/unpaid', () => unpaid);
const view = vi.hoisted(() => ({ staffDetail: vi.fn() }));
vi.mock('@/services/packages/staff-view', async (orig) => ({ ...(await orig<typeof import('@/services/packages/staff-view')>()), ...view }));
const log = vi.hoisted(() => ({ audit: vi.fn(), logging: { audit: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock('@/lib/logging', () => log);

const push = vi.hoisted(() => ({ pushPackageCancelled: vi.fn() }));
vi.mock('@/services/push/events', () => push);

import { PurchaseViewFailedError } from '@/services/packages/errors';
import { cancelPurchaseByStaff } from '@/services/packages/staff-cancel.service';

const NOW = new Date('2026-12-18T03:00:00Z'); // 10:00 WIB
const PUR = 'clpembelian000000000000001';
const ACTOR = { id: 'u-admin', role: 'CLINIC_ADMIN', practiceId: null } as Actor;
const SCOPE: ServiceScope = { clinicId: 4n, doctorId: null, empty: false };

const ses = (appointmentId: number, status: string) => ({
  id: `s${appointmentId}`, appointmentId: BigInt(appointmentId), status, amount: new Prisma.Decimal(375000), origin: 'link',
});
const purchase = (over: Record<string, unknown> = {}) => ({
  id: PUR, status: 'active', doctorId: 34n, clinicId: 4n, patientId: 522n, currency: 'IDR', price: 1_500_000, priceUsd: null,
  items: [{ id: 'it1', quantity: 4, sessions: [ses(901, 'consumed'), ses(902, 'scheduled'), ses(903, 'scheduled'), ses(904, 'returned')] }],
  ...over,
});
const rows = [
  { id: 902, slotDate: '2026-12-18', startTime: '09:30:00', timezone: 'Asia/Jakarta', status: 'BOOKED' }, // sudah mulai
  { id: 903, slotDate: '2026-12-22', startTime: '10:00:00', timezone: 'Asia/Jakarta', status: 'BOOKED' }, // akan datang
];

beforeEach(() => {
  vi.clearAllMocks();
  repo.findPurchase.mockResolvedValue(purchase());
  repo.resolveSession.mockResolvedValue(true);
  sessions.listSessionsByIds.mockResolvedValue(rows);
  store.findApprovals.mockResolvedValue(new Map());
  appts.cancelPackageAppointment.mockResolvedValue(undefined);
  view.staffDetail.mockImplementation(async (p: { id: string; status: string }) => ({ id: p.id, status: p.status }));
  repo.cancelActivePurchaseLocked.mockImplementation(async (_id: string, _at: Date, refundFor: (p: unknown) => Prisma.Decimal) => {
    const locked = purchase();
    const refundAmount = refundFor(locked);
    return { ok: true, purchase: { ...locked, status: 'cancelled', cancelReason: 'staff', refundAmount, refundStatus: 'NEEDED' }, refundAmount };
  });
});

describe('kabar notifikasi pembatalan pembelian', () => {
  const cancel = () => cancelPurchaseByStaff(PUR, SCOPE, ACTOR, 'alasan uji', NOW);
  const announced = () => push.pushPackageCancelled.mock.calls.map(([p, released, refundOwed, by]) => ({
    purchase: p.id, released: released.map((r: { id: number }) => r.id), refundOwed, by,
  }));
  const BY = { role: 'CLINIC_ADMIN', userId: 'u-admin' };

  // Dengan kurung kurawal: fungsi yang dikembalikan beforeEach dijalankan vitest sebagai pembersih.
  beforeEach(() => {
    push.pushPackageCancelled.mockReturnValue(new Promise(() => {}));
  });

  it('sekali, dengan janji yang dilepas (bukan yang sudah mulai) dan apakah uangnya harus kembali', async () => {
    await cancel();
    expect(announced()).toEqual([{ purchase: PUR, released: [903], refundOwed: true, by: BY }]);
  });

  it('tidak ada uang yang harus kembali', async () => {
    repo.cancelActivePurchaseLocked.mockResolvedValue({
      ok: true, purchase: { ...purchase(), status: 'cancelled' }, refundAmount: new Prisma.Decimal(0),
    });
    await cancel();
    expect(announced()[0].refundOwed).toBe(false);
  });

  it('janji yang gagal dibatalkan tetap dikabarkan: sapuan per jam menyelesaikannya tanpa kabar lagi', async () => {
    appts.cancelPackageAppointment.mockRejectedValue(new Error('plugin 503'));
    await cancel();
    expect(announced()[0].released).toEqual([903]);

    push.pushPackageCancelled.mockClear();
    sessions.listSessionsByIds.mockResolvedValueOnce(rows).mockRejectedValueOnce(new Error('db sibuk'));
    await cancel();
    expect(announced()[0].released).toEqual([903]);
  });

  it('janji yang sudah batal sebelumnya tidak dikabarkan lagi', async () => {
    sessions.listSessionsByIds.mockResolvedValue([rows[0], { ...rows[1], status: 'CANCELLED' }]);
    await cancel();
    expect(announced()[0].released).toEqual([]);
  });

  it('kalah balapan: diam', async () => {
    repo.cancelActivePurchaseLocked.mockResolvedValue({ ok: false, status: 'cancelled' });
    await expect(cancel()).rejects.toMatchObject({ code: 'purchase_not_cancellable' });
    expect(push.pushPackageCancelled).not.toHaveBeenCalled();
  });
});

describe('active', () => {
  it('refund = harga − consumed − sesi yang sudah mulai; sesi akan datang dibatalkan → returned; audit', async () => {
    const out = await cancelPurchaseByStaff(PUR, SCOPE, ACTOR, 'Klien pindah kota', NOW);
    expect(repo.cancelActivePurchaseLocked).toHaveBeenCalledWith(PUR, NOW, expect.any(Function));
    const { refundAmount } = await repo.cancelActivePurchaseLocked.mock.results[0].value;
    expect((refundAmount as Prisma.Decimal).toFixed(0)).toBe('750000');
    expect(appts.cancelPackageAppointment).toHaveBeenCalledTimes(1);
    expect(appts.cancelPackageAppointment).toHaveBeenCalledWith(903, 'u-admin', NOW);
    expect(repo.resolveSession).toHaveBeenCalledTimes(1);
    expect(repo.resolveSession).toHaveBeenCalledWith('s903', 'returned', NOW);
    expect(log.logging.audit).toHaveBeenCalledWith(
      'package_purchase.staff_cancelled',
      expect.objectContaining({
        userId: 'u-admin',
        resourceId: PUR,
        metadata: expect.objectContaining({ from: 'active', reason: 'Klien pindah kota', refundAmount: '750000.00' }),
      }),
    );
    expect(log.logging.audit).toHaveBeenCalledTimes(1);
    expect(out).toEqual({ purchase: { id: PUR, status: 'active' }, failedAppointmentIds: [] });
  });

  const refund = async () => (await repo.cancelActivePurchaseLocked.mock.results[0].value).refundAmount.toFixed(0);

  it('sudah lewat jam tapi masih AWAITING: dikembalikan, dibatalkan, dan returned', async () => {
    store.findApprovals.mockResolvedValue(new Map([[902, { state: 'AWAITING', decidedAt: null }]]));
    sessions.listSessionsByIds.mockResolvedValue([{ ...rows[0], status: 'PENDING' }, rows[1]]);
    await cancelPurchaseByStaff(PUR, SCOPE, ACTOR, 'alasan uji', NOW);
    expect(await refund()).toBe('1125000');
    expect(appts.cancelPackageAppointment.mock.calls.map((c) => c[0])).toEqual([902, 903]);
    expect(repo.resolveSession.mock.calls.map((c) => [c[0], c[1]])).toEqual([['s902', 'returned'], ['s903', 'returned']]);
    expect(store.findApprovals).toHaveBeenCalledTimes(1);
    expect(store.findApprovals.mock.invocationCallOrder[0]).toBeLessThan(repo.cancelActivePurchaseLocked.mock.invocationCallOrder[0]);
  });

  it('sesi pertama mulai sebelum paket lunas (janji masih PENDING, tanpa catatan persetujuan): refund penuh, dibatalkan, returned', async () => {
    const p = purchase({ items: [{ id: 'it1', quantity: 4, sessions: [ses(902, 'scheduled')] }] });
    repo.findPurchase.mockResolvedValue(p);
    repo.cancelActivePurchaseLocked.mockImplementation(async (_id: string, _at: Date, refundFor: (x: unknown) => Prisma.Decimal) => {
      const refundAmount = refundFor(p);
      return { ok: true, purchase: { ...p, status: 'cancelled', refundAmount, refundStatus: 'NEEDED' }, refundAmount };
    });
    sessions.listSessionsByIds.mockResolvedValue([{ ...rows[0], status: 'PENDING' }]);
    await cancelPurchaseByStaff(PUR, SCOPE, ACTOR, 'alasan uji', NOW);
    expect(await refund()).toBe('1500000');
    expect(appts.cancelPackageAppointment.mock.calls).toEqual([[902, 'u-admin', NOW]]);
    expect(repo.resolveSession.mock.calls).toEqual([['s902', 'returned', NOW]]);
  });

  it('audit ditulis sebelum janji pertama dibatalkan; janji yang gagal dicatat di audit terpisah', async () => {
    appts.cancelPackageAppointment.mockRejectedValue(new Error('plugin 503'));
    await cancelPurchaseByStaff(PUR, SCOPE, ACTOR, 'alasan uji', NOW);
    expect(log.logging.audit.mock.invocationCallOrder[0]).toBeGreaterThan(repo.cancelActivePurchaseLocked.mock.invocationCallOrder[0]);
    expect(log.logging.audit.mock.invocationCallOrder[0]).toBeLessThan(appts.cancelPackageAppointment.mock.invocationCallOrder[0]);
    expect(log.logging.audit.mock.calls.map((c) => c[0])).toEqual(['package_purchase.staff_cancelled', 'package_purchase.staff_cancel_incomplete']);
    expect(log.logging.audit.mock.calls[1][1]).toMatchObject({ userId: 'u-admin', resourceId: PUR, metadata: { failedAppointmentIds: [903] } });
  });

  it.each(['CHECK_IN', 'CHECK_OUT'])('%s sebelum jam mulai: tidak dikembalikan dan tidak dibatalkan', async (status) => {
    sessions.listSessionsByIds.mockResolvedValue([rows[0], { ...rows[1], status }]);
    await cancelPurchaseByStaff(PUR, SCOPE, ACTOR, 'alasan uji', NOW);
    expect(await refund()).toBe('375000');
    expect(appts.cancelPackageAppointment).not.toHaveBeenCalled();
    expect(repo.resolveSession).not.toHaveBeenCalled();
  });

  it('janji WP dibaca SEBELUM transaksi (tidak ada query di luar tx di dalam callback)', async () => {
    await cancelPurchaseByStaff(PUR, SCOPE, ACTOR, 'alasan uji', NOW);
    expect(sessions.listSessionsByIds.mock.invocationCallOrder[0]).toBeLessThan(repo.cancelActivePurchaseLocked.mock.invocationCallOrder[0]);
  });

  it('satu janji gagal dibatalkan: dicatat, sesinya tetap scheduled, pembatalan tetap sukses', async () => {
    appts.cancelPackageAppointment.mockRejectedValue(new Error('plugin 503'));
    const out = await cancelPurchaseByStaff(PUR, SCOPE, ACTOR, 'alasan uji', NOW);
    expect(out.failedAppointmentIds).toEqual([903]);
    expect(repo.resolveSession).not.toHaveBeenCalled();
    expect(log.logging.error).toHaveBeenCalled();
  });

  it('setelah commit, galat DB tidak menjadi 500: sesi yang gagal ditandai dilaporkan dan audit tetap ditulis', async () => {
    repo.resolveSession.mockRejectedValue(new Error('db sibuk'));
    const out = await cancelPurchaseByStaff(PUR, SCOPE, ACTOR, 'alasan uji', NOW);
    expect(out.failedAppointmentIds).toEqual([903]);
    expect(log.logging.audit).toHaveBeenCalled();
  });

  it('sesi keburu diselesaikan pemanggil lain dari data lama: dipaksa returned karena sudah direfund', async () => {
    repo.resolveSession.mockResolvedValue(false);
    repo.returnRefundedSession.mockResolvedValue(true);
    const out = await cancelPurchaseByStaff(PUR, SCOPE, ACTOR, 'alasan uji', NOW);
    expect(repo.returnRefundedSession).toHaveBeenCalledTimes(1);
    expect(repo.returnRefundedSession).toHaveBeenCalledWith('s903', NOW);
    expect(out.failedAppointmentIds).toEqual([]);
  });

  it('setelah commit, pembelian gagal dibaca ulang: memakai hasil batal berkunci, audit tetap ditulis', async () => {
    repo.findPurchase.mockReset();
    repo.findPurchase.mockResolvedValueOnce(purchase()).mockRejectedValue(new Error('db sibuk'));
    const out = await cancelPurchaseByStaff(PUR, SCOPE, ACTOR, 'alasan uji', NOW);
    expect(out.purchase).toEqual({ id: PUR, status: 'cancelled' });
    expect(log.logging.audit).toHaveBeenCalledTimes(1);
  });

  it('setelah commit, rincian gagal dibangun: PurchaseViewFailedError, dicatat, audit tetap ditulis', async () => {
    view.staffDetail.mockRejectedValue(new Error('db sibuk'));
    await expect(cancelPurchaseByStaff(PUR, SCOPE, ACTOR, 'alasan uji', NOW)).rejects.toBeInstanceOf(PurchaseViewFailedError);
    expect(log.logging.audit).toHaveBeenCalledTimes(1);
    expect(log.logging.error).toHaveBeenCalled();
  });

  it('setelah commit, janji gagal dibaca ulang: sesi yang belum mulai dilaporkan, audit tetap ditulis', async () => {
    sessions.listSessionsByIds.mockResolvedValueOnce(rows).mockRejectedValueOnce(new Error('db sibuk'));
    const out = await cancelPurchaseByStaff(PUR, SCOPE, ACTOR, 'alasan uji', NOW);
    expect(out.failedAppointmentIds).toEqual([903]);
    expect(appts.cancelPackageAppointment).not.toHaveBeenCalled();
    expect(repo.resolveSession).not.toHaveBeenCalled();
    expect(log.logging.audit).toHaveBeenCalled();
  });

  it('janji yang sudah CANCELLED atau hilang di KiviCare: langsung returned tanpa plugin', async () => {
    sessions.listSessionsByIds.mockResolvedValue([{ ...rows[0] }, { ...rows[1], status: 'CANCELLED' }]);
    await cancelPurchaseByStaff(PUR, SCOPE, ACTOR, 'alasan uji', NOW);
    expect(appts.cancelPackageAppointment).not.toHaveBeenCalled();
    expect(repo.resolveSession).toHaveBeenCalledWith('s903', 'returned', NOW);
  });

  it('kalah balapan (status sudah berubah di bawah kunci): 409 purchase_not_cancellable', async () => {
    repo.cancelActivePurchaseLocked.mockResolvedValue({ ok: false, status: 'cancelled' });
    await expect(cancelPurchaseByStaff(PUR, SCOPE, ACTOR, 'alasan uji', NOW)).rejects.toMatchObject({ code: 'purchase_not_cancellable' });
    expect(appts.cancelPackageAppointment).not.toHaveBeenCalled();
  });
});

describe('pending_payment', () => {
  beforeEach(() => repo.findPurchase.mockResolvedValue(purchase({ status: 'pending_payment' })));

  it('lewat jalur batal-tak-dibayar dengan alasan staff; tanpa refund', async () => {
    unpaid.cancelPurchaseIfUnpaid.mockResolvedValue(true);
    repo.findPurchase.mockResolvedValueOnce(purchase({ status: 'pending_payment' })).mockResolvedValue(purchase({ status: 'cancelled' }));
    const out = await cancelPurchaseByStaff(PUR, SCOPE, ACTOR, 'alasan uji', NOW);
    // Pelakunya diteruskan: ia tidak dikabari pembatalannya sendiri.
    expect(unpaid.cancelPurchaseIfUnpaid).toHaveBeenCalledWith(PUR, 'staff', NOW, { role: 'CLINIC_ADMIN', userId: 'u-admin' });
    expect(repo.cancelActivePurchaseLocked).not.toHaveBeenCalled();
    expect(log.logging.audit).toHaveBeenCalledWith('package_purchase.staff_cancelled', expect.objectContaining({ metadata: expect.objectContaining({ from: 'pending_payment', refundAmount: null }) }));
    expect(out.purchase).toEqual({ id: PUR, status: 'cancelled' });
  });

  it('setelah batal, pembelian gagal dibaca ulang atau rincian gagal dibangun: audit tetap ditulis, tidak pernah 500', async () => {
    unpaid.cancelPurchaseIfUnpaid.mockResolvedValue(true);
    repo.findPurchase.mockReset();
    repo.findPurchase.mockResolvedValueOnce(purchase({ status: 'pending_payment' })).mockRejectedValueOnce(new Error('db sibuk'));
    const out = await cancelPurchaseByStaff(PUR, SCOPE, ACTOR, 'alasan uji', NOW);
    expect(out).toEqual({ purchase: { id: PUR, status: 'cancelled' }, failedAppointmentIds: [] });
    expect(log.logging.audit).toHaveBeenCalledTimes(1);

    repo.findPurchase.mockResolvedValueOnce(purchase({ status: 'pending_payment' })).mockResolvedValue(purchase({ status: 'cancelled', items: [] }));
    view.staffDetail.mockRejectedValue(new Error('db sibuk'));
    await expect(cancelPurchaseByStaff(PUR, SCOPE, ACTOR, 'alasan uji', NOW)).rejects.toBeInstanceOf(PurchaseViewFailedError);
    expect(log.logging.audit).toHaveBeenCalledTimes(2);
  });

  it('pembayaran sedang berjalan: 409 payment_in_progress', async () => {
    unpaid.cancelPurchaseIfUnpaid.mockResolvedValue(false);
    await expect(cancelPurchaseByStaff(PUR, SCOPE, ACTOR, 'alasan uji', NOW)).rejects.toMatchObject({ code: 'payment_in_progress' });
  });

  it('lunas di antara baca dan batal: memakai jalur active', async () => {
    unpaid.cancelPurchaseIfUnpaid.mockResolvedValue(false);
    repo.findPurchase.mockResolvedValueOnce(purchase({ status: 'pending_payment' })).mockResolvedValue(purchase({ status: 'active' }));
    await cancelPurchaseByStaff(PUR, SCOPE, ACTOR, 'alasan uji', NOW);
    expect(repo.cancelActivePurchaseLocked).toHaveBeenCalled();
  });

  it('pelepasan janji melempar SETELAH status cancelled tertulis: tetap sukses, janji yang tertinggal dilaporkan', async () => {
    unpaid.cancelPurchaseIfUnpaid.mockRejectedValue(new Error('package: pembatalan janji gagal untuk appointment 903'));
    repo.findPurchase
      .mockResolvedValueOnce(purchase({ status: 'pending_payment' }))
      .mockResolvedValue(purchase({ status: 'cancelled', items: [{ id: 'it1', quantity: 4, sessions: [ses(903, 'scheduled')] }] }));
    const out = await cancelPurchaseByStaff(PUR, SCOPE, ACTOR, 'alasan uji', NOW);
    expect(out.failedAppointmentIds).toEqual([903]);
  });
});

describe('status lain dan cakupan', () => {
  it.each(['expired', 'completed', 'cancelled'])('%s: 409 purchase_not_cancellable', async (status) => {
    repo.findPurchase.mockResolvedValue(purchase({ status }));
    await expect(cancelPurchaseByStaff(PUR, SCOPE, ACTOR, 'alasan uji', NOW)).rejects.toMatchObject({ code: 'purchase_not_cancellable' });
  });

  it('klinik lain: 404 purchase_not_found', async () => {
    await expect(cancelPurchaseByStaff(PUR, { clinicId: 5n, doctorId: null, empty: false }, ACTOR, 'alasan uji', NOW)).rejects.toMatchObject({ code: 'purchase_not_found' });
  });
});
