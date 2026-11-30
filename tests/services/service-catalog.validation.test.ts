import { describe, it, expect } from 'vitest';
import { z } from 'zod';
import {
  createServiceSchema,
  updateServiceSchema,
  listServicesQuerySchema,
  toFieldErrors,
} from '@/services/service-catalog/validation';

const valid = {
  name: 'Konseling Individu',
  categoryId: 7,
  price: 250000,
  duration: 60,
  doctorIds: [8100001],
};

describe('createServiceSchema', () => {
  it('accepts a minimal body and fills the defaults KiviCare uses', () => {
    const parsed = createServiceSchema.parse(valid);
    expect(parsed.telemedService).toBe('no');
    expect(parsed.status).toBe(1);
    expect(parsed.isPublic).toBe(1);
  });

  it('trims the name and rejects an empty one', () => {
    expect(createServiceSchema.parse({ ...valid, name: '  Terapi  ' }).name).toBe('Terapi');
    expect(createServiceSchema.safeParse({ ...valid, name: '   ' }).success).toBe(false);
  });

  it('holds KiviCare duration bounds of 1..1440 minutes', () => {
    expect(createServiceSchema.safeParse({ ...valid, duration: 1 }).success).toBe(true);
    expect(createServiceSchema.safeParse({ ...valid, duration: 1440 }).success).toBe(true);
    expect(createServiceSchema.safeParse({ ...valid, duration: 0 }).success).toBe(false);
    expect(createServiceSchema.safeParse({ ...valid, duration: 1441 }).success).toBe(false);
    expect(createServiceSchema.safeParse({ ...valid, duration: 30.5 }).success).toBe(false);
  });

  it('requires at least one doctor', () => {
    expect(createServiceSchema.safeParse({ ...valid, doctorIds: [] }).success).toBe(false);
  });

  it('rejects a negative price but allows a free service', () => {
    expect(createServiceSchema.safeParse({ ...valid, price: 0 }).success).toBe(true);
    expect(createServiceSchema.safeParse({ ...valid, price: -1 }).success).toBe(false);
  });

  it('constrains the flags to what the columns hold', () => {
    expect(createServiceSchema.safeParse({ ...valid, telemedService: 'maybe' }).success).toBe(false);
    expect(createServiceSchema.safeParse({ ...valid, status: 2 }).success).toBe(false);
    expect(createServiceSchema.safeParse({ ...valid, isPublic: 2 }).success).toBe(false);
  });

  it('rejects maxClients rather than accepting a field the server would drop', () => {
    const parsed = createServiceSchema.parse({ ...valid, maxClients: 4 } as any);
    expect('maxClients' in parsed).toBe(false);
  });
});

describe('updateServiceSchema', () => {
  it('accepts a single field', () => {
    expect(updateServiceSchema.safeParse({ price: 300000 }).success).toBe(true);
  });

  it('rejects an empty patch', () => {
    expect(updateServiceSchema.safeParse({}).success).toBe(false);
  });

  it('does not accept doctorIds or clinicId — moving a service means delete and recreate', () => {
    const parsed = updateServiceSchema.parse({ price: 1, doctorIds: [1], clinicId: 3 } as any);
    expect('doctorIds' in parsed).toBe(false);
    expect('clinicId' in parsed).toBe(false);
  });
});

describe('listServicesQuerySchema', () => {
  it('defaults the pagination', () => {
    const q = listServicesQuerySchema.parse({});
    expect(q).toMatchObject({ page: 1, perPage: 20 });
  });

  it('coerces numeric strings from the query string', () => {
    const q = listServicesQuerySchema.parse({ page: '2', perPage: '50', clinicId: '3' });
    expect(q).toMatchObject({ page: 2, perPage: 50, clinicId: 3 });
  });

  it('reads includeInactive=false as false, which z.coerce.boolean would not', () => {
    expect(listServicesQuerySchema.parse({ includeInactive: 'false' }).includeInactive).toBe(false);
    expect(listServicesQuerySchema.parse({ includeInactive: 'true' }).includeInactive).toBe(true);
    expect(listServicesQuerySchema.parse({}).includeInactive).toBeUndefined();
  });

  it('caps perPage at 100', () => {
    expect(listServicesQuerySchema.safeParse({ perPage: '500' }).success).toBe(false);
  });
});

