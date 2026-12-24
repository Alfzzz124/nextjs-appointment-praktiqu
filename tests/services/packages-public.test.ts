// tests/services/packages-public.test.ts
/**
 * Paket di halaman booking, dan pemeriksa slot sesi paket.
 * Spec: docs/superpowers/specs/2026-12-08-paket-sesi-design.md §3
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Prisma } from '@prisma/client';
import { notInternational, type ClinicPaymentSettings } from '@/services/payments/intl-pricing';

const pkgRepo = vi.hoisted(() => ({ listPackageRows: vi.fn(), findPackageRow: vi.fn() }));
vi.mock('@/repositories/packages.repo', async (orig) => ({ ...(await orig<typeof import('@/repositories/packages.repo')>()), ...pkgRepo }));
const services = vi.hoisted(() => ({ findMappingsByIds: vi.fn() }));
vi.mock('@/repositories/wp/services.repo', async (orig) => ({ ...(await orig<typeof import('@/repositories/wp/services.repo')>()), ...services }));
const doctors = vi.hoisted(() => ({ findDoctorById: vi.fn() }));
vi.mock('@/repositories/wp/doctors.repo', async (orig) => ({ ...(await orig<typeof import('@/repositories/wp/doctors.repo')>()), ...doctors }));
const pay = vi.hoisted(() => ({ resolveClinicPaymentManyForDisplay: vi.fn(), resolveClinicPayment: vi.fn() }));
vi.mock('@/services/payments/clinic-payment.service', async (orig) => ({ ...(await orig<typeof import('@/services/payments/clinic-payment.service')>()), ...pay }));
const avail = vi.hoisted(() => ({ generateSlots: vi.fn() }));
vi.mock('@/services/professional/availability.service', async (orig) => ({ ...(await orig<typeof import('@/services/professional/availability.service')>()), ...avail }));
const google = vi.hoisted(() => ({ googleBusyForRange: vi.fn() }));
vi.mock('@/services/integrations/google-busy.service', () => google);
const catalog = vi.hoisted(() => ({ slotsForRange: vi.fn() }));
vi.mock('@/services/public/public-catalog.service', () => catalog);

import { listPublicPackages, slotsForPackageItem } from '@/services/packages/public.service';
import { checkPackageSlot } from '@/services/packages/slots';

const ITEM1 = 'clitem00000000000000000001';
const ITEM2 = 'clitem00000000000000000002';
const PKG = 'clpaket0000000000000000001';

const pkgRow = (over: Record<string, unknown> = {}) => ({
  id: PKG, doctorId: 34n, clinicId: 4n, name: 'Paket Terapi 4 Sesi', description: 'Empat pertemuan.',
  price: 1_500_000, priceUsd: null, validityDays: 90, isActive: true, isPublic: true, createdBy: 'u',
  createdAt: new Date('2026-12-01T00:00:00Z'), updatedAt: new Date('2026-12-01T00:00:00Z'),
  items: [
    { id: ITEM1, packageId: PKG, mappingId: 501n, quantity: 1, sortOrder: 0 },
    { id: ITEM2, packageId: PKG, mappingId: 502n, quantity: 3, sortOrder: 1 },
  ],
  _count: { purchases: 0 },
  ...over,
});
const mapping = (id: number, serviceId: number, name: string, charges: string, over: Record<string, unknown> = {}) => ({
  id: BigInt(id), serviceId: BigInt(serviceId), doctorId: 34n, clinicId: 4n, name, type: null, category: null, charges,
  durationMinutes: 60, telemedService: null, isPublic: false, isActive: true, nameAlias: null, optionOf: null, priceUsd: null, extra: null,
  ...over,
});
const intl: ClinicPaymentSettings = {
  clinicId: 4, international: true, methods: ['xendit', 'paypal', 'card'], rate: new Prisma.Decimal(16000),
  markupPercent: new Prisma.Decimal(0), fixedFeeIdr: new Prisma.Decimal(0),
  source: { fxRate: 'clinic', markupPercent: 'default', fixedFeeIdr: 'default' }, problems: [],
};

beforeEach(() => {
  vi.clearAllMocks();
  doctors.findDoctorById.mockResolvedValue({ id: 34n, status: 'ACTIVE', timezone: 'Asia/Jakarta', firstName: 'Dianda', lastName: null, displayName: 'Dianda' });
  services.findMappingsByIds.mockResolvedValue([mapping(501, 3001, 'Tes Psikologi', '300000'), mapping(502, 3002, 'Konseling Individu', '425000')]);
  pay.resolveClinicPaymentManyForDisplay.mockResolvedValue(new Map([[4, notInternational(4)]]));
  google.googleBusyForRange.mockResolvedValue({});
});

describe('listPublicPackages', () => {
  it('paket aktif dan publik, berisi layanan tidak publik pun boleh', async () => {
    pkgRepo.listPackageRows.mockResolvedValue([pkgRow()]);
    const list = await listPublicPackages(34, 4);
    expect(pkgRepo.listPackageRows).toHaveBeenCalledWith({ doctorId: 34n, clinicId: 4n, includeInactive: false });
    expect(list).toEqual([
      {
        id: PKG, clinicId: 4, name: 'Paket Terapi 4 Sesi', description: 'Empat pertemuan.', price: 1_500_000, priceUsd: null,
        normalPrice: 1_575_000, savings: 75_000, validityDays: 90, totalSessions: 4,
        items: [
          { id: ITEM1, serviceId: 3001, name: 'Tes Psikologi', durationMinutes: 60, quantity: 1 },
          { id: ITEM2, serviceId: 3002, name: 'Konseling Individu', durationMinutes: 60, quantity: 3 },
        ],
        paymentMethods: ['xendit'], usd: null,
      },
    ]);
  });
  it('paket tidak publik, atau berisi layanan nonaktif, disembunyikan', async () => {
    pkgRepo.listPackageRows.mockResolvedValue([pkgRow({ isPublic: false }), pkgRow({ id: 'clpaket0000000000000000002' })]);
    services.findMappingsByIds.mockResolvedValue([mapping(501, 3001, 'Tes', '300000'), mapping(502, 3002, 'Konseling', '425000', { isActive: false })]);
    expect(await listPublicPackages(34, 4)).toEqual([]);
  });
  it('psikolog tidak aktif: null (404)', async () => {
    doctors.findDoctorById.mockResolvedValue({ id: 34n, status: 'INACTIVE' });
    expect(await listPublicPackages(34, 4)).toBeNull();
  });
  it('klinik internasional, harga dolar: metode lengkap dan usd dari harga paket', async () => {
    pkgRepo.listPackageRows.mockResolvedValue([pkgRow({ priceUsd: new Prisma.Decimal('90.00') })]);
    pay.resolveClinicPaymentManyForDisplay.mockResolvedValue(new Map([[4, intl]]));
    const [p] = (await listPublicPackages(34, 4))!;
    expect(p.priceUsd).toBe('90.00');
    expect(p.paymentMethods).toEqual(['xendit', 'paypal', 'card']);
    expect(p.usd?.price).toBe('90.00');
  });
});

describe('checkPackageSlot', () => {
  const target = { doctorId: 34, clinicId: 4, serviceId: 3002, durationMinutes: 60 };
  const now = new Date('2026-12-08T03:00:00Z'); // 10:00 WIB
  const at = (date: string, startTime: string, lastDate = '2027-01-31') => ({ date, startTime, lastDate, timeZone: 'Asia/Jakarta' });

  it('terlalu dekat', async () => {
    expect(await checkPackageSlot(target, at('2026-12-08', '10:30:00'), now)).toBe('too_soon');
  });
  it('melewati masa berlaku', async () => {
    expect(await checkPackageSlot(target, at('2026-12-20', '10:00:00', '2026-12-18'), now)).toBe('beyond_validity');
  });
  it('tidak ada di slot yang tersedia', async () => {
    avail.generateSlots.mockResolvedValue([{ date: '2026-12-10', startTime: '11:00:00', endTime: '12:00:00' }]);
    expect(await checkPackageSlot(target, at('2026-12-10', '10:00:00'), now)).toBe('taken');
    expect(avail.generateSlots).toHaveBeenCalledWith(34, '2026-12-10', 3002, 4, { durationMinutes: 60 });
  });
  it('Google sibuk (tanpa cache)', async () => {
    avail.generateSlots.mockResolvedValue([{ date: '2026-12-10', startTime: '10:00:00', endTime: '11:00:00' }]);
    google.googleBusyForRange.mockResolvedValue({ '2026-12-10': [{ start: 630, end: 660 }] });
    expect(await checkPackageSlot(target, at('2026-12-10', '10:00:00'), now)).toBe('taken');
    expect(google.googleBusyForRange).toHaveBeenCalledWith(expect.objectContaining({ cache: false }));
  });
  it('lolos', async () => {
    avail.generateSlots.mockResolvedValue([{ date: '2026-12-10', startTime: '10:00:00', endTime: '11:00:00' }]);
    expect(await checkPackageSlot(target, at('2026-12-10', '10:00'), now)).toBe('ok');
  });
});

describe('slotsForPackageItem', () => {
  it('rentang dipotong di batas masa berlaku', async () => {
    pkgRepo.findPackageRow.mockResolvedValue(pkgRow({ validityDays: 10 }));
    catalog.slotsForRange.mockResolvedValue([]);
    const r = await slotsForPackageItem(PKG, ITEM2, '2026-12-08', '2026-12-21', new Date('2026-12-08T03:00:00Z'));
    expect(r).toEqual({ packageItemId: ITEM2, lastDate: '2026-12-18', days: [] });
    expect(catalog.slotsForRange).toHaveBeenCalledWith(expect.objectContaining({ clinicId: 4n, durationMinutes: 60, from: '2026-12-08', to: '2026-12-18' }));
  });
  it('item asing atau paket tidak publik: null', async () => {
    pkgRepo.findPackageRow.mockResolvedValue(pkgRow());
    expect(await slotsForPackageItem(PKG, 'clitemasing00000000000001', '2026-12-08', '2026-12-21')).toBeNull();
    pkgRepo.findPackageRow.mockResolvedValue(pkgRow({ isPublic: false }));
    expect(await slotsForPackageItem(PKG, ITEM2, '2026-12-08', '2026-12-21')).toBeNull();
  });
});
