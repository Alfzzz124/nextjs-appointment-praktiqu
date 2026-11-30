/**
 * GET /api/v1/service-categories — which clinics' own types each role sees.
 * Built-in types are always included; the repository decides that from the clinic list.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

const auth = vi.hoisted(() => ({ actor: { id: 'actor-1', role: 'CLINIC_ADMIN' } as Record<string, unknown> }));
vi.mock('@/lib/auth', () => ({
  withAuth: (handler: any) => (req: any, ctx?: any) => handler(req, { actor: auth.actor, params: ctx?.params ?? {} }),
}));

const repo = vi.hoisted(() => ({ listServiceTypesForClinics: vi.fn() }));
vi.mock('@/repositories/wp/static-data.repo', () => repo);

const kc = vi.hoisted(() => ({ resolveKcActor: vi.fn(), listPracticeClinics: vi.fn() }));
vi.mock('@/services/billing/kc-actor', () => kc);

import { KcError } from '@/lib/kc-response';
import { GET } from '@/app/api/v1/service-categories/route';

const get = (qs = '') => GET(new NextRequest(`http://localhost/api/v1/service-categories${qs}`), {} as any);

beforeEach(() => {
  repo.listServiceTypesForClinics.mockReset();
  kc.resolveKcActor.mockReset();
  kc.listPracticeClinics.mockReset();
  repo.listServiceTypesForClinics.mockResolvedValue([
    { id: 7n, label: 'Psychology Services', value: 'psychology_services', clinicId: null },
    { id: 40n, label: 'Sesi Keluarga', value: 'sesi_keluarga', clinicId: 3n },
  ]);
});

describe('GET /api/v1/service-categories', () => {
  it('returns each row with the clinic it belongs to, null for built-in', async () => {
    auth.actor = { id: 'a', role: 'SUPER_ADMIN' };
    const res = await get();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      categories: [
        { id: 7, label: 'Psychology Services', value: 'psychology_services', clinicId: null },
        { id: 40, label: 'Sesi Keluarga', value: 'sesi_keluarga', clinicId: 3 },
      ],
    });
  });

  it('super admin sees every type, or one clinic\'s with ?clinicId=', async () => {
    auth.actor = { id: 'a', role: 'SUPER_ADMIN' };
    await get();
    expect(repo.listServiceTypesForClinics).toHaveBeenLastCalledWith('all');
    await get('?clinicId=5');
    expect(repo.listServiceTypesForClinics).toHaveBeenLastCalledWith([5n]);
  });

  it('clinic admin is pinned to their clinic whatever the query says', async () => {
    auth.actor = { id: 'a', role: 'CLINIC_ADMIN' };
    kc.resolveKcActor.mockResolvedValue({ wpUserId: 24n, clinicId: 3n });
    await get('?clinicId=9');
    expect(repo.listServiceTypesForClinics).toHaveBeenLastCalledWith([3n]);
  });

  it('a psychologist sees the types of every clinic they practise at, or one of them', async () => {
    auth.actor = { id: 'a', role: 'PROFESSIONAL' };
    kc.resolveKcActor.mockResolvedValue({ wpUserId: 34n, clinicId: 3n });
    kc.listPracticeClinics.mockResolvedValue([
      { id: 3, name: 'A' },
      { id: 43, name: 'B' },
    ]);

    await get();
    expect(repo.listServiceTypesForClinics).toHaveBeenLastCalledWith([3n, 43n]);
    await get('?clinicId=43');
    expect(repo.listServiceTypesForClinics).toHaveBeenLastCalledWith([43n]);
    // Not theirs: built-in only, never the other clinic's.
    await get('?clinicId=9');
    expect(repo.listServiceTypesForClinics).toHaveBeenLastCalledWith([]);
  });

  it('a client, or an account with no WordPress link, gets built-in types only', async () => {
    auth.actor = { id: 'a', role: 'CLIENT' };
    await get();
    expect(repo.listServiceTypesForClinics).toHaveBeenLastCalledWith([]);

    auth.actor = { id: 'a', role: 'CLINIC_ADMIN' };
    kc.resolveKcActor.mockRejectedValue(new KcError('User is not linked to a WordPress account', 403));
    const res = await get();
    expect(res.status).toBe(200);
    expect(repo.listServiceTypesForClinics).toHaveBeenLastCalledWith([]);
  });

  it('refuses a clinicId that is not a positive integer', async () => {
    auth.actor = { id: 'a', role: 'SUPER_ADMIN' };
    const res = await get('?clinicId=abc');
    expect(res.status).toBe(422);
    expect(repo.listServiceTypesForClinics).not.toHaveBeenCalled();
  });
});
