/**
 * Janji yang memakai kuota paket sudah lunas lewat pembeliannya: tagihannya tidak dibayar
 * terpisah (spec 2026-12-08 §5).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const db = vi.hoisted(() => ({
  paymentOrder: { findFirst: vi.fn(), create: vi.fn() },
  kcUser: { findUnique: vi.fn() },
}));
vi.mock('@/lib/db', () => ({ prisma: db }));
const bills = vi.hoisted(() => ({ getBill: vi.fn(), calculateTax: vi.fn() }));
vi.mock('@/services/billing/bill.service', () => bills);
const hooks = vi.hoisted(() => ({ isPackageAppointment: vi.fn() }));
vi.mock('@/repositories/package-purchases.repo', async (orig) => ({ ...(await orig<typeof import('@/repositories/package-purchases.repo')>()), ...hooks }));
const wp = vi.hoisted(() => ({ createWcOrder: vi.fn(), getWcOrderStatus: vi.fn() }));
vi.mock('@/lib/wp-endpoint', async (orig) => ({ ...(await orig<typeof import('@/lib/wp-endpoint')>()), ...wp }));
const jobsClient = vi.hoisted(() => ({ jobs: { enqueue: vi.fn(), cancel: vi.fn() } }));
vi.mock('@/lib/jobs/client', () => jobsClient);
const log = vi.hoisted(() => ({ logging: { audit: vi.fn(), warn: vi.fn(), error: vi.fn(), activity: vi.fn(), system: vi.fn() } }));
vi.mock('@/lib/logging', () => log);

import { ensureSessionPayment } from '@/services/payments/payment.service';
import { PaidByPackageError, paymentErrorProblem } from '@/services/payments/payment-errors';

const bill = {
  id: 77, invoiceId: 77, date: new Date('2026-12-10T05:00:00Z'), status: 'unpaid',
  clinic: { id: 4 }, doctor: { id: 34 }, patient: { id: 522 }, patientEncounter: { id: 55, appointmentId: 901 },
  serviceItems: [{ id: 1, serviceId: 3002, service_name: 'Konseling', quantity: 1, price: 425000, total: 425000 }],
  taxItems: [], total_amount: 425000, discount: 0,
};

beforeEach(() => {
  vi.clearAllMocks();
  bills.getBill.mockResolvedValue(bill);
  db.paymentOrder.findFirst.mockResolvedValue(null);
  db.kcUser.findUnique.mockResolvedValue({ displayName: 'Ada', userEmail: 'ada@contoh.test' });
  wp.createWcOrder.mockResolvedValue({ orderId: 5001, checkoutUrl: 'https://pay.test/5001', chargedAmount: 425000, chargedCurrency: 'IDR', fxRate: null });
});

describe('penjaga tagihan paket', () => {
  it('tagihan untuk janji paket: 409 paid_by_package, tidak ada order WooCommerce', async () => {
    hooks.isPackageAppointment.mockResolvedValue(true);
    await expect(ensureSessionPayment('77')).rejects.toBeInstanceOf(PaidByPackageError);
    expect(hooks.isPackageAppointment).toHaveBeenCalledWith(901);
    expect(wp.createWcOrder).not.toHaveBeenCalled();
    expect(paymentErrorProblem(new PaidByPackageError('x'))).toMatchObject({ status: 409, code: 'paid_by_package' });
  });
  it('tagihan biasa tetap dibuka seperti dulu', async () => {
    hooks.isPackageAppointment.mockResolvedValue(false);
    const res = await ensureSessionPayment('77');
    expect(res.checkoutUrl).toBe('https://pay.test/5001');
  });
  it('pencarian sesi paket gagal: ditolak (tidak gagal-terbuka), tidak ada order WooCommerce', async () => {
    hooks.isPackageAppointment.mockRejectedValue(new Error('db down'));
    await expect(ensureSessionPayment('77')).rejects.toThrow('db down');
    expect(hooks.isPackageAppointment).toHaveBeenCalledWith(901);
    expect(wp.createWcOrder).not.toHaveBeenCalled();
  });
});
