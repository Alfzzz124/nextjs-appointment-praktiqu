// tests/unit/packages/validation.test.ts
/**
 * Bentuk permintaan /api/v1/service-packages.
 *
 * Spec: docs/superpowers/specs/2026-12-08-paket-sesi-design.md §2
 */
import { describe, expect, it } from 'vitest';
import {
  createPackageSchema,
  updatePackageSchema,
  listPackagesQuerySchema,
  packageIdSchema,
} from '@/services/packages/validation';
import { toFieldErrors } from '@/services/service-catalog/validation';

const valid = {
  name: 'Paket Terapi 4 Sesi',
  doctorId: 34,
  items: [{ mappingId: 501, quantity: 1 }, { mappingId: 502, quantity: 3 }],
  price: 1500000,
};

const errorsOf = (schema: typeof createPackageSchema | typeof updatePackageSchema, input: unknown) => {
  const r = schema.safeParse(input);
  expect(r.success).toBe(false);
  return toFieldErrors((r as { error: import('zod').ZodError }).error);
};

describe('createPackageSchema', () => {
  it('menerima paket sah dan mengisi bawaan', () => {
    const r = createPackageSchema.parse(valid);
    expect(r).toMatchObject({ isActive: true, isPublic: true, name: 'Paket Terapi 4 Sesi' });
    expect(r.validityDays).toBeUndefined();
  });

  it('merapatkan spasi di nama', () => {
    expect(createPackageSchema.parse({ ...valid, name: '  Paket   Terapi  ' }).name).toBe('Paket Terapi');
  });

  it('nama terlalu pendek ditolak dengan pesan Indonesia', () => {
    expect(errorsOf(createPackageSchema, { ...valid, name: 'P' })).toEqual({ name: ['Nama paket 2–150 karakter'] });
  });

  it('tanpa item ditolak', () => {
    expect(errorsOf(createPackageSchema, { ...valid, items: [] })).toEqual({ items: ['Paket harus berisi minimal satu layanan'] });
  });

  it('lebih dari 10 item ditolak', () => {
    const items = Array.from({ length: 11 }, (_, i) => ({ mappingId: 600 + i, quantity: 1 }));
    expect(errorsOf(createPackageSchema, { ...valid, items })).toEqual({ items: ['Paket berisi paling banyak 10 layanan'] });
  });

  it('jumlah sesi per item 1–20', () => {
    expect(errorsOf(createPackageSchema, { ...valid, items: [{ mappingId: 501, quantity: 0 }] })).toEqual({
      'items.0.quantity': ['Jumlah sesi per layanan 1–20'],
    });
  });

  it('total sesi lebih dari 20 ditolak', () => {
    const items = [{ mappingId: 501, quantity: 15 }, { mappingId: 502, quantity: 6 }];
    expect(errorsOf(createPackageSchema, { ...valid, items })).toEqual({ items: ['Total sesi dalam satu paket paling banyak 20'] });
  });

  it('layanan yang sama dua kali ditolak', () => {
    const items = [{ mappingId: 501, quantity: 1 }, { mappingId: 501, quantity: 2 }];
    expect(errorsOf(createPackageSchema, { ...valid, items })).toEqual({
      'items.1.mappingId': ['Layanan ini sudah ada di paket. Naikkan jumlah sesinya saja'],
    });
  });

  it('harga wajib, dan price atau priceUsd — bukan keduanya', () => {
    const { price: _p, ...tanpaHarga } = valid;
    expect(errorsOf(createPackageSchema, tanpaHarga)).toEqual({ price: ['Harga paket wajib diisi'] });
    expect(errorsOf(createPackageSchema, { ...valid, priceUsd: '90.00' })).toEqual({
      priceUsd: ['Kirim harga rupiah atau harga dolar, bukan keduanya'],
    });
  });

  it('priceUsd berformat polos', () => {
    const { price: _p, ...tanpaHarga } = valid;
    expect(createPackageSchema.parse({ ...tanpaHarga, priceUsd: '90.5' }).priceUsd).toBe('90.5');
    expect(errorsOf(createPackageSchema, { ...tanpaHarga, priceUsd: '1e3' })).toEqual({
      priceUsd: ['Harga dolar maksimal 2 angka di belakang koma, mis. 90 atau 90.50'],
    });
  });

  it('masa berlaku 1–730 hari atau null', () => {
    expect(createPackageSchema.parse({ ...valid, validityDays: null }).validityDays).toBeNull();
    expect(createPackageSchema.parse({ ...valid, validityDays: 90 }).validityDays).toBe(90);
    expect(errorsOf(createPackageSchema, { ...valid, validityDays: 731 })).toEqual({ validityDays: ['Masa berlaku 1–730 hari'] });
  });

  it('keterangan memakai aturan keterangan program', () => {
    const kata = Array.from({ length: 201 }, () => 'kata').join(' ');
    expect(errorsOf(createPackageSchema, { ...valid, description: kata })).toEqual({
      description: ['Keterangan program maksimal 200 kata'],
    });
  });

  it('kunci yang tidak dikenal dibuang', () => {
    expect(createPackageSchema.parse({ ...valid, maxClients: 3 })).not.toHaveProperty('maxClients');
  });
});

describe('updatePackageSchema', () => {
  it('semua opsional, tapi minimal satu field', () => {
    expect(updatePackageSchema.safeParse({ isActive: false }).success).toBe(true);
    expect(updatePackageSchema.safeParse({}).success).toBe(false);
  });

  it('doctorId dan clinicId tidak bisa diubah (dibuang)', () => {
    const r = updatePackageSchema.parse({ name: 'Baru', doctorId: 9, clinicId: 9 });
    expect(r).toEqual({ name: 'Baru' });
  });

  it('price dan priceUsd sekaligus ditolak', () => {
    expect(errorsOf(updatePackageSchema, { price: 1, priceUsd: '1.00' })).toEqual({
      priceUsd: ['Kirim harga rupiah atau harga dolar, bukan keduanya'],
    });
  });
});

describe('listPackagesQuerySchema dan packageIdSchema', () => {
  it('membaca angka dari query string dan includeInactive literal', () => {
    expect(listPackagesQuerySchema.parse({ clinicId: '4', doctorId: '34', includeInactive: 'false' })).toEqual({
      clinicId: 4, doctorId: 34, includeInactive: false,
    });
  });

  it('id paket hanya huruf kecil dan angka', () => {
    expect(packageIdSchema.safeParse('ckx1a2b3c4d5e6f7g8h9i0j1').success).toBe(true);
    expect(packageIdSchema.safeParse('../etc').success).toBe(false);
  });
});
