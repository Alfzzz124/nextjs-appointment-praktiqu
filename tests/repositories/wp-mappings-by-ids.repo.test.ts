// tests/repositories/wp-mappings-by-ids.repo.test.ts
/**
 * Beberapa mapping sekaligus, dalam dua kueri, bukan satu per item paket.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const db = vi.hoisted(() => ({
  kcServiceDoctorMapping: { findMany: vi.fn() },
  kcService: { findMany: vi.fn() },
}));
vi.mock('@/lib/db', () => ({ prisma: db }));

import { findMappingsByIds } from '@/repositories/wp/services.repo';

const mapping = (over: Record<string, unknown> = {}) => ({
  id: 501n, serviceId: 101n, doctorId: 34n, clinicId: 4n, charges: '425000', duration: 60,
  isPublic: 1, status: 1, telemedService: 'no', serviceNameAlias: null, extra: null, ...over,
});

beforeEach(() => {
  db.kcServiceDoctorMapping.findMany.mockReset();
  db.kcService.findMany.mockReset();
  db.kcService.findMany.mockResolvedValue([{ id: 101n, name: 'Konseling Individu', type: 'konseling', category: null }]);
});

describe('findMappingsByIds', () => {
  it('kosong tanpa kueri', async () => {
    expect(await findMappingsByIds([])).toEqual([]);
    expect(db.kcServiceDoctorMapping.findMany).not.toHaveBeenCalled();
  });

  it('satu kueri mapping berdasarkan id, nama dari katalog', async () => {
    db.kcServiceDoctorMapping.findMany.mockResolvedValue([mapping(), mapping({ id: 502n, status: 0 })]);
    const rows = await findMappingsByIds([501n, 502n]);
    expect(db.kcServiceDoctorMapping.findMany).toHaveBeenCalledTimes(1);
    expect(db.kcServiceDoctorMapping.findMany.mock.calls[0][0].where).toEqual({ id: { in: [501n, 502n] } });
    expect(rows.map((r) => [r.id, r.name, r.isActive])).toEqual([
      [501n, 'Konseling Individu', true],
      [502n, 'Konseling Individu', false],
    ]);
  });

  it('mapping yatim (katalog hilang) dilewati', async () => {
    db.kcServiceDoctorMapping.findMany.mockResolvedValue([mapping({ serviceId: 999n })]);
    expect(await findMappingsByIds([501n])).toEqual([]);
  });
});
