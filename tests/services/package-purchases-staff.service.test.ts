/**
 * Paket Klien untuk staf (spec 2026-12-18 §2): daftar dengan filter dan cakupan, rincian, tampilan
 * staf, dan — ditambahkan Task 7, 9, 10 — kirim ulang tautan, refund selesai, dan kuota klien.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Prisma } from '@prisma/client';
import type { Actor } from '@/lib/auth';
import type { ServiceScope } from '@/services/service-catalog/scope';

const repo = vi.hoisted(() => ({
  findPurchase: vi.fn(),
  listPurchasesForStaff: vi.fn(),
  listPurchaseAuditTimes: vi.fn(),
  markPurchaseRefundDone: vi.fn(),
  listActivePurchasesForPatient: vi.fn(),
}));
vi.mock('@/repositories/package-purchases.repo', async (orig) => ({ ...(await orig<typeof import('@/repositories/package-purchases.repo')>()), ...repo }));
const patients = vi.hoisted(() => ({ findPatientsByIds: vi.fn(), findPatientIdsMatching: vi.fn() }));
vi.mock('@/repositories/wp/patients.repo', async (orig) => ({ ...(await orig<typeof import('@/repositories/wp/patients.repo')>()), ...patients }));
const doctors = vi.hoisted(() => ({ findDoctorById: vi.fn() }));
vi.mock('@/repositories/wp/doctors.repo', async (orig) => ({ ...(await orig<typeof import('@/repositories/wp/doctors.repo')>()), ...doctors }));
const clinics = vi.hoisted(() => ({ findClinicById: vi.fn() }));
vi.mock('@/repositories/wp/clinics.repo', async (orig) => ({ ...(await orig<typeof import('@/repositories/wp/clinics.repo')>()), ...clinics }));
const services = vi.hoisted(() => ({ findMappingsByIds: vi.fn() }));
vi.mock('@/repositories/wp/services.repo', async (orig) => ({ ...(await orig<typeof import('@/repositories/wp/services.repo')>()), ...services }));
const sessions = vi.hoisted(() => ({ listSessionsByIds: vi.fn() }));
vi.mock('@/repositories/wp/sessions.repo', async (orig) => ({
  ...(await orig<typeof import('@/repositories/wp/sessions.repo')>()),
  listSessionsByIds: (...a: unknown[]) => sessions.listSessionsByIds(...a),
}));
const store = vi.hoisted(() => ({ findWpUserContact: vi.fn(), findApprovals: vi.fn() }));
vi.mock('@/services/approval/store', async (orig) => ({ ...(await orig<typeof import('@/services/approval/store')>()), ...store }));
const paid = vi.hoisted(() => ({ deliverPackageConfirmation: vi.fn() }));
vi.mock('@/services/packages/paid.service', () => paid);
const kc = vi.hoisted(() => ({ resolveKcActor: vi.fn() }));
vi.mock('@/services/billing/kc-actor', async (orig) => ({ ...(await orig<typeof import('@/services/billing/kc-actor')>()), ...kc }));
const log = vi.hoisted(() => ({ audit: vi.fn(), logging: { audit: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock('@/lib/logging', () => log);

import * as staff from '@/services/packages/staff.service';
import { staffPurchaseDetailSchema, staffPurchaseListQuerySchema, staffPurchaseRowSchema } from '@/services/packages/staff-validation';
import { ConfirmationEmailFailedError, PurchaseViewFailedError, ResendRateLimitedError } from '@/services/packages/errors';

const NOW = new Date('2026-12-18T03:00:00Z'); // 10:00 WIB
const PUR = 'clpembelian000000000000001';
const ITEM = 'clpitem0000000000000000001';
const ACTOR = { id: 'u-admin', role: 'CLINIC_ADMIN', practiceId: null } as Actor;

const ses = (appointmentId: number, status: string) => ({
  id: `s${appointmentId}`, purchaseItemId: ITEM, appointmentId: BigInt(appointmentId), status,
  amount: new Prisma.Decimal(375000), origin: 'link', resolvedAt: null, createdAt: new Date('2026-12-02T00:00:00Z'),
});
const purchase = (over: Record<string, unknown> = {}) => ({
  id: PUR, packageId: 'clpaket0000000000000000001', patientId: 522n, doctorId: 34n, clinicId: 4n, status: 'active',
  packageName: 'Paket Terapi 4 Sesi', price: 1_500_000, priceUsd: null, currency: 'IDR', validityDays: 90,
  purchasedAt: new Date('2026-12-01T03:00:00Z'), expiresAt: new Date('2027-03-01T16:59:59.999Z'),
  cancelledAt: null, cancelReason: null, scheduleTokenHash: 'a'.repeat(64),
  refundAmount: null, refundStatus: 'NONE', refundNote: null, refundedAt: null, refundClosedBy: null,
  reminder14SentAt: null, reminder3SentAt: null, confirmationSentAt: null,
  createdAt: new Date('2026-12-01T02:00:00Z'), updatedAt: new Date('2026-12-01T03:00:00Z'),
  items: [{
    id: ITEM, purchaseId: PUR, mappingId: 502n, serviceId: 3002n, serviceName: 'Konseling Individu', durationMinutes: 60, quantity: 4,
    normalPrice: new Prisma.Decimal(400000), allocatedAmount: new Prisma.Decimal(375000), allocatedLast: new Prisma.Decimal(375000), sortOrder: 0,
    sessions: [ses(901, 'consumed'), ses(902, 'scheduled'), ses(903, 'scheduled'), ses(904, 'returned')],
  }],
  ...over,
});
const scope = (clinicId: bigint | null, doctorId: bigint | null, empty = false): ServiceScope => ({ clinicId, doctorId, empty });
const query = (raw: Record<string, string> = {}) => staffPurchaseListQuerySchema.parse(raw);

beforeEach(() => {
  vi.clearAllMocks();
  repo.listPurchasesForStaff.mockResolvedValue({ rows: [purchase()], total: 1 });
  repo.findPurchase.mockResolvedValue(purchase());
  patients.findPatientsByIds.mockResolvedValue([
    { id: 522n, email: 'ada@contoh.test', displayName: 'ada', firstName: 'Ada', lastName: 'Lovelace', mobileNumber: '+628111111' },
  ]);
  patients.findPatientIdsMatching.mockResolvedValue([]);
  doctors.findDoctorById.mockResolvedValue({ id: 34n, firstName: 'Dianda', lastName: null, displayName: 'dianda', timezone: 'Asia/Jakarta' });
  clinics.findClinicById.mockResolvedValue({ id: 4n, name: 'Klinik Uji' });
  services.findMappingsByIds.mockResolvedValue([{ id: 502n, serviceId: 3002n, doctorId: 34n, clinicId: 4n, isActive: true, optionOf: null }]);
  sessions.listSessionsByIds.mockResolvedValue([
    { id: 901, slotDate: '2026-12-10', startTime: '09:00:00', timezone: 'Asia/Jakarta', status: 'CHECK_OUT' },
    { id: 902, slotDate: '2026-12-17', startTime: '09:00:00', timezone: 'Asia/Jakarta', status: 'BOOKED' },
    { id: 903, slotDate: '2026-12-22', startTime: '10:00:00', timezone: 'Asia/Jakarta', status: 'BOOKED' },
    { id: 904, slotDate: '2026-12-05', startTime: '10:00:00', timezone: 'Asia/Jakarta', status: 'CANCELLED' },
  ]);
  store.findWpUserContact.mockResolvedValue({ email: 'admin@klinik.test', name: 'Admin Klinik' });
  store.findApprovals.mockResolvedValue(new Map());
});

describe('listStaffPurchases: cakupan dan filter', () => {
  it('cakupan kosong: halaman kosong tanpa query pembelian', async () => {
    expect(await staff.listStaffPurchases(query(), scope(null, null, true))).toEqual({
      data: [],
      pagination: { currentPage: 1, totalPages: 0, totalItems: 0, itemsPerPage: 50 },
    });
    expect(repo.listPurchasesForStaff).not.toHaveBeenCalled();
  });

  it('admin klinik: klinik dari cakupan; psikolog, status, dan refund dari query', async () => {
    await staff.listStaffPurchases(query({ doctorId: '34', status: 'active', refund: 'needed' }), scope(4n, null));
    expect(repo.listPurchasesForStaff).toHaveBeenCalledWith({
      clinicId: 4n, doctorId: 34n, status: 'active', refundStatus: 'NEEDED', patientIds: undefined, skip: 0, take: 50,
    });
  });

  it('psikolog: doctorId cakupan menang atas query', async () => {
    await staff.listStaffPurchases(query({ doctorId: '99' }), scope(null, 34n));
    expect(repo.listPurchasesForStaff).toHaveBeenCalledWith(expect.objectContaining({ clinicId: undefined, doctorId: 34n }));
  });

  it('q tanpa klien cocok: kosong tanpa query pembelian; q + patientId: irisannya', async () => {
    expect((await staff.listStaffPurchases(query({ q: 'zzz' }), scope(null, null))).data).toEqual([]);
    expect(repo.listPurchasesForStaff).not.toHaveBeenCalled();
    patients.findPatientIdsMatching.mockResolvedValue([522n, 523n]);
    await staff.listStaffPurchases(query({ q: 'ada', patientId: '523' }), scope(null, null));
    expect(patients.findPatientIdsMatching).toHaveBeenCalledWith('ada', 500);
    expect(repo.listPurchasesForStaff).toHaveBeenCalledWith(expect.objectContaining({ patientIds: [523n] }));
  });

  it('halaman: skip/take dan totalPages', async () => {
    repo.listPurchasesForStaff.mockResolvedValue({ rows: [], total: 25 });
    const page = await staff.listStaffPurchases(query({ page: '2', perPage: '10' }), scope(null, null));
    expect(repo.listPurchasesForStaff).toHaveBeenCalledWith(expect.objectContaining({ skip: 10, take: 10 }));
    expect(page.pagination).toEqual({ currentPage: 2, totalPages: 3, totalItems: 25, itemsPerPage: 10 });
  });
});

describe('baris staf', () => {
  it('pembeli, psikolog, klinik, sisa kuota per item, dan uang', async () => {
    const [row] = (await staff.listStaffPurchases(query(), scope(null, null))).data;
    expect(row).toMatchObject({
      id: PUR,
      buyer: { patientId: 522, name: 'Ada Lovelace', email: 'ada@contoh.test', mobile: '+628111111' },
      packageId: 'clpaket0000000000000000001',
      professional: { id: 34, name: 'Dianda' },
      clinic: { id: 4, name: 'Klinik Uji' },
      status: 'active', currency: 'IDR', price: 1500000, priceUsd: null,
      totalSessions: 4, remainingSessions: 1, refundStatus: 'NONE', refundAmount: null,
      expiresAt: '2027-03-01T16:59:59.999Z',
    });
    expect(row.items).toEqual([
      { id: ITEM, serviceName: 'Konseling Individu', durationMinutes: 60, quantity: 4, used: 3, remaining: 1, available: true },
    ]);
  });

  it('USD: priceUsd dan refundAmount dua desimal', async () => {
    repo.listPurchasesForStaff.mockResolvedValue({
      rows: [purchase({ currency: 'USD', priceUsd: new Prisma.Decimal('90'), refundAmount: new Prisma.Decimal('45.5'), refundStatus: 'NEEDED' })],
      total: 1,
    });
    const [row] = (await staff.listStaffPurchases(query(), scope(null, null))).data;
    expect(row).toMatchObject({ currency: 'USD', priceUsd: '90.00', refundAmount: '45.50', refundStatus: 'NEEDED' });
  });

  it('layanan sudah nonaktif: available false', async () => {
    services.findMappingsByIds.mockResolvedValue([{ id: 502n, serviceId: 3002n, doctorId: 34n, clinicId: 4n, isActive: false, optionOf: null }]);
    const [row] = (await staff.listStaffPurchases(query(), scope(null, null))).data;
    expect(row.items[0].available).toBe(false);
  });
});

describe('getStaffPurchase', () => {
  it('di luar cakupan: purchase_not_found, tanpa membaca janji', async () => {
    await expect(staff.getStaffPurchase(PUR, scope(5n, null), NOW)).rejects.toMatchObject({ code: 'purchase_not_found' });
    await expect(staff.getStaffPurchase(PUR, scope(null, 35n), NOW)).rejects.toMatchObject({ code: 'purchase_not_found' });
    expect(sessions.listSessionsByIds).not.toHaveBeenCalled();
  });

  it('rincian: sesi urut tanggal; refundPreview = harga − consumed − sesi yang sudah mulai', async () => {
    const d = await staff.getStaffPurchase(PUR, scope(4n, null), NOW);
    expect(d.sessions.map((s) => [s.appointmentId, s.date, s.startTime, s.appointmentStatus, s.quotaStatus, s.origin, s.amount])).toEqual([
      [904, '2026-12-05', '10:00', 'CANCELLED', 'returned', 'link', '375000'],
      [901, '2026-12-10', '09:00', 'CHECK_OUT', 'consumed', 'link', '375000'],
      [902, '2026-12-17', '09:00', 'BOOKED', 'scheduled', 'link', '375000'],
      [903, '2026-12-22', '10:00', 'BOOKED', 'scheduled', 'link', '375000'],
    ]);
    expect(d.refundPreview).toBe('750000');
    expect(d.lastDate).toBe('2027-02-16');
    expect(d.refund).toEqual({ status: 'NONE', amount: null, note: null, refundedAt: null, closedBy: null });
  });

  it('refundPreview: sesi lewat jam yang masih menunggu persetujuan ikut dikembalikan; persetujuan dibaca sekali', async () => {
    store.findApprovals.mockResolvedValue(new Map([[902, { state: 'AWAITING', decidedAt: null }]]));
    // Janjinya sudah BOOKED: catatan AWAITING tertinggal, jadi sesinya terpakai.
    expect((await staff.getStaffPurchase(PUR, scope(4n, null), NOW)).refundPreview).toBe('750000');
    expect(store.findApprovals).toHaveBeenCalledTimes(1);
    expect(store.findApprovals).toHaveBeenCalledWith([902, 903]);
    sessions.listSessionsByIds.mockResolvedValue([{ id: 902, slotDate: '2026-12-17', startTime: '09:00:00', timezone: 'Asia/Jakarta', status: 'PENDING' }]);
    expect((await staff.getStaffPurchase(PUR, scope(4n, null), NOW)).refundPreview).toBe('1125000');
  });

  it('refundPreview: sesi PENDING yang jamnya lewat tanpa catatan persetujuan ikut dikembalikan', async () => {
    const before = (await staff.getStaffPurchase(PUR, scope(4n, null), NOW)).refundPreview;
    const rows = (await sessions.listSessionsByIds([])) as Array<{ id: number; status: string }>;
    sessions.listSessionsByIds.mockResolvedValue(rows.map((r) => (r.id === 902 ? { ...r, status: 'PENDING' } : r)));
    const after = (await staff.getStaffPurchase(PUR, scope(4n, null), NOW)).refundPreview;
    expect([before, after]).toEqual(['750000', '1125000']);
  });
  it('refund selesai: penutup dan catatan; bukan active → tanpa refundPreview dan lastDate', async () => {
    repo.findPurchase.mockResolvedValue(
      purchase({ status: 'cancelled', refundAmount: new Prisma.Decimal(750000), refundStatus: 'DONE', refundNote: 'transfer BCA', refundedAt: NOW, refundClosedBy: 77n }),
    );
    const d = await staff.getStaffPurchase(PUR, scope(null, null), NOW);
    expect(d.refund).toEqual({ status: 'DONE', amount: '750000', note: 'transfer BCA', refundedAt: NOW.toISOString(), closedBy: { id: 77, name: 'Admin Klinik' } });
    expect(store.findWpUserContact).toHaveBeenCalledWith(77);
    expect(d.refundPreview).toBeNull();
    expect(d.lastDate).toBeNull();
  });
});

describe('keluaran nyata cocok dengan skema kontrak (strict)', () => {
  const unpaid = { status: 'pending_payment', purchasedAt: null, expiresAt: null };
  const closed = {
    status: 'cancelled', cancelReason: 'staff', cancelledAt: NOW, refundStatus: 'DONE', refundAmount: new Prisma.Decimal(750000),
    refundNote: 'transfer', refundedAt: NOW, refundClosedBy: 24n,
  };
  it.each([
    ['active', {}],
    ['pending_payment, janjinya hilang di KiviCare', unpaid],
    ['refund ditutup', closed],
    ['USD', { currency: 'USD', priceUsd: new Prisma.Decimal('100.00') }],
  ])('%s', async (_label, over) => {
    if (over === unpaid) {
      sessions.listSessionsByIds.mockResolvedValue([]);
      patients.findPatientsByIds.mockResolvedValue([]);
    }
    const p = purchase(over);
    repo.findPurchase.mockResolvedValue(p);
    repo.listPurchasesForStaff.mockResolvedValue({ rows: [p], total: 1 });
    const d = await staff.getStaffPurchase(PUR, scope(4n, null), NOW);
    expect(staffPurchaseDetailSchema.parse(d)).toEqual(d);
    const row = (await staff.listStaffPurchases(query(), scope(4n, null))).data[0];
    expect(staffPurchaseRowSchema.parse(row)).toEqual(row);
  });
});

describe('rahasia tautan tidak ikut ke staf', () => {
  it('JSON daftar dan rincian tanpa scheduleTokenHash maupun nilainya', async () => {
    const list = await staff.listStaffPurchases(query(), scope(null, null));
    const detail = await staff.getStaffPurchase(PUR, scope(null, null), NOW);
    expect(list.data).toHaveLength(1);
    for (const json of [JSON.stringify(list), JSON.stringify(detail)]) {
      expect(json).not.toContain('scheduleTokenHash');
      expect(json).not.toContain('a'.repeat(64));
    }
  });
});

describe('resendPurchaseLink (spec 2026-12-18 §2)', () => {
  beforeEach(() => {
    repo.listPurchaseAuditTimes.mockResolvedValue([]);
    store.findWpUserContact.mockResolvedValue({ email: 'ada@contoh.test', name: 'Ada' });
    paid.deliverPackageConfirmation.mockResolvedValue('sent');
  });

  it('active: email konfirmasi fase 2 (tautan yang sama) dikirim ulang, audit dicatat', async () => {
    expect(await staff.resendPurchaseLink(PUR, scope(4n, null), ACTOR, NOW)).toEqual({ sentTo: 'ada@contoh.test' });
    expect(paid.deliverPackageConfirmation).toHaveBeenCalledWith(PUR, NOW);
    expect(repo.listPurchaseAuditTimes).toHaveBeenCalledWith('package_purchase.link_resent', PUR, new Date(NOW.getTime() - 3_600_000));
    expect(log.logging.audit).toHaveBeenCalledWith(
      'package_purchase.link_resent',
      expect.objectContaining({ userId: 'u-admin', resource: 'package_purchase', resourceId: PUR }),
    );
  });

  it.each(['pending_payment', 'expired', 'completed', 'cancelled'])('%s: 409 purchase_not_active', async (status) => {
    repo.findPurchase.mockResolvedValue(purchase({ status }));
    await expect(staff.resendPurchaseLink(PUR, scope(null, null), ACTOR, NOW)).rejects.toMatchObject({ code: 'purchase_not_active' });
    expect(paid.deliverPackageConfirmation).not.toHaveBeenCalled();
  });

  it('sudah 3 kali dalam sejam: ResendRateLimitedError sampai yang tertua keluar jendela', async () => {
    repo.listPurchaseAuditTimes.mockResolvedValue([
      new Date(NOW.getTime() - 50 * 60_000),
      new Date(NOW.getTime() - 20 * 60_000),
      new Date(NOW.getTime() - 5 * 60_000),
    ]);
    const err = await staff.resendPurchaseLink(PUR, scope(null, null), ACTOR, NOW).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ResendRateLimitedError);
    expect((err as ResendRateLimitedError).retryAfterSeconds).toBe(600);
    expect(paid.deliverPackageConfirmation).not.toHaveBeenCalled();
  });

  it('klien tanpa email: 422 client_has_no_email', async () => {
    store.findWpUserContact.mockResolvedValue(null);
    await expect(staff.resendPurchaseLink(PUR, scope(null, null), ACTOR, NOW)).rejects.toMatchObject({ code: 'client_has_no_email' });
  });

  it('pengirim gagal: ConfirmationEmailFailedError, tanpa audit', async () => {
    paid.deliverPackageConfirmation.mockResolvedValue('failed');
    await expect(staff.resendPurchaseLink(PUR, scope(null, null), ACTOR, NOW)).rejects.toBeInstanceOf(ConfirmationEmailFailedError);
    expect(log.logging.audit).not.toHaveBeenCalled();
  });
});

describe('markPurchaseRefunded (spec 2026-12-18 §2)', () => {
  beforeEach(() => {
    repo.findPurchase.mockResolvedValue(purchase({ status: 'cancelled', refundAmount: new Prisma.Decimal(750000), refundStatus: 'NEEDED' }));
    kc.resolveKcActor.mockResolvedValue({ actor: ACTOR, wpUserId: 77n, clinicId: 4n });
    repo.markPurchaseRefundDone.mockResolvedValue(true);
  });

  it('NEEDED → DONE dengan catatan, waktu, dan penutup (wp user id); audit; rincian terbaru dikembalikan', async () => {
    const d = await staff.markPurchaseRefunded(PUR, scope(4n, null), ACTOR, 'transfer BCA 18/12', NOW);
    expect(repo.markPurchaseRefundDone).toHaveBeenCalledWith(PUR, 77n, 'transfer BCA 18/12', NOW);
    expect(log.logging.audit).toHaveBeenCalledWith(
      'package_purchase.refund_done',
      expect.objectContaining({
        userId: 'u-admin',
        resourceId: PUR,
        metadata: expect.objectContaining({ refundAmount: '750000.00', currency: 'IDR', note: 'transfer BCA 18/12' }),
      }),
    );
    expect(repo.findPurchase).toHaveBeenCalledTimes(2);
    expect(d.id).toBe(PUR);
  });

  it.each(['NONE', 'DONE'])('refundStatus %s: 409 refund_not_needed tanpa menulis', async (refundStatus) => {
    repo.findPurchase.mockResolvedValue(purchase({ status: 'cancelled', refundStatus }));
    await expect(staff.markPurchaseRefunded(PUR, scope(null, null), ACTOR, null, NOW)).rejects.toMatchObject({ code: 'refund_not_needed' });
    expect(repo.markPurchaseRefundDone).not.toHaveBeenCalled();
  });

  it('admin lain menutupnya lebih dulu (update bersyarat gagal): 409 refund_not_needed, tanpa audit', async () => {
    repo.markPurchaseRefundDone.mockResolvedValue(false);
    await expect(staff.markPurchaseRefunded(PUR, scope(null, null), ACTOR, null, NOW)).rejects.toMatchObject({ code: 'refund_not_needed' });
    expect(log.logging.audit).not.toHaveBeenCalled();
  });

  it('klinik lain: 404 purchase_not_found', async () => {
    await expect(staff.markPurchaseRefunded(PUR, scope(5n, null), ACTOR, null, NOW)).rejects.toMatchObject({ code: 'purchase_not_found' });
  });

  it('refund sudah ditandai tapi rincian gagal dibangun: PurchaseViewFailedError yang meminta muat ulang', async () => {
    patients.findPatientsByIds.mockRejectedValue(new Error('db putus'));
    const err = await staff.markPurchaseRefunded(PUR, scope(null, null), ACTOR, null, NOW).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(PurchaseViewFailedError);
    expect((err as PurchaseViewFailedError).detail).toMatch(/SUDAH ditandai.*Muat ulang/);
    expect(log.logging.audit).toHaveBeenCalledWith('package_purchase.refund_done', expect.anything());
  });
});

describe('packageQuotaForClient (Janji Manual, spec 2026-12-18 §2, §6)', () => {
  const quotaPurchase = (id: string, expiresAt: Date | null) => purchase({ id, expiresAt });

  beforeEach(() => {
    repo.listActivePurchasesForPatient.mockResolvedValue([
      quotaPurchase('clbeli0000000000000000002', null),
      quotaPurchase('clbeli0000000000000000001', new Date('2027-01-31T16:59:59.999Z')),
    ]);
  });

  it('cakupan diteruskan; kedaluwarsa paling dulu di atas; item membawa sisa dan id layanan', async () => {
    const out = await staff.packageQuotaForClient(522, scope(4n, null), NOW);
    expect(repo.listActivePurchasesForPatient).toHaveBeenCalledWith(522n, { clinicId: 4n, doctorId: undefined });
    expect(out.map((q) => q.purchaseId)).toEqual(['clbeli0000000000000000001', 'clbeli0000000000000000002']);
    expect(out[0]).toEqual({
      purchaseId: 'clbeli0000000000000000001',
      packageName: 'Paket Terapi 4 Sesi',
      professional: { id: 34, name: 'Dianda' },
      clinicId: 4,
      expiresAt: '2027-01-31T16:59:59.999Z',
      lastDate: '2027-01-31',
      items: [{ purchaseItemId: ITEM, mappingId: 502, serviceId: 3002, serviceName: 'Konseling Individu', durationMinutes: 60, quantity: 4, remaining: 1 }],
    });
    expect(out[1]).toMatchObject({ expiresAt: null, lastDate: '2027-02-16' });
  });

  it('psikolog: hanya pembelian miliknya', async () => {
    await staff.packageQuotaForClient(522, scope(null, 34n), NOW);
    expect(repo.listActivePurchasesForPatient).toHaveBeenCalledWith(522n, { clinicId: undefined, doctorId: 34n });
  });

  it('layanan nonaktif atau item tanpa sisa: pembelian tidak muncul', async () => {
    services.findMappingsByIds.mockResolvedValue([{ id: 502n, serviceId: 3002n, doctorId: 34n, clinicId: 4n, isActive: false, optionOf: null }]);
    expect(await staff.packageQuotaForClient(522, scope(null, null), NOW)).toEqual([]);
  });

  it('masa berlaku sudah lewat hari ini: tidak muncul', async () => {
    repo.listActivePurchasesForPatient.mockResolvedValue([quotaPurchase('clbeli0000000000000000003', new Date('2026-12-16T16:59:59.999Z'))]);
    expect(await staff.packageQuotaForClient(522, scope(null, null), NOW)).toEqual([]);
  });

  it('cakupan kosong: [] tanpa query', async () => {
    expect(await staff.packageQuotaForClient(522, scope(null, null, true), NOW)).toEqual([]);
    expect(repo.listActivePurchasesForPatient).not.toHaveBeenCalled();
  });
});
