// tests/payments/package-payment.test.ts
/**
 * Pembayaran paket: satu order WooCommerce, satu baris bernama paket, source 'package'
 * (spec 2026-12-08 §3). Status, gagal/kedaluwarsa, dan jalur lunas lewat cabang package.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Prisma } from '@prisma/client';
import { scheduleTokenFor, verifyPackagePaymentToken } from '@/lib/public/package-token';
import { notInternational, type ClinicPaymentSettings } from '@/services/payments/intl-pricing';

const db = vi.hoisted(() => ({ paymentOrder: { create: vi.fn(), findFirst: vi.fn(), findUnique: vi.fn(), updateMany: vi.fn() } }));
vi.mock('@/lib/db', () => ({ prisma: db }));
const wp = vi.hoisted(() => ({ createWcOrder: vi.fn(), getWcOrderStatus: vi.fn() }));
vi.mock('@/lib/wp-endpoint', async (orig) => ({ ...(await orig<typeof import('@/lib/wp-endpoint')>()), ...wp }));
const jobsClient = vi.hoisted(() => ({ jobs: { enqueue: vi.fn(), cancel: vi.fn() } }));
vi.mock('@/lib/jobs/client', () => jobsClient);
vi.mock('@/services/billing/bill.service', () => ({
  calculateTax: vi.fn().mockResolvedValue({ total_tax: 0, calculated_taxes: [] }),
  getBill: vi.fn(),
}));
const repo = vi.hoisted(() => ({ findPurchase: vi.fn(), claimPackagePayment: vi.fn(), releasePackagePaymentClaim: vi.fn(), findPaidOrderForPurchase: vi.fn() }));
vi.mock('@/repositories/package-purchases.repo', async (orig) => ({ ...(await orig<typeof import('@/repositories/package-purchases.repo')>()), ...repo }));
const store = vi.hoisted(() => ({ findWpUserContact: vi.fn() }));
vi.mock('@/services/approval/store', async (orig) => ({ ...(await orig<typeof import('@/services/approval/store')>()), ...store }));
const pay = vi.hoisted(() => ({ resolveClinicPayment: vi.fn() }));
vi.mock('@/services/payments/clinic-payment.service', async (orig) => ({ ...(await orig<typeof import('@/services/payments/clinic-payment.service')>()), ...pay }));
const paid = vi.hoisted(() => ({ applyPaidSideEffectsPackage: vi.fn() }));
vi.mock('@/services/packages/paid.service', () => paid);
const unpaid = vi.hoisted(() => ({ cancelPurchaseIfUnpaid: vi.fn() }));
vi.mock('@/services/packages/unpaid', () => unpaid);
const log = vi.hoisted(() => ({ logging: { audit: vi.fn(), warn: vi.fn(), error: vi.fn(), activity: vi.fn(), system: vi.fn() } }));
vi.mock('@/lib/logging', () => log);

import { ChargeMismatchError } from '@/services/payments/payment-errors';
import {
  AmountMismatchError,
  PaymentAlreadyInitiatedError,
  markPaid,
  PurchaseNotPendingError,
  cancelIfStillPending,
  checkPackagePaymentStatus,
  initiatePackagePayment,
  recoverStalePackagePayment,
} from '@/services/payments/payment.service';

const PUR = 'clpembelian000000000000001';
const intl: ClinicPaymentSettings = {
  clinicId: 4, international: true, methods: ['xendit', 'paypal', 'card'], rate: new Prisma.Decimal(16000),
  markupPercent: new Prisma.Decimal(0), fixedFeeIdr: new Prisma.Decimal(0),
  source: { fxRate: 'clinic', markupPercent: 'default', fixedFeeIdr: 'default' }, problems: [],
};
const purchase = (over: Record<string, unknown> = {}) => ({
  id: PUR, status: 'pending_payment', packageName: 'Paket Terapi 4 Sesi', price: 1_500_000, priceUsd: null, currency: 'IDR',
  clinicId: 4n, patientId: 522n, doctorId: 34n, items: [], ...over,
});

beforeEach(() => {
  vi.clearAllMocks();
  process.env.APP_PUBLIC_URL = 'https://fe.test';
  repo.findPurchase.mockResolvedValue(purchase());
  repo.claimPackagePayment.mockResolvedValue({ ok: true, key: `paket-bayar:${PUR}`, token: 'token-milik-permintaan-ini' });
  repo.releasePackagePaymentClaim.mockResolvedValue(undefined);
  repo.findPaidOrderForPurchase.mockResolvedValue(null);
  db.paymentOrder.findFirst.mockResolvedValue(null);
  db.paymentOrder.create.mockImplementation(async ({ data }: { data: unknown }) => data);
  store.findWpUserContact.mockResolvedValue({ email: 'ada@contoh.test', name: 'Ada' });
  pay.resolveClinicPayment.mockResolvedValue(notInternational(4));
  wp.createWcOrder.mockResolvedValue({ orderId: 4001, checkoutUrl: 'https://pay.test/4001', chargedAmount: 1_500_000, chargedCurrency: 'IDR', fxRate: null });
});

describe('initiatePackagePayment', () => {
  it('Xendit: satu baris bernama paket tanpa pajak, source package, kembali ke /book/paket', async () => {
    const res = await initiatePackagePayment(PUR, 'xendit');
    expect(wp.createWcOrder).toHaveBeenCalledWith(expect.objectContaining({
      source: 'package',
      packagePurchaseId: PUR,
      customerEmail: 'ada@contoh.test',
      items: [{ name: 'Paket Terapi 4 Sesi', price: 1_500_000 }],
      taxes: [],
      method: 'xendit',
    }));
    // Token membawa waktu terbit, jadi dibaca balik, bukan dibandingkan dengan token yang ditandatangani ulang.
    const arg = wp.createWcOrder.mock.calls[0][0] as { returnUrl: string; cancelUrl: string };
    const pt = new URL(arg.returnUrl).searchParams.get('pt')!;
    expect(arg.returnUrl).toBe(`https://fe.test/book/paket/success?pt=${pt}`);
    expect(arg.cancelUrl).toBe(`https://fe.test/book/paket/cancel?pt=${pt}`);
    expect(verifyPackagePaymentToken(pt)).toBe(PUR);
    expect(db.paymentOrder.create.mock.calls[0][0].data).toMatchObject({
      source: 'package', packagePurchaseId: PUR, wcOrderId: 4001, expectedAmount: 1_500_000, gateway: 'xendit',
    });
    expect(jobsClient.jobs.enqueue).toHaveBeenCalledWith(expect.objectContaining({ hook: 'praktiqu_payment_auto_cancel', args: { wcOrderId: 4001 } }));
    expect(res).toEqual({ checkoutUrl: 'https://pay.test/4001', chargedAmount: 1_500_000, chargedCurrency: 'IDR' });
  });

  it('pembelian yang tidak menunggu pembayaran: ditolak', async () => {
    repo.findPurchase.mockResolvedValue(purchase({ status: 'active' }));
    await expect(initiatePackagePayment(PUR)).rejects.toBeInstanceOf(PurchaseNotPendingError);
  });

  it('klaim ditolak (order pending/paid, atau klaim lain masih berjalan): PaymentAlreadyInitiatedError, tanpa order kedua', async () => {
    repo.claimPackagePayment.mockResolvedValue({ ok: false, reason: 'already_initiated' });
    await expect(initiatePackagePayment(PUR)).rejects.toBeInstanceOf(PaymentAlreadyInitiatedError);
    expect(wp.createWcOrder).not.toHaveBeenCalled();
    expect(repo.releasePackagePaymentClaim).not.toHaveBeenCalled();
  });

  it('status berubah di bawah kunci: not_pending → PurchaseNotPendingError', async () => {
    repo.claimPackagePayment.mockResolvedValue({ ok: false, reason: 'not_pending' });
    await expect(initiatePackagePayment(PUR)).rejects.toBeInstanceOf(PurchaseNotPendingError);
    expect(wp.createWcOrder).not.toHaveBeenCalled();
  });

  it('klaim dilepas setelah order tercatat, dan juga saat WooCommerce gagal', async () => {
    await initiatePackagePayment(PUR, 'xendit');
    expect(repo.releasePackagePaymentClaim).toHaveBeenCalledWith(`paket-bayar:${PUR}`, 'token-milik-permintaan-ini');
    expect(repo.releasePackagePaymentClaim.mock.invocationCallOrder[0]).toBeGreaterThan(db.paymentOrder.create.mock.invocationCallOrder[0]);

    repo.releasePackagePaymentClaim.mockClear();
    db.paymentOrder.create.mockClear();
    wp.createWcOrder.mockRejectedValueOnce(new Error('WC down'));
    await expect(initiatePackagePayment(PUR, 'xendit')).rejects.toThrow('WC down');
    expect(repo.releasePackagePaymentClaim).toHaveBeenCalledWith(`paket-bayar:${PUR}`, 'token-milik-permintaan-ini');
    expect(db.paymentOrder.create).not.toHaveBeenCalled();
  });

  it('pembelian USD yang ditagih lain dari penawaran: ChargeMismatchError, tanpa baris order, order WC dibatalkan', async () => {
    repo.findPurchase.mockResolvedValue(purchase({ currency: 'USD', priceUsd: new Prisma.Decimal('90.00'), price: 1_440_000 }));
    pay.resolveClinicPayment.mockResolvedValue(intl);
    wp.createWcOrder.mockResolvedValue({ orderId: 4003, checkoutUrl: 'https://pay.test/4003', chargedAmount: 1_440_000, chargedCurrency: 'IDR', fxRate: null });
    await expect(initiatePackagePayment(PUR, 'paypal')).rejects.toBeInstanceOf(ChargeMismatchError);
    expect(db.paymentOrder.create).not.toHaveBeenCalled();
    expect(jobsClient.jobs.enqueue).toHaveBeenCalledWith(expect.objectContaining({ hook: 'praktiqu_payment_auto_cancel', args: { wcOrderId: 4003 } }));
  });

  it('pembelian USD lewat PayPal: harga dolar paket persis, dengan charge', async () => {
    repo.findPurchase.mockResolvedValue(purchase({ currency: 'USD', priceUsd: new Prisma.Decimal('90.00'), price: 1_440_000 }));
    pay.resolveClinicPayment.mockResolvedValue(intl);
    wp.createWcOrder.mockResolvedValue({ orderId: 4002, checkoutUrl: 'https://pay.test/4002', chargedAmount: 90, chargedCurrency: 'USD', fxRate: 16000 });
    await initiatePackagePayment(PUR, 'paypal');
    const arg = wp.createWcOrder.mock.calls[0][0];
    expect(arg.items[0]).toMatchObject({ name: 'Paket Terapi 4 Sesi', priceUsd: '90.00' });
    expect(arg.charge.total).toBe('90.00');
  });
});

describe('cancelIfStillPending', () => {
  it('order paket yang gagal/kedaluwarsa melepas pembeliannya', async () => {
    await cancelIfStillPending({ source: 'package', packagePurchaseId: PUR } as never);
    expect(unpaid.cancelPurchaseIfUnpaid).toHaveBeenCalledWith(PUR, 'payment_failed');
  });
});

describe('checkPackagePaymentStatus', () => {
  it('order lunas: jalur lunas paket diulang secara idempoten, token tautan disertakan untuk pembelian aktif', async () => {
    const order = { id: 'po1', source: 'package', packagePurchaseId: PUR, status: 'paid', expectedAmount: 1_500_000, chargedAmount: null, chargedCurrency: 'IDR', wcOrderId: 4001, createdAt: new Date() };
    db.paymentOrder.findFirst.mockResolvedValue(order);
    repo.findPurchase.mockResolvedValue(purchase({ status: 'active' }));
    const v = await checkPackagePaymentStatus(PUR);
    expect(paid.applyPaidSideEffectsPackage).toHaveBeenCalledWith(order);
    expect(v).toMatchObject({ status: 'paid', purchaseStatus: 'active', scheduleToken: scheduleTokenFor(PUR) });
  });
  it('pembelian belum aktif: tanpa token tautan', async () => {
    db.paymentOrder.findFirst.mockResolvedValue({ id: 'po1', source: 'package', packagePurchaseId: PUR, status: 'pending', expectedAmount: 1_500_000, chargedAmount: null, chargedCurrency: 'IDR', wcOrderId: 4001, createdAt: new Date() });
    const v = await checkPackagePaymentStatus(PUR);
    expect(v.scheduleToken).toBeNull();
    expect(v.purchaseStatus).toBe('pending_payment');
  });
});

describe('markPaid pada order paket', () => {
  it('nominal beda dari expectedAmount: AmountMismatchError, order tidak ditandai lunas', async () => {
    db.paymentOrder.findUnique.mockResolvedValue({ wcOrderId: 4001, source: 'package', packagePurchaseId: PUR, status: 'pending', expectedAmount: 1_500_000, chargedAmount: null, chargedCurrency: 'IDR' });
    await expect(markPaid({ wcOrderId: 4001, amountPaid: 1_000_000, transactionId: 'tx', webhookPayload: {} })).rejects.toBeInstanceOf(AmountMismatchError);
    expect(db.paymentOrder.updateMany).not.toHaveBeenCalled();
  });
});

describe('checkPackagePaymentStatus: order pending basi', () => {
  it('rekonsiliasi menemukan WC sudah lunas: jalur lunas paket dipanggil dengan justPaid true', async () => {
    const stale = { id: 'po1', source: 'package', packagePurchaseId: PUR, status: 'pending', expectedAmount: 1_500_000, chargedAmount: null, chargedCurrency: 'IDR', wcOrderId: 4001, createdAt: new Date(Date.now() - 24 * 3600 * 1000) };
    const paidRow = { ...stale, status: 'paid' };
    db.paymentOrder.findFirst.mockResolvedValue(stale);
    db.paymentOrder.findUnique.mockResolvedValueOnce(stale).mockResolvedValueOnce(paidRow);
    db.paymentOrder.updateMany.mockResolvedValue({ count: 1 });
    wp.getWcOrderStatus.mockResolvedValue({ isPaid: true, amount: 1_500_000, currency: 'IDR', transactionId: 'tx', status: 'completed' });
    repo.findPurchase.mockResolvedValue(purchase({ status: 'active' }));
    const v = await checkPackagePaymentStatus(PUR);
    expect(paid.applyPaidSideEffectsPackage).toHaveBeenCalledWith(paidRow, { justPaid: true });
    expect(v.status).toBe('paid');
  });
});

describe('recoverStalePackagePayment: pembelian pending yang tidak bisa dibatalkan (webhook hilang)', () => {
  const HOUR = 3_600_000;
  const NOW = new Date();
  const order = (ageHours: number, status = 'pending') => ({
    id: 'po1', source: 'package', packagePurchaseId: PUR, status, expectedAmount: 1_500_000, chargedAmount: null, chargedCurrency: 'IDR',
    wcOrderId: 4001, createdAt: new Date(NOW.getTime() - ageHours * HOUR),
  });
  const wcSays = (over: Record<string, unknown>) =>
    wp.getWcOrderStatus.mockResolvedValue({ isPaid: false, amount: 1_500_000, currency: 'IDR', transactionId: null, status: 'pending', ...over });

  it('tanpa order hidup: none, WooCommerce tidak dipanggil', async () => {
    expect(await recoverStalePackagePayment(PUR, NOW)).toBe('none');
    expect(wp.getWcOrderStatus).not.toHaveBeenCalled();
  });

  it('WC sudah lunas: order ditandai lunas dan efek samping diterapkan', async () => {
    const o = order(3);
    db.paymentOrder.findFirst.mockResolvedValue(o);
    db.paymentOrder.findUnique.mockResolvedValueOnce(o).mockResolvedValueOnce({ ...o, status: 'paid' });
    db.paymentOrder.updateMany.mockResolvedValue({ count: 1 });
    wcSays({ isPaid: true, status: 'completed', transactionId: 'tx' });
    repo.findPurchase.mockResolvedValue(purchase({ status: 'active' }));
    expect(await recoverStalePackagePayment(PUR, NOW)).toBe('activated');
    expect(paid.applyPaidSideEffectsPackage).toHaveBeenCalledWith({ ...o, status: 'paid' }, { justPaid: true });
    expect(wp.getWcOrderStatus).toHaveBeenCalledWith(4001, { timeoutMs: expect.any(Number) });
  });

  it('order sudah paid tapi efek sampingnya dulu gagal: diterapkan lagi tanpa bertanya ke WC', async () => {
    const o = order(200, 'paid');
    repo.findPaidOrderForPurchase.mockResolvedValue(o);
    repo.findPurchase.mockResolvedValue(purchase({ status: 'active' }));
    expect(await recoverStalePackagePayment(PUR, NOW)).toBe('activated');
    expect(paid.applyPaidSideEffectsPackage).toHaveBeenCalledWith(o);
    expect(wp.getWcOrderStatus).not.toHaveBeenCalled();
  });

  it('order paid yang tetap tidak bisa diaktifkan: stuck, dicatat sebagai error dengan id pembeliannya', async () => {
    repo.findPaidOrderForPurchase.mockResolvedValue(order(200, 'paid'));
    paid.applyPaidSideEffectsPackage.mockRejectedValueOnce(new Error('db sibuk'));
    expect(await recoverStalePackagePayment(PUR, NOW)).toBe('stuck');
    expect(log.logging.error).toHaveBeenCalledWith(
      expect.stringContaining('tidak bisa diaktifkan'), expect.any(Error), expect.objectContaining({ resourceId: PUR }),
    );
  });

  it('WC lunas dengan nominal lain: stuck; tidak pernah dibatalkan walau sudah lama', async () => {
    const o = order(200);
    db.paymentOrder.findFirst.mockResolvedValue(o);
    db.paymentOrder.findUnique.mockResolvedValue(o);
    wcSays({ isPaid: true, status: 'processing', amount: 1_000_000 });
    expect(await recoverStalePackagePayment(PUR, NOW)).toBe('stuck');
    expect(db.paymentOrder.updateMany).not.toHaveBeenCalled();
    expect(unpaid.cancelPurchaseIfUnpaid).not.toHaveBeenCalled();
  });

  it('WC batal/gagal: order ditutup dan pembeliannya dilepas', async () => {
    const o = order(3);
    db.paymentOrder.findFirst.mockResolvedValue(o);
    db.paymentOrder.findUnique.mockResolvedValue({ ...o, status: 'failed' });
    db.paymentOrder.updateMany.mockResolvedValue({ count: 1 });
    wcSays({ status: 'cancelled' });
    repo.findPurchase.mockResolvedValue(purchase({ status: 'cancelled' }));
    expect(await recoverStalePackagePayment(PUR, NOW)).toBe('released');
    expect(unpaid.cancelPurchaseIfUnpaid).toHaveBeenCalledWith(PUR, 'payment_failed');
  });

  it('WC masih menunggu, belum 24 jam: waiting, tidak ada yang ditulis', async () => {
    db.paymentOrder.findFirst.mockResolvedValue(order(23));
    wcSays({});
    expect(await recoverStalePackagePayment(PUR, NOW)).toBe('waiting');
    expect(db.paymentOrder.updateMany).not.toHaveBeenCalled();
  });

  it('WC masih menunggu setelah 24 jam (job batal otomatis hilang): order kedaluwarsa, pembelian dilepas', async () => {
    const o = order(24);
    db.paymentOrder.findFirst.mockResolvedValue(o);
    db.paymentOrder.findUnique.mockResolvedValue({ ...o, status: 'expired' });
    db.paymentOrder.updateMany.mockResolvedValue({ count: 1 });
    wcSays({});
    repo.findPurchase.mockResolvedValue(purchase({ status: 'cancelled' }));
    expect(await recoverStalePackagePayment(PUR, NOW)).toBe('released');
    expect(db.paymentOrder.updateMany).toHaveBeenCalledWith({ where: { wcOrderId: 4001, status: 'pending' }, data: { status: 'expired' } });
    expect(unpaid.cancelPurchaseIfUnpaid).toHaveBeenCalledWith(PUR, 'payment_failed');
  });

  it('WC tidak terjangkau: galatnya naik dan tidak ada yang dibatalkan, berapa pun umur ordernya', async () => {
    db.paymentOrder.findFirst.mockResolvedValue(order(200));
    wp.getWcOrderStatus.mockRejectedValue(new Error('WC down'));
    await expect(recoverStalePackagePayment(PUR, NOW)).rejects.toThrow('WC down');
    expect(db.paymentOrder.updateMany).not.toHaveBeenCalled();
    expect(unpaid.cancelPurchaseIfUnpaid).not.toHaveBeenCalled();
  });
});

/**
 * Pemenang menulis order lalu melepas klaim tanpa memegang kunci baris pembelian, jadi itu bisa
 * terjadi di antara dua pembacaan milik yang kalah. Klaim harus dibaca sebelum order.
 */
