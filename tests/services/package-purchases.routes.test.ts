/**
 * Rute staf Paket Klien (daftar, rincian): auth, validasi query, cakupan, dan pemetaan galat.
 * JWT asli lewat tests/helpers/staff-request.ts; service dan cakupan dipalsukan.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ServiceScope } from '@/services/service-catalog/scope';
import { callRoute } from '../helpers/staff-request';

vi.mock('@/services/service-catalog/scope', async (orig) => ({
  ...(await orig<typeof import('@/services/service-catalog/scope')>()),
  scopeForRequest: vi.fn(),
}));
const svc = vi.hoisted(() => ({ listStaffPurchases: vi.fn(), getStaffPurchase: vi.fn() }));
vi.mock('@/services/packages/staff.service', () => svc);

import { scopeForRequest } from '@/services/service-catalog/scope';
import * as collection from '@/app/api/v1/package-purchases/route';
import * as item from '@/app/api/v1/package-purchases/[id]/route';

const PUR = 'clpembelian000000000000001';
const SCOPE: ServiceScope = { clinicId: 4n, doctorId: null, empty: false };
const NOT_FOUND = { _tag: 'not_found', code: 'purchase_not_found', message: 'Pembelian paket tidak ditemukan' };
const page = { data: [], pagination: { currentPage: 1, totalPages: 0, totalItems: 0, itemsPerPage: 50 } };

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(scopeForRequest).mockResolvedValue({ scope: SCOPE });
  svc.listStaffPurchases.mockResolvedValue(page);
});

describe('GET /api/v1/package-purchases', () => {
  it('tanpa Authorization: 401, cakupan dan service tidak disentuh', async () => {
    const res = await callRoute(collection.GET, { method: 'GET', path: '/api/v1/package-purchases', role: null });
    expect(res.status).toBe(401);
    expect(scopeForRequest).not.toHaveBeenCalled();
    expect(svc.listStaffPurchases).not.toHaveBeenCalled();
  });

  it('query diurai (perPage bawaan 50, q kosong diabaikan), cakupan diteruskan', async () => {
    const res = await callRoute(collection.GET, {
      method: 'GET', path: '/api/v1/package-purchases?status=active&refund=needed&q=', role: 'CLINIC_ADMIN',
    });
    expect(res.status).toBe(200);
    expect(res.json).toEqual(page);
    expect(svc.listStaffPurchases).toHaveBeenCalledWith({ status: 'active', refund: 'needed', page: 1, perPage: 50 }, SCOPE);
  });

  it.each([
    'perPage=51', 'status=lunas', 'refund=done', 'q=a', 'page=0',
    'page=1e20', 'doctorId=9007199254740993', 'patientId=1e20',
  ])('%s: 422 invalid_query', async (qs) => {
    const res = await callRoute(collection.GET, { method: 'GET', path: `/api/v1/package-purchases?${qs}`, role: 'SUPER_ADMIN' });
    expect(res.status).toBe(422);
    expect(res.json.code).toBe('invalid_query');
    expect(svc.listStaffPurchases).not.toHaveBeenCalled();
  });
});

describe('GET /api/v1/package-purchases/{id}', () => {
  it('id bukan cuid: 400 invalid_purchase_id', async () => {
    const res = await callRoute(item.GET, { method: 'GET', path: '/api/v1/package-purchases/ABC', role: 'SUPER_ADMIN', params: { id: 'ABC' } });
    expect(res.status).toBe(400);
    expect(res.json.code).toBe('invalid_purchase_id');
  });

  it('di luar cakupan: 404 purchase_not_found', async () => {
    svc.getStaffPurchase.mockRejectedValue(NOT_FOUND);
    const res = await callRoute(item.GET, { method: 'GET', path: `/api/v1/package-purchases/${PUR}`, role: 'PROFESSIONAL', params: { id: PUR } });
    expect(res.status).toBe(404);
    expect(res.json.code).toBe('purchase_not_found');
  });

  it('dalam cakupan: 200 { data }', async () => {
    svc.getStaffPurchase.mockResolvedValue({ id: PUR });
    const res = await callRoute(item.GET, { method: 'GET', path: `/api/v1/package-purchases/${PUR}`, role: 'RECEPTIONIST', params: { id: PUR } });
    expect(res.status).toBe(200);
    expect(res.json).toEqual({ data: { id: PUR } });
    expect(svc.getStaffPurchase).toHaveBeenCalledWith(PUR, SCOPE);
  });
});

describe('penerjemah galat rute staf', () => {
  const call = () =>
    callRoute(item.GET, { method: 'GET', path: `/api/v1/package-purchases/${PUR}`, role: 'SUPER_ADMIN', params: { id: PUR } });

  it.each([
    [{ _tag: 'validation', errors: { reason: ['wajib'] } }, 422, { code: 'validation_failed', detail: 'Data tidak sah', fields: { reason: ['wajib'] } }],
    [{ _tag: 'not_found' }, 404, { code: 'purchase_not_found', detail: 'Pembelian paket tidak ditemukan' }],
    [{ _tag: 'unprocessable', code: 'slot_in_past', message: 'Lewat', extra: { date: '2026-12-01' } }, 422, { code: 'slot_in_past', detail: 'Lewat', date: '2026-12-01' }],
    [{ _tag: 'conflict', code: 'purchase_not_active', message: 'Tidak aktif' }, 409, { code: 'purchase_not_active', detail: 'Tidak aktif' }],
    [{ _tag: 'forbidden', code: 'forbidden', message: 'Tidak boleh' }, 403, { code: 'forbidden', detail: 'Tidak boleh' }],
    [{ _tag: 'bad_request', code: 'invalid_json', message: 'Rusak' }, 400, { code: 'invalid_json', detail: 'Rusak' }],
  ])('%o', async (err, status, body) => {
    svc.getStaffPurchase.mockRejectedValue(err);
    const res = await call();
    expect(res.status).toBe(status);
    expect(res.json).toMatchObject(body);
  });
});