describe('toFieldErrors', () => {
  it('groups zod issues by field path', () => {
    const result = createServiceSchema.safeParse({ ...valid, duration: 0, name: '' });
    expect(result.success).toBe(false);
    const fields = toFieldErrors((result as z.SafeParseError<unknown>).error);
    expect(Object.keys(fields).sort()).toEqual(['duration', 'name']);
    expect(fields.duration[0]).toMatch(/1/);
  });
});

describe('updateServiceSchema.durationOptions', () => {
  it('accepts new and existing options', () => {
    const r = updateServiceSchema.safeParse({
      durationOptions: [{ duration: 90, price: 600000 }, { id: 12, duration: 120, price: 800000 }],
    });
    expect(r.success).toBe(true);
    expect(r.success && r.data.durationOptions).toEqual([
      { duration: 90, price: 600000 },
      { id: 12, duration: 120, price: 800000 },
    ]);
  });

  it('an empty list is a valid update on its own: it removes every option', () => {
    expect(updateServiceSchema.safeParse({ durationOptions: [] }).success).toBe(true);
  });

  it('applies the service duration bounds to each option', () => {
    const r = updateServiceSchema.safeParse({ durationOptions: [{ duration: 0, price: 1 }] });
    expect(r.success).toBe(false);
    expect(!r.success && r.error.issues[0].path).toEqual(['durationOptions', 0, 'duration']);
  });

  it('refuses a negative price', () => {
    expect(updateServiceSchema.safeParse({ durationOptions: [{ duration: 90, price: -1 }] }).success).toBe(false);
  });

  it('drops unknown keys inside an option instead of storing them', () => {
    const r = updateServiceSchema.safeParse({ durationOptions: [{ duration: 90, price: 1, name: 'x' }] });
    expect(r.success && r.data.durationOptions).toEqual([{ duration: 90, price: 1 }]);
  });
});

describe('updateServiceSchema durationOptions bound', () => {
  const opt = { duration: 90, price: 300000 };
  it('accepts 50 items and rejects 51', () => {
    expect(updateServiceSchema.safeParse({ durationOptions: Array(50).fill(opt) }).success).toBe(true);
    expect(updateServiceSchema.safeParse({ durationOptions: Array(51).fill(opt) }).success).toBe(false);
  });
});

describe('categoryName — a typed service type', () => {
  const { categoryId: _picked, ...noCategory } = valid;

  it('is accepted instead of categoryId, with runs of spaces collapsed', () => {
    const r = createServiceSchema.safeParse({ ...noCategory, categoryName: '  Sesi   Online  Keluarga ' });
    expect(r.success).toBe(true);
    if (r.success) expect(r.data.categoryName).toBe('Sesi Online Keluarga');
  });

  it('is refused together with categoryId', () => {
    const r = createServiceSchema.safeParse({ ...valid, categoryName: 'Sesi Online' });
    expect(r.success).toBe(false);
    if (!r.success) expect(toFieldErrors(r.error).categoryName).toEqual(['Send categoryId or categoryName, not both']);
  });

  it('a create needs one of the two', () => {
    const r = createServiceSchema.safeParse(noCategory);
    expect(r.success).toBe(false);
    if (!r.success) expect(toFieldErrors(r.error).categoryId).toEqual(['Pick a service type or type a new one']);
  });

  it('must be 2 to 100 characters after trimming', () => {
    expect(createServiceSchema.safeParse({ ...noCategory, categoryName: '   a  ' }).success).toBe(false);
    expect(createServiceSchema.safeParse({ ...noCategory, categoryName: 'x'.repeat(101) }).success).toBe(false);
    expect(createServiceSchema.safeParse({ ...noCategory, categoryName: 'x'.repeat(100) }).success).toBe(true);
  });

  it('an update may send it alone, but not with categoryId', () => {
    expect(updateServiceSchema.safeParse({ categoryName: 'Sesi Online' }).success).toBe(true);
    expect(updateServiceSchema.safeParse({ categoryId: 7, categoryName: 'Sesi Online' }).success).toBe(false);
  });
});
