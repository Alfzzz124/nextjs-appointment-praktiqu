/**
 * Rute aksi staf Paket Klien: kirim ulang tautan, batal (Task 8), refund selesai (Task 9), kuota klien
 * (Task 10). JWT asli; service dan cakupan dipalsukan. Spec 2026-12-18 §2.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ServiceScope } from '@/services/service-catalog/scope';
import { ConfirmationEmailFailedError, PurchaseViewFailedError, ResendRateLimitedError } from '@/services/packages/errors';
import { KcError } from '@/lib/kc-response';
import { callRoute, type Role } from '../helpers/staff-request';

vi.mock('@/services/service-catalog/scope', async (orig) => ({
  ...(await orig<typeof import('@/services/service-catalog/scope')>()),
  scopeForRequest: vi.fn(),
}));
const svc = vi.hoisted(() => ({ resendPurchaseLink: vi.fn(), markPurchaseRefunded: vi.fn(), packageQuotaForClient: vi.fn() }));
vi.mock('@/services/packages/staff.service', () => svc);
const cancelSvc = vi.hoisted(() => ({ cancelPurchaseByStaff: vi.fn() }));
vi.mock('@/services/packages/staff-cancel.service', () => cancelSvc);

import { scopeForRequest } from '@/services/service-catalog/scope';
import * as resend from '@/app/api/v1/package-purchases/[id]/resend-link/route';
import * as cancel from '@/app/api/v1/package-purchases/[id]/cancel/route';
import * as refundDone from '@/app/api/v1/package-purchases/[id]/refund-done/route';
import * as quota from '@/app/api/v1/clients/[id]/package-quota/route';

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

describe('POST …/cancel', () => {
  it.each<Role>(['PROFESSIONAL', 'RECEPTIONIST', 'CLIENT'])('%s: 403, service tidak dipanggil', async (role) => {
    const res = await actionCall(cancel.POST, role, { action: 'cancel', body: { reason: 'Klien pindah kota' } });
    expect(res.status).toBe(403);
    expect(res.json.code).toBe('forbidden');
    expect(cancelSvc.cancelPurchaseByStaff).not.toHaveBeenCalled();
  });

  it.each<Role>(['CLINIC_ADMIN', 'SUPER_ADMIN'])('%s: 200 { data, meta.failedAppointmentIds }', async (role) => {
    cancelSvc.cancelPurchaseByStaff.mockResolvedValue({ purchase: { id: PUR, status: 'cancelled' }, failedAppointmentIds: [903] });
    const res = await actionCall(cancel.POST, role, { action: 'cancel', body: { reason: '  Klien pindah kota  ' } });
    expect(res.status).toBe(200);
    expect(res.json).toEqual({ data: { id: PUR, status: 'cancelled' }, meta: { failedAppointmentIds: [903] } });
    expect(cancelSvc.cancelPurchaseByStaff).toHaveBeenCalledWith(PUR, SCOPE, expect.objectContaining({ role }), 'Klien pindah kota');
  });

  it.each([[{}], [{ reason: 'ab' }], [{ reason: 'x'.repeat(501) }], [{ reason: 'cukup panjang', extra: 1 }]])('badan %j: 422 validation_failed', async (body) => {
    const res = await actionCall(cancel.POST, 'CLINIC_ADMIN', { action: 'cancel', body });
    expect(res.status).toBe(422);
    expect(res.json.code).toBe('validation_failed');
  });

  it('bukan JSON: 400 invalid_json', async () => {
    const res = await actionCall(cancel.POST, 'CLINIC_ADMIN', { action: 'cancel', body: 'bukan json' });
    expect(res.status).toBe(400);
    expect(res.json.code).toBe('invalid_json');
  });

  it('sudah dibatalkan tapi rincian gagal dibangun: 503 purchase_view_failed yang meminta muat ulang', async () => {
    cancelSvc.cancelPurchaseByStaff.mockRejectedValue(new PurchaseViewFailedError('Pembelian SUDAH dibatalkan. Muat ulang halaman ini.'));
    const res = await actionCall(cancel.POST, 'CLINIC_ADMIN', { action: 'cancel', body: { reason: 'alasan uji' } });
    expect(res.status).toBe(503);
    expect(res.json).toMatchObject({ code: 'purchase_view_failed', detail: 'Pembelian SUDAH dibatalkan. Muat ulang halaman ini.' });
    expect(res.headers.get('Retry-After')).toBeNull();
  });

  it('admin klinik lain: 404; sudah tidak bisa dibatalkan: 409', async () => {
    cancelSvc.cancelPurchaseByStaff.mockRejectedValueOnce({ _tag: 'not_found', code: 'purchase_not_found', message: 'x' });
    expect((await actionCall(cancel.POST, 'CLINIC_ADMIN', { action: 'cancel', body: { reason: 'alasan uji' } })).status).toBe(404);
    cancelSvc.cancelPurchaseByStaff.mockRejectedValueOnce({ _tag: 'conflict', code: 'purchase_not_cancellable', message: 'x' });
    const res = await actionCall(cancel.POST, 'CLINIC_ADMIN', { action: 'cancel', body: { reason: 'alasan uji' } });
    expect(res.status).toBe(409);
    expect(res.json.code).toBe('purchase_not_cancellable');
  });
});

describe('POST …/refund-done', () => {
  it.each<Role>(['PROFESSIONAL', 'RECEPTIONIST', 'CLIENT'])('%s: 403', async (role) => {
    const res = await actionCall(refundDone.POST, role, { action: 'refund-done', body: { note: 'transfer' } });
    expect(res.status).toBe(403);
    expect(svc.markPurchaseRefunded).not.toHaveBeenCalled();
  });

  it('admin: catatan dipangkas dan diteruskan; 200 { data }', async () => {
    svc.markPurchaseRefunded.mockResolvedValue({ id: PUR, refund: { status: 'DONE' } });
    const res = await actionCall(refundDone.POST, 'CLINIC_ADMIN', { action: 'refund-done', body: { note: '  transfer BCA  ' } });
    expect(res.status).toBe(200);
    expect(res.json).toEqual({ data: { id: PUR, refund: { status: 'DONE' } } });
    expect(svc.markPurchaseRefunded).toHaveBeenCalledWith(PUR, SCOPE, expect.objectContaining({ role: 'CLINIC_ADMIN' }), 'transfer BCA');
  });

  it.each([[undefined], [{}], [{ note: '' }], [{ note: null }]])('badan %j: catatan null', async (body) => {
    svc.markPurchaseRefunded.mockResolvedValue({ id: PUR });
    const res = await actionCall(refundDone.POST, 'SUPER_ADMIN', { action: 'refund-done', body });
    expect(res.status).toBe(200);
    expect(svc.markPurchaseRefunded).toHaveBeenCalledWith(PUR, SCOPE, expect.anything(), null);
  });

  it('catatan > 500: 422; tidak perlu refund: 409 refund_not_needed', async () => {
    expect((await actionCall(refundDone.POST, 'CLINIC_ADMIN', { action: 'refund-done', body: { note: 'x'.repeat(501) } })).status).toBe(422);
    svc.markPurchaseRefunded.mockRejectedValue({ _tag: 'conflict', code: 'refund_not_needed', message: 'x' });
    const res = await actionCall(refundDone.POST, 'CLINIC_ADMIN', { action: 'refund-done', body: {} });
    expect(res.status).toBe(409);
    expect(res.json.code).toBe('refund_not_needed');
  });

  it('akun tanpa tautan WordPress (KcError): 403 forbidden', async () => {
    svc.markPurchaseRefunded.mockRejectedValue(new KcError('User is not linked to a WordPress account', 403));
    const res = await actionCall(refundDone.POST, 'CLINIC_ADMIN', { action: 'refund-done', body: {} });
    expect(res.status).toBe(403);
    expect(res.json.code).toBe('forbidden');
  });
});

describe('GET /api/v1/clients/{id}/package-quota', () => {
  const get = (role: Role | null, id: string) =>
    callRoute(quota.GET, { method: 'GET', path: `/api/v1/clients/${id}/package-quota`, role, params: { id } });

  it('tanpa Authorization: 401', async () => {
    expect((await get(null, '522')).status).toBe(401);
  });

  it('id bukan angka positif: 400 invalid_client_id', async () => {
    for (const id of ['abc', '0', '-3']) {
      const res = await get('RECEPTIONIST', id);
      expect(res.status).toBe(400);
      expect(res.json.code).toBe('invalid_client_id');
    }
    expect(svc.packageQuotaForClient).not.toHaveBeenCalled();
  });

  it.each<Role>(['RECEPTIONIST', 'PROFESSIONAL', 'CLINIC_ADMIN'])('%s: 200 { data } dengan cakupan', async (role) => {
    svc.packageQuotaForClient.mockResolvedValue([{ purchaseId: PUR }]);
    const res = await get(role, '522');
    expect(res.status).toBe(200);
    expect(res.json).toEqual({ data: [{ purchaseId: PUR }] });
    expect(svc.packageQuotaForClient).toHaveBeenCalledWith(522, SCOPE);
  });
});
