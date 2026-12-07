/**
 * Keterangan program lewat /api/v1/services: validasi, tulis, dan baca.
 *
 * Spec: docs/superpowers/specs/2026-12-07-keterangan-program-design.md §1, §2
 */
import { describe, expect, it } from 'vitest';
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
