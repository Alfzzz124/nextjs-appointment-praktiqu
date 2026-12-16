import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const auth = vi.hoisted(() => ({ actor: { id: 's1', role: 'SUPER_ADMIN', practiceId: null } as { id: string; role: string; practiceId: null } }));
const findActiveSpecializationByLabel = vi.hoisted(() => vi.fn());
const createSpecialization = vi.hoisted(() => vi.fn());
const findInactiveSpecializationByLabel = vi.hoisted(() => vi.fn());
const reactivateSpecialization = vi.hoisted(() => vi.fn(async () => undefined));
const audit = vi.hoisted(() => vi.fn(async () => undefined));

vi.mock('@/lib/auth', async (orig) => ({
  ...(await orig<typeof import('@/lib/auth')>()),
  withAuth: (h: any) => (req: any, ctx?: any) => h(req, { actor: auth.actor, params: ctx?.params ?? {} }),
}));
vi.mock('@/repositories/wp/static-data.repo', async (orig) => ({
  ...(await orig<typeof import('@/repositories/wp/static-data.repo')>()),
  findActiveSpecializationByLabel,
  createSpecialization,
  findInactiveSpecializationByLabel,
  reactivateSpecialization,
}));
vi.mock('@/lib/logging', async (orig) => ({ ...(await orig<typeof import('@/lib/logging')>()), audit }));

const { POST } = await import('@/app/api/v1/professionals/specialties/route');
const { specialtyValueOf } = await import('@/services/professional/specialty.service');

function post(body: unknown) {
  return POST(
    new NextRequest('http://x/api/v1/professionals/specialties', {
      method: 'POST',
      body: typeof body === 'string' ? body : JSON.stringify(body),
      headers: { 'content-type': 'application/json' },
    }),
    { params: {} },
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  auth.actor = { id: 's1', role: 'SUPER_ADMIN', practiceId: null };
  findActiveSpecializationByLabel.mockResolvedValue(null);
  findInactiveSpecializationByLabel.mockResolvedValue(null);
  createSpecialization.mockImplementation(async (label: string) => ({ id: 9001n, label }));
});

describe('POST /professionals/specialties', () => {
  it('creates a new one: 201, whitespace collapsed, value a snake_case slug, audited', async () => {
    const res = await post({ label: '  Psikolog   Anak ' });
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ id: 9001, label: 'Psikolog Anak' });
    expect(findActiveSpecializationByLabel).toHaveBeenCalledWith('Psikolog Anak');
    expect(createSpecialization).toHaveBeenCalledWith('Psikolog Anak', 'psikolog_anak');
    expect(audit).toHaveBeenCalledWith('specialization.created', expect.objectContaining({ userId: 's1', resourceId: '9001' }));
  });

  it('returns the existing active one (any case) with 200 and inserts nothing', async () => {
    findActiveSpecializationByLabel.mockResolvedValue({ id: 27n, label: 'Psikolog Anak' });
    const res = await post({ label: 'psikolog anak' });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ id: 27, label: 'Psikolog Anak' });
    expect(createSpecialization).not.toHaveBeenCalled();
  });

  it('reactivates a retired one with the same label: 200, no insert, audited as a reactivation', async () => {
    findInactiveSpecializationByLabel.mockResolvedValue({ id: 31n, label: 'Psikolog Lama' });
    const res = await post({ label: 'psikolog lama' });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ id: 31, label: 'Psikolog Lama' });
    expect(reactivateSpecialization).toHaveBeenCalledWith(31n);
    expect(createSpecialization).not.toHaveBeenCalled();
    expect(audit).toHaveBeenCalledWith('specialization.reactivated', expect.objectContaining({ userId: 's1', resourceId: '31' }));
  });

  it.each([['A'], ['x'.repeat(61)], ['<b>Psikolog</b>'], [''], [42], [null]])('rejects label %j with 422 on `label`', async (label) => {
    const res = await post({ label });
    expect(res.status).toBe(422);
    expect((await res.json()).fields.label[0]).toEqual(expect.any(String));
    expect(createSpecialization).not.toHaveBeenCalled();
  });

  it('accepts exactly 2 and 60 characters', async () => {
    expect((await post({ label: 'AB' })).status).toBe(201);
    expect((await post({ label: 'y'.repeat(60) })).status).toBe(201);
  });

  it.each(['PROFESSIONAL', 'CLINIC_ADMIN', 'RECEPTIONIST'])('%s is refused', async (role) => {
    auth.actor = { id: 'x', role, practiceId: null };
    expect((await post({ label: 'Psikolog Anak' })).status).toBe(403);
    expect(findActiveSpecializationByLabel).not.toHaveBeenCalled();
  });

  it('invalid JSON is 400', async () => {
    expect((await post('{nope')).status).toBe(400);
  });
});

describe('specialtyValueOf', () => {
  it('snake_cases the label', () => {
    expect(specialtyValueOf('Psikologi Klinis & Anak')).toBe('psikologi_klinis_anak');
    expect(specialtyValueOf('Terapi Keluarga (Pasangan)')).toBe('terapi_keluarga_pasangan');
    expect(specialtyValueOf('Ψψ')).toBe('spesialisasi');
  });
});
