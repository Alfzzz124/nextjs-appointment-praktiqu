// tests/services/packages-purchase.service.test.ts
/**
 * Pembelian paket dengan 0/sebagian/semua jadwal, dan pembatalan ulang bila slot diambil
 * di tengah jalan. Spec 2026-12-08 §3 langkah 1–6.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { WpEndpointError } from '@/lib/wp-endpoint';
import { notInternational } from '@/services/payments/intl-pricing';
import { verifyPackagePaymentToken } from '@/lib/public/package-token';
import { signAppointmentToken, verifyAppointmentIdToken } from '@/lib/public/appointment-token';

const pkgRepo = vi.hoisted(() => ({ findPackageRow: vi.fn() }));
vi.mock('@/repositories/packages.repo', async (orig) => ({ ...(await orig<typeof import('@/repositories/packages.repo')>()), ...pkgRepo }));
const services = vi.hoisted(() => ({ findMappingsByIds: vi.fn() }));
vi.mock('@/repositories/wp/services.repo', async (orig) => ({ ...(await orig<typeof import('@/repositories/wp/services.repo')>()), ...services }));
const doctors = vi.hoisted(() => ({ findDoctorById: vi.fn() }));
vi.mock('@/repositories/wp/doctors.repo', async (orig) => ({ ...(await orig<typeof import('@/repositories/wp/doctors.repo')>()), ...doctors }));
const slots = vi.hoisted(() => ({ checkPackageSlot: vi.fn() }));
vi.mock('@/services/packages/slots', async (orig) => ({ ...(await orig<typeof import('@/services/packages/slots')>()), ...slots }));
const booking = vi.hoisted(() => ({ resolvePatient: vi.fn() }));
vi.mock('@/services/public/public-booking.service', async (orig) => ({ ...(await orig<typeof import('@/services/public/public-booking.service')>()), ...booking }));
const pay = vi.hoisted(() => ({ resolveClinicPayment: vi.fn(), resolveClinicPaymentForDisplay: vi.fn() }));
vi.mock('@/services/payments/clinic-payment.service', async (orig) => ({ ...(await orig<typeof import('@/services/payments/clinic-payment.service')>()), ...pay }));
const repo = vi.hoisted(() => ({
  insertPurchase: vi.fn(), recordSession: vi.fn(), resolveSession: vi.fn(), cancelPendingPurchase: vi.fn(), findPurchase: vi.fn(),
}));
vi.mock('@/repositories/package-purchases.repo', async (orig) => ({ ...(await orig<typeof import('@/repositories/package-purchases.repo')>()), ...repo }));
const writes = vi.hoisted(() => ({ createAppointment: vi.fn() }));
vi.mock('@/repositories/wp/appointments.write', () => writes);
const appts = vi.hoisted(() => ({ cancelPackageAppointment: vi.fn() }));
vi.mock('@/services/packages/appointments', () => appts);
const unpaid = vi.hoisted(() => ({ schedulePackageUnpaidCancel: vi.fn() }));
vi.mock('@/services/packages/unpaid', () => unpaid);
const view = vi.hoisted(() => ({ purchaseView: vi.fn() }));
vi.mock('@/services/packages/view', () => view);
const log = vi.hoisted(() => ({ logging: { audit: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock('@/lib/logging', () => log);

import { createPackagePurchase, purchaseCreatedView } from '@/services/packages/purchase.service';

const PKG = 'clpaket0000000000000000001';
const ITEM1 = 'clitem00000000000000000001';
const ITEM2 = 'clitem00000000000000000002';
const NOW = new Date('2026-12-08T03:00:00Z');

const pkgRow = (over: Record<string, unknown> = {}) => ({
  id: PKG, doctorId: 34n, clinicId: 4n, name: 'Paket Terapi 4 Sesi', description: null, price: 1_500_000, priceUsd: null,
  validityDays: 90, isActive: true, isPublic: true, createdBy: 'u', createdAt: NOW, updatedAt: NOW,
  items: [
    { id: ITEM1, packageId: PKG, mappingId: 501n, quantity: 1, sortOrder: 0 },
    { id: ITEM2, packageId: PKG, mappingId: 502n, quantity: 3, sortOrder: 1 },
  ],
  _count: { purchases: 0 }, ...over,
});
const mapping = (id: number, serviceId: number, name: string, charges: string, duration = 60) => ({
  id: BigInt(id), serviceId: BigInt(serviceId), doctorId: 34n, clinicId: 4n, name, type: null, category: null, charges,
  durationMinutes: duration, telemedService: null, isPublic: true, isActive: true, nameAlias: null, optionOf: null, priceUsd: null, extra: null,
});
const input = (sessions: Array<{ packageItemId: string; date: string; startTime: string }>) => ({
  packageId: PKG, clinicId: 4, clientName: 'Ada Lovelace', clientEmail: 'ada@contoh.test', clientMobile: '+6281234', sessions,
});
const purchaseRow = {
  id: 'clpembelian000000000000001', status: 'pending_payment', packageName: 'Paket Terapi 4 Sesi', price: 1_500_000, priceUsd: null,
  currency: 'IDR', clinicId: 4n,
  items: [
    { id: 'clpitem0000000000000000001', mappingId: 501n, sessions: [] },
    { id: 'clpitem0000000000000000002', mappingId: 502n, sessions: [] },
  ],
};

beforeEach(() => {
  vi.clearAllMocks();
  pkgRepo.findPackageRow.mockResolvedValue(pkgRow());
  services.findMappingsByIds.mockResolvedValue([mapping(501, 3001, 'Tes Psikologi', '300000', 90), mapping(502, 3002, 'Konseling', '425000')]);
  doctors.findDoctorById.mockResolvedValue({ id: 34n, status: 'ACTIVE', timezone: 'Asia/Jakarta' });
  slots.checkPackageSlot.mockResolvedValue('ok');
  booking.resolvePatient.mockResolvedValue(522);
  pay.resolveClinicPayment.mockResolvedValue(notInternational(4));
  pay.resolveClinicPaymentForDisplay.mockResolvedValue(notInternational(4));
  repo.insertPurchase.mockResolvedValue(purchaseRow);
  repo.findPurchase.mockResolvedValue(purchaseRow);
  repo.recordSession.mockImplementation(async ({ appointmentId }: { appointmentId: number }) => ({ ok: true, session: { id: `ses${appointmentId}` } }));
  repo.resolveSession.mockResolvedValue(true);
  repo.cancelPendingPurchase.mockResolvedValue(true);
  let next = 900;
  writes.createAppointment.mockImplementation(async () => ({ id: ++next, status: 2 }));
  view.purchaseView.mockResolvedValue({ id: purchaseRow.id, status: 'pending_payment', sessions: [], items: [] });
});

describe('createPackagePurchase', () => {
  it('tanpa jadwal: pembelian + alokasi dibuat, tidak ada janji, job pelepasan dijadwalkan', async () => {
    const { purchaseId } = await createPackagePurchase(input([]), NOW);
    expect(purchaseId).toBe(purchaseRow.id);
    const out = (await purchaseCreatedView(purchaseId, NOW))!;
    expect(repo.insertPurchase).toHaveBeenCalledTimes(1);
    const [data, items] = repo.insertPurchase.mock.calls[0];
    expect(data).toMatchObject({ packageId: PKG, patientId: 522n, doctorId: 34n, clinicId: 4n, price: 1_500_000, currency: 'IDR', validityDays: 90 });
    expect(items.map((i: { allocatedAmount: { toFixed: (n: number) => string } }) => i.allocatedAmount.toFixed(0))).toEqual(['285714', '404761']);
    expect(writes.createAppointment).not.toHaveBeenCalled();
    expect(unpaid.schedulePackageUnpaidCancel).toHaveBeenCalledWith(purchaseRow.id, NOW);
    expect(verifyPackagePaymentToken(out.paymentToken)).toBe(purchaseRow.id);
    expect(out.paymentMethods).toEqual(['xendit']);
  });

  it('sebagian jadwal: janji PENDING per sesi, durasi layanannya, dicatat sebagai checkout', async () => {
    await createPackagePurchase(input([
      { packageItemId: ITEM1, date: '2026-12-10', startTime: '09:00' },
      { packageItemId: ITEM2, date: '2026-12-11', startTime: '10:00' },
    ]), NOW);
    expect(writes.createAppointment).toHaveBeenNthCalledWith(1, expect.objectContaining({
      clinicId: 4, doctorId: 34, patientId: 522, startDate: '2026-12-10', startTime: '09:00:00', endTime: '10:30:00', serviceIds: [3001],
    }));
    expect(writes.createAppointment).toHaveBeenNthCalledWith(2, expect.objectContaining({ startTime: '10:00:00', endTime: '11:00:00', serviceIds: [3002] }));
    expect(repo.recordSession).toHaveBeenNthCalledWith(1, {
      purchaseItemId: 'clpitem0000000000000000001', appointmentId: 901, origin: 'checkout', openStatuses: ['pending_payment'],
    });
  });

  it('lebih banyak jadwal daripada isi paket: 422, tidak ada yang ditulis', async () => {
    await expect(createPackagePurchase(input([
      { packageItemId: ITEM1, date: '2026-12-10', startTime: '09:00' },
      { packageItemId: ITEM1, date: '2026-12-11', startTime: '09:00' },
    ]), NOW)).rejects.toMatchObject({ _tag: 'validation', errors: { 'sessions.1.packageItemId': ['Paket ini hanya berisi 1 sesi Tes Psikologi'] } });
    expect(repo.insertPurchase).not.toHaveBeenCalled();
  });

  it('dua jadwal yang saling bertabrakan: 422', async () => {
    await expect(createPackagePurchase(input([
      { packageItemId: ITEM2, date: '2026-12-11', startTime: '10:00' },
      { packageItemId: ITEM2, date: '2026-12-11', startTime: '10:30' },
    ]), NOW)).rejects.toMatchObject({ _tag: 'validation', errors: { 'sessions.1.startTime': ['Jadwal ini bertabrakan dengan sesi lain di paket ini'] } });
  });

  it('slot tidak lolos pemeriksaan: 409 slot_taken yang menyebut sesinya, klien belum dibuat', async () => {
    slots.checkPackageSlot.mockResolvedValueOnce('taken');
    await expect(createPackagePurchase(input([{ packageItemId: ITEM2, date: '2026-12-11', startTime: '10:00' }]), NOW)).rejects.toMatchObject({
      _tag: 'conflict', code: 'slot_taken', extra: { packageItemId: ITEM2, date: '2026-12-11', startTime: '10:00' },
    });
    expect(booking.resolvePatient).not.toHaveBeenCalled();
  });

  it('slot diambil orang di tengah jalan: janji yang sudah dibuat dibatalkan, pembelian batal, 409', async () => {
    writes.createAppointment
      .mockResolvedValueOnce({ id: 901, status: 2 })
      .mockRejectedValueOnce(new WpEndpointError('conflict', 409, 'praktiqu_schedule_conflict'));
    await expect(createPackagePurchase(input([
      { packageItemId: ITEM1, date: '2026-12-10', startTime: '09:00' },
      { packageItemId: ITEM2, date: '2026-12-11', startTime: '10:00' },
    ]), NOW)).rejects.toMatchObject({ code: 'slot_taken', extra: { packageItemId: ITEM2, date: '2026-12-11', startTime: '10:00' } });
    expect(appts.cancelPackageAppointment).toHaveBeenCalledWith(901, null, NOW);
    expect(repo.resolveSession).toHaveBeenCalledWith('ses901', 'returned', NOW);
    expect(repo.cancelPendingPurchase).toHaveBeenCalledWith(purchaseRow.id, 'checkout_failed', NOW);
    expect(unpaid.schedulePackageUnpaidCancel).not.toHaveBeenCalled();
  });

  it('recordSession melempar (deadlock/duplikat): janji dibatalkan, pembelian batal, galat asal diteruskan', async () => {
    const boom = new Error('Deadlock found when trying to get lock');
    repo.recordSession.mockRejectedValueOnce(boom);
    await expect(createPackagePurchase(input([{ packageItemId: ITEM1, date: '2026-12-10', startTime: '09:00' }]), NOW)).rejects.toBe(boom);
    expect(appts.cancelPackageAppointment).toHaveBeenCalledWith(901, null, NOW);
    expect(repo.resolveSession).not.toHaveBeenCalled();
    expect(repo.cancelPendingPurchase).toHaveBeenCalledWith(purchaseRow.id, 'checkout_failed', NOW);
    expect(unpaid.schedulePackageUnpaidCancel).not.toHaveBeenCalled();
  });

  it('rollback yang ikut gagal tidak menutupi galat asal', async () => {
    const boom = new Error('Deadlock');
    repo.recordSession.mockRejectedValueOnce(boom);
    appts.cancelPackageAppointment.mockRejectedValueOnce(new Error('wp down'));
    repo.cancelPendingPurchase.mockRejectedValueOnce(new Error('db down'));
    await expect(createPackagePurchase(input([{ packageItemId: ITEM1, date: '2026-12-10', startTime: '09:00' }]), NOW)).rejects.toBe(boom);
    expect(log.logging.error).toHaveBeenCalledTimes(2);
  });

  it('audit melempar setelah tersimpan: id pembelian tetap dikembalikan, tidak ada rollback', async () => {
    log.logging.audit.mockRejectedValueOnce(new Error('audit down'));
    const out = await createPackagePurchase(input([{ packageItemId: ITEM1, date: '2026-12-10', startTime: '09:00' }]), NOW);
    expect(out).toEqual({ purchaseId: purchaseRow.id });
    expect(log.logging.error).toHaveBeenCalledTimes(1);
    expect(appts.cancelPackageAppointment).not.toHaveBeenCalled();
    expect(repo.cancelPendingPurchase).not.toHaveBeenCalled();
  });

  it('paket tidak publik, klinik lain, atau layanan nonaktif: 404', async () => {
    pkgRepo.findPackageRow.mockResolvedValueOnce(pkgRow({ isPublic: false }));
    await expect(createPackagePurchase(input([]), NOW)).rejects.toMatchObject({ _tag: 'not_found', code: 'package_not_found' });
    pkgRepo.findPackageRow.mockResolvedValueOnce(pkgRow({ clinicId: 5n }));
    await expect(createPackagePurchase(input([]), NOW)).rejects.toMatchObject({ _tag: 'not_found' });
    services.findMappingsByIds.mockResolvedValueOnce([mapping(501, 3001, 'Tes', '300000'), { ...mapping(502, 3002, 'K', '425000'), isActive: false }]);
    await expect(createPackagePurchase(input([]), NOW)).rejects.toMatchObject({ _tag: 'not_found' });
  });
});

describe('token janji temu per sesi awal (spec 2026-12-18 §5b)', () => {
  const rowWith = (origins: Array<[bigint, string]>) => ({
    ...purchaseRow,
    items: [{ ...purchaseRow.items[0], sessions: origins.map(([appointmentId, origin]) => ({ appointmentId, origin, status: 'scheduled' })) }],
  });

  it('tiap sesi checkout membawa appointmentToken; replay memberi token yang sama', async () => {
    repo.findPurchase.mockResolvedValue(rowWith([[950n, 'checkout'], [951n, 'checkout']]));
    view.purchaseView.mockResolvedValue({
      id: purchaseRow.id, status: 'pending_payment', items: [],
      sessions: [
        { appointmentId: 950, purchaseItemId: 'it1', status: 'scheduled' },
        { appointmentId: 951, purchaseItemId: 'it2', status: 'scheduled' },
      ],
    });
    const a = (await purchaseCreatedView(purchaseRow.id, NOW))!;
    expect(a.sessions.map((s) => [s.appointmentId, verifyAppointmentIdToken(s.appointmentToken!)])).toEqual([[950, 950], [951, 951]]);
    expect(a.sessions[0]).toMatchObject({ purchaseItemId: 'it1', appointmentToken: signAppointmentToken(950) });
    const b = (await purchaseCreatedView(purchaseRow.id, NOW))!;
    expect(b.sessions.map((s) => s.appointmentToken)).toEqual(a.sessions.map((s) => s.appointmentToken));
  });

  it('replay terlambat: sesi dari tautan atau staf tidak mendapat token, dan origin tidak ikut keluar', async () => {
    repo.findPurchase.mockResolvedValue(rowWith([[950n, 'checkout'], [951n, 'link'], [952n, 'staff']]));
    view.purchaseView.mockResolvedValue({
      id: purchaseRow.id, status: 'active', items: [],
      sessions: [950, 951, 952].map((appointmentId) => ({ appointmentId, status: 'scheduled' })),
    });
    const out = (await purchaseCreatedView(purchaseRow.id, NOW))!;
    expect(out.sessions).toEqual([
      { appointmentId: 950, status: 'scheduled', appointmentToken: signAppointmentToken(950) },
      { appointmentId: 951, status: 'scheduled' },
      { appointmentId: 952, status: 'scheduled' },
    ]);
  });
});
