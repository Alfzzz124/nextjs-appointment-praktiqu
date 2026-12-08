/**
 * Keterangan program lewat /api/v1/services: validasi, tulis, dan baca.
 *
 * Spec: docs/superpowers/specs/2026-12-07-keterangan-program-design.md §1, §2
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Prisma } from '@prisma/client';

vi.mock('@/repositories/wp/services.repo', () => ({
  listClinicServices: vi.fn(),
  findMappingById: vi.fn(),
  listOptionRowsOf: vi.fn().mockResolvedValue([]),
}));
vi.mock('@/repositories/wp/services.write', () => ({
  findCatalogueByNameAndType: vi.fn().mockResolvedValue(null),
  createCatalogue: vi.fn().mockResolvedValue(909n),
  createServiceWithMappings: vi.fn().mockResolvedValue({ serviceId: 909n, mappingIds: [777n] }),
  doctorsMappedToClinic: vi.fn(async (ids: bigint[]) => ids),
  findConflictingMapping: vi.fn().mockResolvedValue(null),
  saveServiceUpdate: vi.fn(),
  countBlockingAppointments: vi.fn().mockResolvedValue(0),
}));
vi.mock('@/repositories/wp/static-data.repo', () => ({
  findServiceTypeForClinic: vi.fn().mockResolvedValue({ id: 1n, label: 'Konseling', value: 'psychology_services' }),
}));
vi.mock('@/services/payments/clinic-payment.service', () => ({
  resolveClinicPayment: vi.fn(),
  resolveClinicPaymentManyForDisplay: vi.fn(),
}));
vi.mock('@/lib/logging', () => ({ audit: vi.fn(), logging: { warn: vi.fn(), error: vi.fn() } }));

import * as repo from '@/repositories/wp/services.repo';
import * as write from '@/repositories/wp/services.write';
import * as payments from '@/services/payments/clinic-payment.service';
import { createService, getService, updateService } from '@/services/service-catalog/service';
import { notInternational, type ClinicPaymentSettings } from '@/services/payments/intl-pricing';
import {
  createServiceSchema,
  updateServiceSchema,
  toFieldErrors,
} from '@/services/service-catalog/validation';

const validCreate = {
  name: 'Konseling Individu',
  categoryId: 1,
  price: 425000,
  duration: 60,
  doctorIds: [8100001],
};

const kata = (n: number) => Array.from({ length: n }, () => 'kata').join(' ');

describe('validasi description', () => {
  it('dinormalisasi sebelum dipakai', () => {
    const r = createServiceSchema.parse({ ...validCreate, description: '  Halo\r\n\r\n\r\nDunia  ' });
    expect(r.description).toBe('Halo\n\nDunia');
  });

  it('tepat 200 kata diterima', () => {
    expect(createServiceSchema.safeParse({ ...validCreate, description: kata(200) }).success).toBe(true);
  });

  it('201 kata ditolak dengan pesan Indonesia', () => {
    const r = createServiceSchema.safeParse({ ...validCreate, description: kata(201) });
    expect(r.success).toBe(false);
    expect(toFieldErrors(r.error!)).toEqual({ description: ['Keterangan program maksimal 200 kata'] });
  });

  it('2001 karakter tanpa spasi ditolak lewat batas karakter', () => {
    const r = updateServiceSchema.safeParse({ description: 'a'.repeat(2001) });
    expect(r.success).toBe(false);
    expect(toFieldErrors(r.error!)).toEqual({ description: ['Keterangan program maksimal 2000 karakter'] });
  });

  it('batas dihitung setelah normalisasi: spasi di ujung tidak ikut', () => {
    expect(updateServiceSchema.safeParse({ description: `${'a'.repeat(2000)}     ` }).success).toBe(true);
  });

  it('null dan string kosong sama-sama berarti hapus', () => {
    expect(updateServiceSchema.parse({ description: null }).description).toBe('');
    expect(updateServiceSchema.parse({ description: '   ' }).description).toBe('');
  });

  it('PUT yang hanya berisi description sah', () => {
    expect(updateServiceSchema.safeParse({ description: 'Halo' }).success).toBe(true);
  });

  it('tidak dikirim tetap undefined, supaya PUT lain tidak menyentuhnya', () => {
    expect(updateServiceSchema.parse({ status: 1 }).description).toBeUndefined();
  });

  it('bukan string ditolak', () => {
    expect(updateServiceSchema.safeParse({ description: 5 }).success).toBe(false);
  });
});

const CLINIC = 44;

const intl = (): ClinicPaymentSettings => ({
  clinicId: CLINIC,
  international: true,
  methods: ['xendit', 'paypal', 'card'],
  rate: new Prisma.Decimal('16500'),
  markupPercent: new Prisma.Decimal('10'),
  fixedFeeIdr: new Prisma.Decimal('0'),
  source: { fxRate: 'clinic', markupPercent: 'clinic', fixedFeeIdr: 'default' },
  problems: [],
});

const scope = { clinicId: BigInt(CLINIC), doctorId: null, empty: false };

const row = (over: Partial<Record<string, unknown>> = {}) => ({
  id: 501n,
  serviceId: 201n,
  doctorId: 8100001n,
  clinicId: BigInt(CLINIC),
  name: 'Konseling Individu',
  type: 'psychology_services',
  category: '{"id":1,"label":"Konseling","value":"psychology_services"}',
  charges: '425000',
  durationMinutes: 60,
  telemedService: 'no',
  isPublic: true,
  isActive: true,
  nameAlias: null,
  optionOf: null,
  priceUsd: null,
  extra: null,
  ...over,
});

const baseCreate = {
  name: 'Konseling Individu',
  categoryId: 1,
  duration: 60,
  doctorIds: [8100001],
  telemedService: 'no' as const,
  status: 1 as const,
  isPublic: 1 as const,
};

const created = () => (write.createServiceWithMappings as ReturnType<typeof vi.fn>).mock.calls[0][0];
const savedPatch = () => (write.saveServiceUpdate as ReturnType<typeof vi.fn>).mock.calls.at(-1)![0].parent.patch;

describe('menulis keterangan', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    (write.createServiceWithMappings as ReturnType<typeof vi.fn>).mockResolvedValue({ serviceId: 909n, mappingIds: [777n] });
    (write.findCatalogueByNameAndType as ReturnType<typeof vi.fn>).mockResolvedValue(null);
    (write.doctorsMappedToClinic as ReturnType<typeof vi.fn>).mockImplementation(async (ids: bigint[]) => ids);
    (write.findConflictingMapping as ReturnType<typeof vi.fn>).mockResolvedValue(null);
    (write.countBlockingAppointments as ReturnType<typeof vi.fn>).mockResolvedValue(0);
    (repo.listOptionRowsOf as ReturnType<typeof vi.fn>).mockResolvedValue([]);
    (payments.resolveClinicPayment as ReturnType<typeof vi.fn>).mockResolvedValue(notInternational(CLINIC));
    (payments.resolveClinicPaymentManyForDisplay as ReturnType<typeof vi.fn>).mockResolvedValue(
      new Map([[CLINIC, notInternational(CLINIC)]]),
    );
  });

  it('create menulis keterangan ke extra', async () => {
    await createService({ ...baseCreate, price: 425000, description: 'Sesi 1:1 untuk dewasa' } as never, CLINIC, 'a');
    expect(JSON.parse(created().mappings[0].extra)).toEqual({ praktiqu_description: 'Sesi 1:1 untuk dewasa' });
  });

  it('create menggabungkan dengan harga dolar di extra yang sama', async () => {
    (payments.resolveClinicPayment as ReturnType<typeof vi.fn>).mockResolvedValue(intl());
    await createService({ ...baseCreate, priceUsd: '55.00', description: 'Halo' } as never, CLINIC, 'a');
    expect(JSON.parse(created().mappings[0].extra)).toEqual({ praktiqu_price_usd: '55.00', praktiqu_description: 'Halo' });
  });

  it('create dengan keterangan kosong tidak menyentuh extra', async () => {
    await createService({ ...baseCreate, price: 425000, description: '' } as never, CLINIC, 'a');
    expect(created().mappings[0].extra).toBeUndefined();
  });

  it('create tanpa field description tidak menyentuh extra', async () => {
    await createService({ ...baseCreate, price: 425000 } as never, CLINIC, 'a');
    expect(created().mappings[0].extra).toBeUndefined();
  });

  it('update menggabungkan ke extra lama tanpa membuang kunci lain', async () => {
    (repo.findMappingById as ReturnType<typeof vi.fn>).mockResolvedValue(row({ extra: '{"product_id":12}' }));
    await updateService(501, { description: 'Halo' } as never, scope, 'a');
    expect(JSON.parse(savedPatch().extra)).toEqual({ product_id: 12, praktiqu_description: 'Halo' });
  });

  it('update menggabung SETELAH harga dolar ditulis pada PUT yang sama', async () => {
    (payments.resolveClinicPayment as ReturnType<typeof vi.fn>).mockResolvedValue(intl());
    (repo.findMappingById as ReturnType<typeof vi.fn>).mockResolvedValue(row());
    await updateService(501, { priceUsd: '55.00', description: 'Halo' } as never, scope, 'a');
    expect(JSON.parse(savedPatch().extra)).toEqual({ praktiqu_price_usd: '55.00', praktiqu_description: 'Halo' });
  });

  it('update dengan keterangan yang sama tidak menulis ulang extra', async () => {
    (repo.findMappingById as ReturnType<typeof vi.fn>).mockResolvedValue(
      row({ extra: '{"praktiqu_description":"Halo","product_id":12}' }),
    );
    await updateService(501, { description: 'Halo' } as never, scope, 'a');
    expect(savedPatch().extra).toBeUndefined();
  });

  it('string kosong menghapus keterangan dan menyisakan kunci lain', async () => {
    (repo.findMappingById as ReturnType<typeof vi.fn>).mockResolvedValue(
      row({ extra: '{"praktiqu_description":"Lama","product_id":12}' }),
    );
    await updateService(501, { description: '' } as never, scope, 'a');
    expect(JSON.parse(savedPatch().extra)).toEqual({ product_id: 12 });
  });

  it('menghapus keterangan yang memang tidak ada tidak menulis extra', async () => {
    (repo.findMappingById as ReturnType<typeof vi.fn>).mockResolvedValue(row({ extra: 'catatan admin' }));
    await updateService(501, { description: '' } as never, scope, 'a');
    expect(savedPatch().extra).toBeUndefined();
  });

  it('teks bebas warisan dipertahankan saat keterangan ditambahkan', async () => {
    (repo.findMappingById as ReturnType<typeof vi.fn>).mockResolvedValue(row({ extra: 'catatan admin' }));
    await updateService(501, { description: 'Halo' } as never, scope, 'a');
    expect(JSON.parse(savedPatch().extra)).toEqual({ praktiqu_legacy_extra: 'catatan admin', praktiqu_description: 'Halo' });
  });

  it('tidak dikirim = extra tidak disentuh', async () => {
    (repo.findMappingById as ReturnType<typeof vi.fn>).mockResolvedValue(row({ extra: '{"praktiqu_description":"Lama"}' }));
    await updateService(501, { status: 1 } as never, scope, 'a');
    expect(savedPatch().extra).toBeUndefined();
  });

  it('baris opsi durasi ditolak edit_via_parent', async () => {
    (repo.findMappingById as ReturnType<typeof vi.fn>).mockResolvedValue(
      row({ optionOf: { parentId: 500n, removed: false } }),
    );
    await expect(updateService(501, { description: 'Halo' } as never, scope, 'a')).rejects.toMatchObject({
      _tag: 'unprocessable',
      code: 'edit_via_parent',
    });
  });
});

describe('ringkasan dasbor membawa keterangan', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    (repo.listOptionRowsOf as ReturnType<typeof vi.fn>).mockResolvedValue([]);
    (payments.resolveClinicPaymentManyForDisplay as ReturnType<typeof vi.fn>).mockResolvedValue(
      new Map([[CLINIC, notInternational(CLINIC)]]),
    );
  });

  it('keterangan baris induk', async () => {
    (repo.findMappingById as ReturnType<typeof vi.fn>).mockResolvedValue(row({ extra: '{"praktiqu_description":"Halo"}' }));
    expect((await getService(501, scope))!.service.description).toBe('Halo');
  });

  it('null tanpa keterangan', async () => {
    (repo.findMappingById as ReturnType<typeof vi.fn>).mockResolvedValue(row());
    expect((await getService(501, scope))!.service.description).toBeNull();
  });

  it('baris opsi durasi selalu null', async () => {
    (repo.findMappingById as ReturnType<typeof vi.fn>).mockResolvedValue(
      row({ optionOf: { parentId: 500n, removed: false }, extra: '{"praktiqu_duration_of":500,"praktiqu_description":"x"}' }),
    );
    expect((await getService(501, scope))!.service.description).toBeNull();
  });
});
