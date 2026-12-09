// tests/services/packages-purchase.route.test.ts
/**
 * Rute POST /public/package-purchases: pembelian yang sudah tersimpan tidak boleh tergandakan
 * oleh kiriman ulang. Service dan modul idempotensi dipalsukan.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const svc = vi.hoisted(() => ({ createPackagePurchase: vi.fn(), purchaseCreatedView: vi.fn() }));
vi.mock('@/services/packages/purchase.service', () => svc);
const idem = vi.hoisted(() => ({
  claimIdempotencyKey: vi.fn(), completeIdempotencyKeyForPurchase: vi.fn(), releaseIdempotencyKey: vi.fn(),
}));
vi.mock('@/services/public/booking-idempotency.service', async (orig) => ({ ...(await orig<typeof import('@/services/public/booking-idempotency.service')>()), ...idem }));

import { POST } from '@/app/api/v1/public/package-purchases/route';

const PKG = 'clpaket0000000000000000001';
const body = { packageId: PKG, clinicId: 4, clientName: 'Ada Lovelace', clientEmail: 'ada@contoh.test', clientMobile: '+6281234', sessions: [] };
const call = (key = 'k1') => POST(new NextRequest('http://x/api/v1/public/package-purchases', {
  method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json', 'Idempotency-Key': key },
}));

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  idem.claimIdempotencyKey.mockResolvedValue({ kind: 'claimed' });
  idem.completeIdempotencyKeyForPurchase.mockResolvedValue(undefined);
  idem.releaseIdempotencyKey.mockResolvedValue(undefined);
  svc.createPackagePurchase.mockResolvedValue({ purchaseId: 'p1' });
  svc.purchaseCreatedView.mockResolvedValue({ id: 'p1' });
});

describe('POST /public/package-purchases', () => {
  it('berhasil: 201, kunci dicatat dengan id pembelian, tidak dilepas', async () => {
    const res = await call();
    expect(res.status).toBe(201);
    expect(idem.completeIdempotencyKeyForPurchase).toHaveBeenCalledWith('paket:k1', 'p1');
    expect(idem.releaseIdempotencyKey).not.toHaveBeenCalled();
  });

  it('view gagal dibangun: kunci tetap dicatat (sebelum view), tidak dilepas, 5xx; kiriman ulang memakai replay', async () => {
    svc.purchaseCreatedView.mockRejectedValueOnce(new Error('wp down'));
    const res = await call();
    expect(res.status).toBeGreaterThanOrEqual(500);
    expect(idem.completeIdempotencyKeyForPurchase).toHaveBeenCalledWith('paket:k1', 'p1');
    expect(idem.completeIdempotencyKeyForPurchase.mock.invocationCallOrder[0]).toBeLessThan(svc.purchaseCreatedView.mock.invocationCallOrder[0]);
    expect(idem.releaseIdempotencyKey).not.toHaveBeenCalled();

    idem.claimIdempotencyKey.mockResolvedValueOnce({ kind: 'replay', appointmentId: 0, packagePurchaseId: 'p1' });
    const again = await call();
    expect(again.status).toBe(200);
    expect(svc.createPackagePurchase).toHaveBeenCalledTimes(1);
    expect(svc.purchaseCreatedView).toHaveBeenLastCalledWith('p1');
  });

  it('gagal sebelum tersimpan: kunci dilepas', async () => {
    svc.createPackagePurchase.mockRejectedValueOnce(new Error('boom'));
    const res = await call();
    expect(res.status).toBeGreaterThanOrEqual(500);
    expect(idem.releaseIdempotencyKey).toHaveBeenCalledWith('paket:k1');
    expect(idem.completeIdempotencyKeyForPurchase).not.toHaveBeenCalled();
  });

  it('mencatat kunci gagal sekali: dicoba lagi dan berhasil', async () => {
    idem.completeIdempotencyKeyForPurchase.mockRejectedValueOnce(new Error('db blip'));
    const res = await call();
    expect(res.status).toBe(201);
    expect(idem.completeIdempotencyKeyForPurchase).toHaveBeenCalledTimes(2);
  });

  it('mencatat kunci gagal dua kali: kunci tidak dilepas, 5xx, view tidak dibangun', async () => {
    idem.completeIdempotencyKeyForPurchase.mockRejectedValue(new Error('db down'));
    const res = await call();
    expect(res.status).toBeGreaterThanOrEqual(500);
    expect(idem.completeIdempotencyKeyForPurchase).toHaveBeenCalledTimes(2);
    expect(idem.releaseIdempotencyKey).not.toHaveBeenCalled();
  });
});
