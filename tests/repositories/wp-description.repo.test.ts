/**
 * listServicesForDoctor membaca keterangan program dari `extra` mapping.
 *
 * Spec: docs/superpowers/specs/2026-12-07-keterangan-program-design.md §2
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const db = vi.hoisted(() => ({
  kcServiceDoctorMapping: { findMany: vi.fn() },
  kcService: { findMany: vi.fn() },
}));
vi.mock('@/lib/db', () => ({ prisma: db }));

import { listServicesForDoctor } from '@/repositories/wp/services.repo';

const mapping = (over: Record<string, unknown> = {}) => ({
  id: 501n, serviceId: 101n, doctorId: 34n, clinicId: 4n, charges: '425000', duration: 60,
  isPublic: 1, status: 1, telemedService: 'no', serviceNameAlias: null, extra: null, ...over,
});

beforeEach(() => {
  db.kcServiceDoctorMapping.findMany.mockReset();
  db.kcService.findMany.mockReset();
  db.kcService.findMany.mockResolvedValue([{ id: 101n, name: 'Konseling', type: 'konseling', category: null }]);
});

describe('listServicesForDoctor — description', () => {
  it('membaca keterangan dari extra tanpa terganggu kunci lain', async () => {
    db.kcServiceDoctorMapping.findMany.mockResolvedValue([
      mapping({ extra: '{"praktiqu_description":"Halo","product_id":3}' }),
    ]);
    const rows = await listServicesForDoctor({ doctorId: 34n });
    expect(rows[0].description).toBe('Halo');
  });

  it('null kalau tidak ada keterangan atau extra rusak', async () => {
    db.kcServiceDoctorMapping.findMany.mockResolvedValue([mapping(), mapping({ id: 502n, extra: 'catatan admin' })]);
    const rows = await listServicesForDoctor({ doctorId: 34n });
    expect(rows.map((r) => r.description)).toEqual([null, null]);
  });
});
