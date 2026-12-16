/**
 * PATCH /api/v1/professionals/{id}: the signature lands on medical documents, so only a
 * SUPER_ADMIN or the professional themselves may write it. A clinic admin who may edit
 * the rest of the profile gets 403 and nothing is written.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const auth = vi.hoisted(() => ({ actor: { id: 'a1', role: 'CLINIC_ADMIN', practiceId: null } as { id: string; role: string; practiceId: null } }));
const scope = vi.hoisted(() => ({ value: { isSelf: false, sharesClinic: true } as { isSelf: boolean; sharesClinic: boolean } }));
const updateProfessional = vi.hoisted(() => vi.fn());

vi.mock('@/lib/auth', async (orig) => ({
  ...(await orig<typeof import('@/lib/auth')>()),
  withAuth: (h: any) => (req: any, ctx?: any) => h(req, { actor: auth.actor, params: ctx?.params ?? {} }),
}));
vi.mock('@/services/professional/route-scope', async (orig) => ({
  ...(await orig<typeof import('@/services/professional/route-scope')>()),
  scopeFor: vi.fn(async () => ({ kc: {}, ...scope.value })),
}));
vi.mock('@/services/professional/professional.service', async (orig) => ({
  ...(await orig<typeof import('@/services/professional/professional.service')>()),
  updateProfessional,
}));

const { PATCH } = await import('@/app/api/v1/professionals/[id]/route');

async function patch(body: unknown) {
  const res = await PATCH(
    new NextRequest('http://x/api/v1/professionals/1070', { method: 'PATCH', body: JSON.stringify(body) }),
    { params: { id: '1070' } },
  );
  return res.status;
}

beforeEach(() => {
  vi.clearAllMocks();
  updateProfessional.mockResolvedValue({ id: 1070 });
});

describe('PATCH /professionals/{id} — signature', () => {
  it('a CLINIC_ADMIN sharing the clinic gets 403 and nothing is written', async () => {
    auth.actor = { id: 'a1', role: 'CLINIC_ADMIN', practiceId: null };
    scope.value = { isSelf: false, sharesClinic: true };
    expect(await patch({ signature: 'data:image/png;base64,AAAA' })).toBe(403);
    expect(await patch({ city: 'Bandung', signature: '' })).toBe(403);
    expect(updateProfessional).not.toHaveBeenCalled();
  });

  it('a CLINIC_ADMIN may still edit the other fields', async () => {
    auth.actor = { id: 'a1', role: 'CLINIC_ADMIN', practiceId: null };
    scope.value = { isSelf: false, sharesClinic: true };
    expect(await patch({ city: 'Bandung' })).toBe(200);
    expect(updateProfessional).toHaveBeenCalledTimes(1);
  });

  it('SUPER_ADMIN may write the signature', async () => {
    auth.actor = { id: 's1', role: 'SUPER_ADMIN', practiceId: null };
    scope.value = { isSelf: false, sharesClinic: false };
    expect(await patch({ signature: '' })).toBe(200);
    expect(updateProfessional).toHaveBeenCalledTimes(1);
  });

  it('the professional themselves may write the signature', async () => {
    auth.actor = { id: 'p1', role: 'PROFESSIONAL', practiceId: null };
    scope.value = { isSelf: true, sharesClinic: false };
    expect(await patch({ signature: '' })).toBe(200);
    expect(updateProfessional).toHaveBeenCalledTimes(1);
  });
});