describe('claimPackagePayment: pemenang selesai di tengah transaksi yang kalah', () => {
  it('tetap ditolak, apa pun yang dibaca lebih dulu setelah status pembelian', async () => {
    const { claimPackagePayment } = await vi.importActual<typeof import('@/repositories/package-purchases.repo')>(
      '@/repositories/package-purchases.repo',
    );
    const now = new Date();
    let claimRow: { createdAt: Date } | null = { createdAt: now };
    let orderRow: { id: string } | null = null;
    const read = <T,>(value: () => T) => async () => {
      const seen = value();
      orderRow = { id: 'po-pemenang' };
      claimRow = null;
      return seen;
    };
    const tx = {
      $queryRaw: vi.fn().mockResolvedValue([{ status: 'pending_payment' }]),
      paymentOrder: { findFirst: vi.fn(read(() => orderRow)) },
      bookingIdempotencyKey: { findUnique: vi.fn(read(() => claimRow)), create: vi.fn(), update: vi.fn() },
    };
    Object.assign(db, { $transaction: async (fn: (client: typeof tx) => unknown) => fn(tx) });
    expect(await claimPackagePayment(PUR, now)).toEqual({ ok: false, reason: 'already_initiated' });
    expect(tx.bookingIdempotencyKey.create).not.toHaveBeenCalled();
  });
});
