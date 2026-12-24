// tests/payments/package-routes.test.ts
/** Rute pembayaran paket publik: pemeriksaan token (400 invalid_token) dan pemetaan error. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { signAppointmentToken } from '@/lib/public/appointment-token';
import { NextRequest } from 'next/server';

vi.mock('@/services/payments/payment.service', () => ({
  initiatePackagePayment: vi.fn(),
  checkPackagePaymentStatus: vi.fn(),
  PurchaseNotFoundError: class PurchaseNotFoundError extends Error {},
  PurchaseNotPendingError: class PurchaseNotPendingError extends Error {},
  PaymentAlreadyInitiatedError: class PaymentAlreadyInitiatedError extends Error {},
  UnknownOrderError: class UnknownOrderError extends Error {},
}));
vi.mock('@/repositories/package-purchases.repo', () => ({ findPurchase: vi.fn().mockResolvedValue(null) }));
vi.mock('@/services/packages/view', () => ({ purchaseView: vi.fn() }));

import { POST as pay } from '@/app/api/v1/public/package-purchases/[id]/payment/route';
import { GET as status } from '@/app/api/v1/public/package-purchases/[id]/payment-status/route';
import * as svc from '@/services/payments/payment.service';
import { signPackagePaymentToken } from '@/lib/public/package-token';
import { ChargeMismatchError } from '@/services/payments/payment-errors';

const A = 'clpembelian000000000000001';
const B = 'clpembelian000000000000002';
const m = (f: unknown) => f as ReturnType<typeof vi.fn>;
const post = (id: string, body: unknown) =>
  pay(new NextRequest('http://x', { method: 'POST', body: JSON.stringify(body) }), { params: { id } });
const get = (id: string, token?: string) =>
  status(new NextRequest('http://x', { headers: token === undefined ? {} : { 'x-package-token': token } }), { params: { id } });

beforeEach(() => vi.clearAllMocks());

describe('POST /public/package-purchases/{id}/payment', () => {
  it.each([
    ['token hilang', {}, 'invalid_input'],
    ['token pembelian lain', { token: signPackagePaymentToken(B) }, 'invalid_token'],
    ['token rusak', { token: 'bukan-token' }, 'invalid_token'],
  ])('%s: 400, layanan tidak dipanggil', async (_n, body, code) => {
    const res = await post(A, body);
    expect(res.status).toBe(400);
    expect(JSON.stringify(await res.json())).toContain(code);
    expect(svc.initiatePackagePayment).not.toHaveBeenCalled();
  });

  it('token sah: 201 dan id pembelian + metode diteruskan', async () => {
    m(svc.initiatePackagePayment).mockResolvedValue({ checkoutUrl: 'https://pay.test/1' });
    const res = await post(A, { token: signPackagePaymentToken(A), method: 'paypal' });
    expect(res.status).toBe(201);
    expect(svc.initiatePackagePayment).toHaveBeenCalledWith(A, 'paypal');
  });

  it('sudah dibuka atau sudah lunas: 409 payment_already_initiated', async () => {
    m(svc.initiatePackagePayment).mockRejectedValue(new (svc as never as { PaymentAlreadyInitiatedError: new () => Error }).PaymentAlreadyInitiatedError());
    const res = await post(A, { token: signPackagePaymentToken(A) });
    expect(res.status).toBe(409);
    expect(JSON.stringify(await res.json())).toContain('payment_already_initiated');
  });

  it('nominal USD tidak sesuai penawaran: 502 charge_mismatch, sama dengan jalur publik', async () => {
    m(svc.initiatePackagePayment).mockRejectedValue(new ChargeMismatchError());
    const res = await post(A, { token: signPackagePaymentToken(A), method: 'paypal' });
    expect(res.status).toBe(502);
    expect(JSON.stringify(await res.json())).toContain('charge_mismatch');
  });
});

describe('GET /public/package-purchases/{id}/payment-status', () => {
  it.each([
    ['header hilang', undefined],
    ['token pembelian lain', signPackagePaymentToken(B)],
    ['token rusak', 'bukan-token'],
  ])('%s: 400 invalid_token, layanan tidak dipanggil', async (_n, token) => {
    const res = await get(A, token);
    expect(res.status).toBe(400);
    expect(JSON.stringify(await res.json())).toContain('invalid_token');
    expect(svc.checkPackagePaymentStatus).not.toHaveBeenCalled();
  });

  it('token sah di header X-Package-Token: 200', async () => {
    m(svc.checkPackagePaymentStatus).mockResolvedValue({ status: 'pending' });
    const res = await get(A, signPackagePaymentToken(A));
    expect(res.status).toBe(200);
    expect(svc.checkPackagePaymentStatus).toHaveBeenCalledWith(A);
  });
});

describe('umur token pt (spec 2026-12-18 §5.3)', () => {
  const DAY = 86_400_000;
  afterEach(() => vi.useRealTimers());

  it('lebih tua dari 7 hari: 410 payment_token_expired di payment-status dan payment', async () => {
    const old = signPackagePaymentToken(A, new Date(Date.now() - 8 * DAY));
    const s = await get(A, old);
    expect(s.status).toBe(410);
    const body = JSON.stringify(await s.json());
    expect(body).toContain('payment_token_expired');
    expect(body).toContain('Tautan ini sudah kedaluwarsa; cek email Anda untuk tautan paket');
    expect((await post(A, { token: old })).status).toBe(410);
    expect(svc.checkPackagePaymentStatus).not.toHaveBeenCalled();
    expect(svc.initiatePackagePayment).not.toHaveBeenCalled();
  });

  it('6 hari: masih diterima', async () => {
    m(svc.checkPackagePaymentStatus).mockResolvedValue({ status: 'pending' });
    expect((await get(A, signPackagePaymentToken(A, new Date(Date.now() - 6 * DAY)))).status).toBe(200);
  });

  it('token lama tanpa waktu terbit: diterima sebelum 2027-01-15, 410 sesudahnya', async () => {
    const legacy = signAppointmentToken(`pkg:${A}`);
    m(svc.checkPackagePaymentStatus).mockResolvedValue({ status: 'pending' });
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2027-01-14T23:59:59Z'));
    expect((await get(A, legacy)).status).toBe(200);
    vi.setSystemTime(new Date('2027-01-15T00:00:00Z'));
    expect((await get(A, legacy)).status).toBe(410);
  });
});
