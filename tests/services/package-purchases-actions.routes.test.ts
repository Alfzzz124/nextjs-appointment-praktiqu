/**
 * Rute aksi staf Paket Klien: kirim ulang tautan, batal (Task 8), refund selesai (Task 9), kuota klien
 * (Task 10). JWT asli; service dan cakupan dipalsukan. Spec 2026-12-18 §2.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ServiceScope } from '@/services/service-catalog/scope';
import { ConfirmationEmailFailedError, ResendRateLimitedError } from '@/services/packages/errors';
import { callRoute, type Role } from '../helpers/staff-request';

vi.mock('@/services/service-catalog/scope', async (orig) => ({
  ...(await orig<typeof import('@/services/service-catalog/scope')>()),
  scopeForRequest: vi.fn(),
}));
const svc = vi.hoisted(() => ({ resendPurchaseLink: vi.fn(), markPurchaseRefunded: vi.fn(), packageQuotaForClient: vi.fn() }));
vi.mock('@/services/packages/staff.service', () => svc);

import { scopeForRequest } from '@/services/service-catalog/scope';
import * as resend from '@/app/api/v1/package-purchases/[id]/resend-link/route';

const PUR = 'clpembelian000000000000001';
const SCOPE: ServiceScope = { clinicId: 4n, doctorId: null, empty: false };

function actionCall(handler: unknown, role: Role | null, opts: { action: string; body?: unknown; id?: string }) {
  const id = opts.id ?? PUR;
  return callRoute(handler, { method: 'POST', path: `/api/v1/package-purchases/${id}/${opts.action}`, role, body: opts.body, params: { id } });
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(scopeForRequest).mockResolvedValue({ scope: SCOPE });
});

describe('POST …/resend-link', () => {
  it('tanpa Authorization: 401', async () => {
    expect((await actionCall(resend.POST, null, { action: 'resend-link' })).status).toBe(401);
    expect(svc.resendPurchaseLink).not.toHaveBeenCalled();
  });

  it.each<Role>(['SUPER_ADMIN', 'CLINIC_ADMIN', 'RECEPTIONIST', 'PROFESSIONAL'])('%s: 200 { data: { sentTo } }', async (role) => {
    svc.resendPurchaseLink.mockResolvedValue({ sentTo: 'ada@contoh.test' });
    const res = await actionCall(resend.POST, role, { action: 'resend-link' });
    expect(res.status).toBe(200);
    expect(res.json).toEqual({ data: { sentTo: 'ada@contoh.test' } });
    expect(svc.resendPurchaseLink).toHaveBeenCalledWith(PUR, SCOPE, expect.objectContaining({ role }));
  });

  it('batas per jam: 429 resend_rate_limited dengan Retry-After', async () => {
    svc.resendPurchaseLink.mockRejectedValue(new ResendRateLimitedError(600));
    const res = await actionCall(resend.POST, 'CLINIC_ADMIN', { action: 'resend-link' });
    expect(res.status).toBe(429);
    expect(res.headers.get('Retry-After')).toBe('600');
    expect(res.json).toMatchObject({ code: 'resend_rate_limited', retryAfter: 600 });
  });

  it('pengirim gagal: 502 confirmation_email_failed; tidak aktif: 409 purchase_not_active', async () => {
    svc.resendPurchaseLink.mockRejectedValueOnce(new ConfirmationEmailFailedError());
    expect((await actionCall(resend.POST, 'CLINIC_ADMIN', { action: 'resend-link' })).json.code).toBe('confirmation_email_failed');
    svc.resendPurchaseLink.mockRejectedValueOnce({ _tag: 'conflict', code: 'purchase_not_active', message: 'Paket ini tidak aktif.' });
    const res = await actionCall(resend.POST, 'CLINIC_ADMIN', { action: 'resend-link' });
    expect(res.status).toBe(409);
    expect(res.json.code).toBe('purchase_not_active');
  });

  it('id bukan cuid: 400 invalid_purchase_id', async () => {
    const res = await actionCall(resend.POST, 'CLINIC_ADMIN', { action: 'resend-link', id: 'BUKAN' });
    expect(res.status).toBe(400);
    expect(res.json.code).toBe('invalid_purchase_id');
  });
});
