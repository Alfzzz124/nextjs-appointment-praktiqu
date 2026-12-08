// tests/services/packages.service.test.ts
/**
 * Aturan bisnis paket sesi: cakupan, isi paket, harga, hapus.
 *
 * Spec: docs/superpowers/specs/2026-12-08-paket-sesi-design.md §2
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Prisma } from '@prisma/client';

vi.mock('@/repositories/packages.repo', () => ({
  listPackageRows: vi.fn(),
  findPackageRow: vi.fn(),
  insertPackage: vi.fn(),
  savePackage: vi.fn(),
  removePackage: vi.fn(),
}));
vi.mock('@/repositories/wp/services.repo', () => ({ findMappingsByIds: vi.fn() }));
vi.mock('@/repositories/wp/services.write', () => ({ doctorsMappedToClinic: vi.fn() }));
vi.mock('@/services/service-catalog/own-create', () => ({ resolveOwnCreateTarget: vi.fn() }));
vi.mock('@/services/payments/clinic-payment.service', () => ({ resolveClinicPayment: vi.fn() }));
vi.mock('@/lib/logging', () => ({ audit: vi.fn(), logging: { warn: vi.fn(), error: vi.fn() } }));

import * as repo from '@/repositories/packages.repo';
import { findMappingsByIds } from '@/repositories/wp/services.repo';
import { doctorsMappedToClinic } from '@/repositories/wp/services.write';
import { resolveOwnCreateTarget } from '@/services/service-catalog/own-create';
import { resolveClinicPayment } from '@/services/payments/clinic-payment.service';
import { notInternational } from '@/services/payments/intl-pricing';
import {
  createPackage,
  deletePackage,
  getPackage,
  listPackages,
  resolveCreateTarget,
  updatePackage,
} from '@/services/packages/service';

const D = 34n;
const C = 4n;
const ALL = { clinicId: null, doctorId: null, empty: false };

const mapping = (over: Record<string, unknown> = {}) => ({
  id: 501n, serviceId: 101n, doctorId: D, clinicId: C, name: 'Konseling Individu', type: 'konseling',
  category: null, charges: '425000', durationMinutes: 60, telemedService: 'no', isPublic: true, isActive: true,
  nameAlias: null, optionOf: null, priceUsd: null, extra: null, ...over,
});

const pkgRow = (over: Record<string, unknown> = {}) => ({
  id: 'pkg1', doctorId: D, clinicId: C, name: 'Paket Terapi', description: null, price: 1500000, priceUsd: null,
  validityDays: 90, isActive: true, isPublic: true, createdBy: 'u1',
  createdAt: new Date('2026-12-08T00:00:00Z'), updatedAt: new Date('2026-12-08T00:00:00Z'),
  items: [
    { id: 'it1', packageId: 'pkg1', mappingId: 500n, quantity: 1, sortOrder: 0 },
    { id: 'it2', packageId: 'pkg1', mappingId: 501n, quantity: 3, sortOrder: 1 },
  ],
  _count: { purchases: 0 },
  ...over,
});

const mappings = [
  mapping({ id: 500n, serviceId: 100n, name: 'Tes Psikologi', charges: '300000', durationMinutes: 120 }),
  mapping(),
];

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(findMappingsByIds).mockResolvedValue(mappings as never);
  vi.mocked(resolveClinicPayment).mockResolvedValue(notInternational(Number(C)));
  vi.mocked(repo.insertPackage).mockResolvedValue(pkgRow() as never);
  vi.mocked(repo.savePackage).mockResolvedValue(pkgRow() as never);
  vi.mocked(repo.findPackageRow).mockResolvedValue(pkgRow() as never);
  vi.mocked(repo.listPackageRows).mockResolvedValue([pkgRow()] as never);
});

describe('tampilan paket', () => {
  it('menghitung harga normal, hemat, total sesi, dan ketersediaan item', async () => {
    const view = (await getPackage('pkg1', ALL))!;
    expect(view).toMatchObject({
      id: 'pkg1', doctorId: 34, clinicId: 4, price: 1500000, normalPrice: 1575000, savings: 75000,
      totalSessions: 4, hasPurchases: false, normalPriceUsd: null, savingsUsd: null,
    });
    expect(view.items.map((i) => [i.mappingId, i.name, i.quantity, i.price, i.available])).toEqual([
      [500, 'Tes Psikologi', 1, 300000, true],
      [501, 'Konseling Individu', 3, 425000, true],
    ]);
  });

  it('item yang layanannya nonaktif atau hilang ditandai tidak tersedia', async () => {
    vi.mocked(findMappingsByIds).mockResolvedValue([mapping({ isActive: false })] as never);
    const view = (await getPackage('pkg1', ALL))!;
    expect(view.items.map((i) => [i.mappingId, i.name, i.available])).toEqual([
      [500, '(layanan tidak ditemukan)', false],
      [501, 'Konseling Individu', false],
    ]);
  });

  it('paket di luar cakupan tidak terlihat', async () => {
    expect(await getPackage('pkg1', { clinicId: 9n, doctorId: null, empty: false })).toBeNull();
    expect(await getPackage('pkg1', { clinicId: null, doctorId: 99n, empty: false })).toBeNull();
    expect(await getPackage('pkg1', { clinicId: null, doctorId: null, empty: true })).toBeNull();
  });

  it('list memakai klinik dari cakupan, bukan dari query', async () => {
    await listPackages({ clinicId: 99 }, { clinicId: C, doctorId: null, empty: false });
    expect(repo.listPackageRows).toHaveBeenCalledWith({ clinicId: C, doctorId: undefined, includeInactive: false });
  });

  it('list cakupan kosong tidak menyentuh repo', async () => {
    expect(await listPackages({}, { clinicId: null, doctorId: null, empty: true })).toEqual({ packages: [] });
    expect(repo.listPackageRows).not.toHaveBeenCalled();
  });
});

describe('resolveCreateTarget', () => {
  it('psikolog: dirinya sendiri, klinik dari own-create', async () => {
    vi.mocked(resolveOwnCreateTarget).mockResolvedValue({ clinicId: 4 });
    expect(await resolveCreateTarget('PROFESSIONAL', { clinicId: null, doctorId: D, empty: false }, {})).toEqual({
      target: { doctorId: D, clinicId: C },
    });
  });

  it('psikolog yang menyebut psikolog lain ditolak 403', async () => {
    const r = await resolveCreateTarget('PROFESSIONAL', { clinicId: null, doctorId: D, empty: false }, { doctorId: 99 });
    expect(r).toEqual({ error: expect.objectContaining({ _tag: 'forbidden', code: 'not_self' }) });
  });

  it('psikolog dengan beberapa klinik tanpa pilihan → 422 clinic_required', async () => {
    vi.mocked(resolveOwnCreateTarget).mockResolvedValue({ refusal: 'clinic_required' });
    const r = await resolveCreateTarget('PROFESSIONAL', { clinicId: null, doctorId: D, empty: false }, {});
    expect(r).toEqual({ error: expect.objectContaining({ _tag: 'unprocessable', code: 'clinic_required', field: 'clinicId' }) });
  });

  it('admin klinik: klinik dari cakupan, psikolog wajib dan harus praktik di sana', async () => {
    const scope = { clinicId: C, doctorId: null, empty: false };
    expect(await resolveCreateTarget('CLINIC_ADMIN', scope, {})).toEqual({
      error: expect.objectContaining({ _tag: 'unprocessable', code: 'doctor_required', field: 'doctorId' }),
    });
    vi.mocked(doctorsMappedToClinic).mockResolvedValue([]);
    expect(await resolveCreateTarget('CLINIC_ADMIN', scope, { doctorId: 34, clinicId: 99 })).toEqual({
      error: expect.objectContaining({ _tag: 'bad_request', code: 'doctor_not_in_clinic' }),
    });
    vi.mocked(doctorsMappedToClinic).mockResolvedValue([D]);
    expect(await resolveCreateTarget('CLINIC_ADMIN', scope, { doctorId: 34, clinicId: 99 })).toEqual({
      target: { doctorId: D, clinicId: C },
    });
  });

  it('super admin: klinik dan psikolog wajib', async () => {
    expect(await resolveCreateTarget('SUPER_ADMIN', ALL, { doctorId: 34 })).toEqual({
      error: expect.objectContaining({ code: 'clinic_required' }),
    });
    vi.mocked(doctorsMappedToClinic).mockResolvedValue([D]);
    expect(await resolveCreateTarget('SUPER_ADMIN', ALL, { doctorId: 34, clinicId: 4 })).toEqual({
      target: { doctorId: D, clinicId: C },
    });
  });

  it('resepsionis tidak boleh', async () => {
    expect(await resolveCreateTarget('RECEPTIONIST', { clinicId: C, doctorId: null, empty: false }, { doctorId: 34 })).toEqual({
      error: expect.objectContaining({ _tag: 'forbidden' }),
    });
  });
});

describe('createPackage', () => {
  const input = {
    name: 'Paket Terapi', items: [{ mappingId: 500, quantity: 1 }, { mappingId: 501, quantity: 3 }],
    price: 1500000, validityDays: 90, isActive: true, isPublic: true,
  };

  it('menyimpan paket dengan isi dan harga rupiah', async () => {
    await createPackage(input as never, { doctorId: D, clinicId: C }, 'u1');
    expect(repo.insertPackage).toHaveBeenCalledWith(
      {
        doctorId: D, clinicId: C, name: 'Paket Terapi', description: null, price: 1500000, priceUsd: null,
        validityDays: 90, isActive: true, isPublic: true, createdBy: 'u1',
      },
      input.items,
    );
  });

  it('keterangan kosong disimpan null, terisi disimpan apa adanya', async () => {
    await createPackage({ ...input, description: '' } as never, { doctorId: D, clinicId: C }, 'u1');
    expect(vi.mocked(repo.insertPackage).mock.calls[0][0].description).toBeNull();
    await createPackage({ ...input, description: 'Halo' } as never, { doctorId: D, clinicId: C }, 'u1');
    expect(vi.mocked(repo.insertPackage).mock.calls[1][0].description).toBe('Halo');
  });

  it('item milik psikolog lain ditolak per baris', async () => {
    vi.mocked(findMappingsByIds).mockResolvedValue([mappings[0], mapping({ doctorId: 99n })] as never);
    await expect(createPackage(input as never, { doctorId: D, clinicId: C }, 'u1')).rejects.toEqual({
      _tag: 'validation',
      errors: { 'items.1.mappingId': ['Layanan ini bukan milik psikolog dan klinik paket ini'] },
    });
    expect(repo.insertPackage).not.toHaveBeenCalled();
  });

  it('item nonaktif atau opsi durasi yang dihapus ditolak', async () => {
    vi.mocked(findMappingsByIds).mockResolvedValue([
      mapping({ id: 500n, isActive: false }),
      mapping({ optionOf: { parentId: 400n, removed: true } }),
    ] as never);
    await expect(createPackage(input as never, { doctorId: D, clinicId: C }, 'u1')).rejects.toEqual({
      _tag: 'validation',
      errors: {
        'items.0.mappingId': ['Layanan ini nonaktif. Aktifkan dulu atau pilih layanan lain'],
        'items.1.mappingId': ['Layanan ini bukan milik psikolog dan klinik paket ini'],
      },
    });
  });

  it('layanan tidak publik boleh dimasukkan', async () => {
    vi.mocked(findMappingsByIds).mockResolvedValue([mappings[0], mapping({ isPublic: false })] as never);
    await createPackage(input as never, { doctorId: D, clinicId: C }, 'u1');
    expect(repo.insertPackage).toHaveBeenCalled();
  });

  it('harga dolar di klinik bukan internasional ditolak', async () => {
    const { price: _p, ...rest } = input;
    await expect(createPackage({ ...rest, priceUsd: '90.00' } as never, { doctorId: D, clinicId: C }, 'u1')).rejects.toMatchObject({
      _tag: 'unprocessable', code: 'usd_price_not_allowed',
    });
  });
});

describe('updatePackage', () => {
  it('di luar cakupan → not_found', async () => {
    await expect(updatePackage('pkg1', { name: 'X' } as never, { clinicId: 9n, doctorId: null, empty: false }, 'u1')).rejects.toEqual({
      _tag: 'not_found',
    });
  });

  it('hanya field yang dikirim yang diubah; isi tidak disentuh kalau tidak dikirim', async () => {
    await updatePackage('pkg1', { isActive: false } as never, ALL, 'u1');
    expect(repo.savePackage).toHaveBeenCalledWith('pkg1', { isActive: false }, undefined);
    expect(findMappingsByIds).toHaveBeenCalledTimes(1); // hanya untuk tampilan hasil
  });

  it('isi baru diperiksa terhadap psikolog dan klinik paket', async () => {
    vi.mocked(findMappingsByIds).mockResolvedValueOnce([mapping({ id: 502n, clinicId: 9n })] as never);
    await expect(updatePackage('pkg1', { items: [{ mappingId: 502, quantity: 2 }] } as never, ALL, 'u1')).rejects.toMatchObject({
      _tag: 'validation',
    });
    expect(repo.savePackage).not.toHaveBeenCalled();
  });

  it('item lama yang layanannya nonaktif tidak menghalangi simpan (mis. menonaktifkan paket)', async () => {
    vi.mocked(findMappingsByIds).mockResolvedValue([mappings[0], mapping({ isActive: false })] as never);
    await updatePackage(
      'pkg1',
      { items: [{ mappingId: 500, quantity: 1 }, { mappingId: 501, quantity: 3 }], isActive: false } as never,
      ALL,
      'u1',
    );
    expect(repo.savePackage).toHaveBeenCalledTimes(1);
  });

  it('item baru yang nonaktif ditolak dengan kunci sesuai indeks barisnya', async () => {
    vi.mocked(findMappingsByIds).mockResolvedValue([
      mappings[0], mappings[1], mapping({ id: 502n, isActive: false }),
    ] as never);
    await expect(
      updatePackage(
        'pkg1',
        { items: [{ mappingId: 500, quantity: 1 }, { mappingId: 501, quantity: 3 }, { mappingId: 502, quantity: 1 }] } as never,
        ALL,
        'u1',
      ),
    ).rejects.toMatchObject({ _tag: 'validation', errors: { 'items.2.mappingId': expect.any(Array) } });
    expect(repo.savePackage).not.toHaveBeenCalled();
  });

  it('masa berlaku null mengosongkan; keterangan kosong jadi null', async () => {
    await updatePackage('pkg1', { validityDays: null, description: '' } as never, ALL, 'u1');
    expect(repo.savePackage).toHaveBeenCalledWith('pkg1', { validityDays: null, description: null }, undefined);
  });

  it('harga baru melewati aturan mata uang klinik paket', async () => {
    await updatePackage('pkg1', { price: 1400000 } as never, ALL, 'u1');
    expect(resolveClinicPayment).toHaveBeenCalledWith(4);
    expect(repo.savePackage).toHaveBeenCalledWith('pkg1', { price: 1400000, priceUsd: null }, undefined);
  });
});

describe('deletePackage', () => {
  it('paket yang sudah dibeli ditolak 409', async () => {
    vi.mocked(repo.findPackageRow).mockResolvedValue(pkgRow({ _count: { purchases: 2 } }) as never);
    await expect(deletePackage('pkg1', ALL, 'u1')).rejects.toMatchObject({ _tag: 'conflict', code: 'package_has_purchases' });
    expect(repo.removePackage).not.toHaveBeenCalled();
  });

  it('paket yang belum dibeli dihapus', async () => {
    await deletePackage('pkg1', ALL, 'u1');
    expect(repo.removePackage).toHaveBeenCalledWith('pkg1');
  });

  it('di luar cakupan → not_found', async () => {
    await expect(deletePackage('pkg1', { clinicId: null, doctorId: 99n, empty: false }, 'u1')).rejects.toEqual({ _tag: 'not_found' });
  });
});

it('Prisma.Decimal priceUsd tampil sebagai string 2 desimal', async () => {
  vi.mocked(repo.findPackageRow).mockResolvedValue(pkgRow({ priceUsd: new Prisma.Decimal('90') }) as never);
  expect((await getPackage('pkg1', ALL))!.priceUsd).toBe('90.00');
});
