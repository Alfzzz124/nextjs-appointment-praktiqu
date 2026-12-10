// tests/payments/package-webhook.test.ts
/** Webhook pembayaran: order paket masuk cabang paket, order janji temu tetap ke jalur publik. */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

vi.mock('@/services/payments/payment.service', () => ({
  verifyPaymentWebhookSignature: vi.fn(),
  getPaymentOrderByWcOrderId: vi.fn(),
  markPaid: vi.fn(),
  markFailed: vi.fn(),
  markExpired: vi.fn(),
  applyPaidSideEffectsPublic: vi.fn(),
  applyPaidSideEffectsSession: vi.fn(),
  cancelIfStillPending: vi.fn(),
  AmountMismatchError: class AmountMismatchError extends Error {},
}));
const paid = vi.hoisted(() => ({ applyPaidSideEffectsPackage: vi.fn() }));
vi.mock('@/services/packages/paid.service', () => paid);
vi.mock('@/lib/logging', () => ({
  logging: { audit: vi.fn(), activity: vi.fn(), error: vi.fn().mockResolvedValue(undefined), system: vi.fn(), warn: vi.fn() },
}));

import { POST as webhook } from '@/app/api/v1/sessions/payment-webhook/route';
import * as svc from '@/services/payments/payment.service';

const PUR = 'clpembelian000000000000001';
const m = (f: unknown) => f as ReturnType<typeof vi.fn>;
const body = { event: 'payment.completed', wcOrderId: 42, amountPaid: 1_500_000, transactionId: 'tx' };
const call = () =>
  webhook(new NextRequest('http://x/api/v1/sessions/payment-webhook', {
    method: 'POST', body: JSON.stringify(body), headers: { 'x-praktiqu-webhook-signature': 'ok' },
  }));

beforeEach(() => {
  vi.clearAllMocks();
  m(svc.verifyPaymentWebhookSignature).mockReturnValue(true);
});

describe('payment.completed', () => {
  it('order paket yang baru lunas: jalur paket dengan justPaid true, bukan jalur publik/sesi', async () => {
    const order = { wcOrderId: 42, source: 'package', packagePurchaseId: PUR, status: 'paid' };
    m(svc.getPaymentOrderByWcOrderId).mockResolvedValue(order);
    m(svc.markPaid).mockResolvedValue(order);
    expect((await call()).status).toBe(200);
    expect(paid.applyPaidSideEffectsPackage).toHaveBeenCalledWith(order, { justPaid: true });
    expect(svc.applyPaidSideEffectsPublic).not.toHaveBeenCalled();
    expect(svc.applyPaidSideEffectsSession).not.toHaveBeenCalled();
  });

  it('pengulangan webhook order paket yang sudah lunas: justPaid false', async () => {
    const order = { wcOrderId: 42, source: 'package', packagePurchaseId: PUR, status: 'paid' };
    m(svc.getPaymentOrderByWcOrderId).mockResolvedValue(order);
    m(svc.markPaid).mockResolvedValue(null);
    expect((await call()).status).toBe(200);
    expect(paid.applyPaidSideEffectsPackage).toHaveBeenCalledWith(order, { justPaid: false });
  });

  it('regresi: order janji temu tetap ke jalur publik, jalur paket tidak dipanggil', async () => {
    const order = { wcOrderId: 42, source: 'public', status: 'paid' };
    m(svc.getPaymentOrderByWcOrderId).mockResolvedValue(order);
    m(svc.markPaid).mockResolvedValue(order);
    expect((await call()).status).toBe(200);
    expect(svc.applyPaidSideEffectsPublic).toHaveBeenCalledWith(order, { justPaid: true });
    expect(paid.applyPaidSideEffectsPackage).not.toHaveBeenCalled();
  });

  it('nominal paket beda: 409, tidak ada efek lunas', async () => {
    m(svc.getPaymentOrderByWcOrderId).mockResolvedValue({ wcOrderId: 42, source: 'package', packagePurchaseId: PUR, status: 'pending' });
    m(svc.markPaid).mockRejectedValue(new (svc as unknown as { AmountMismatchError: new () => Error }).AmountMismatchError());
    expect((await call()).status).toBe(409);
    expect(paid.applyPaidSideEffectsPackage).not.toHaveBeenCalled();
  });
});
