// tests/services/packages-paid.service.test.ts
/**
 * Lunas → pembelian aktif, sesi awal diproses seperti booking lunas (persetujuan atau BOOKED),
 * email konfirmasi sekali; uang setelah batal → refund ditandai. Spec 2026-12-08 §3.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Prisma } from '@prisma/client';
import { scheduleTokenFor } from '@/lib/public/package-token';

const repo = vi.hoisted(() => ({ findPurchase: vi.fn(), activatePurchase: vi.fn(), markRefundOwed: vi.fn() }));
vi.mock('@/repositories/package-purchases.repo', async (orig) => ({ ...(await orig<typeof import('@/repositories/package-purchases.repo')>()), ...repo }));
const doctors = vi.hoisted(() => ({ findDoctorById: vi.fn() }));
vi.mock('@/repositories/wp/doctors.repo', async (orig) => ({ ...(await orig<typeof import('@/repositories/wp/doctors.repo')>()), ...doctors }));
const sessions = vi.hoisted(() => ({ listSessionsByIds: vi.fn() }));
vi.mock('@/repositories/wp/sessions.repo', async (orig) => ({
  ...(await orig<typeof import('@/repositories/wp/sessions.repo')>()),
  listSessionsByIds: (...a: unknown[]) => sessions.listSessionsByIds(...a),
}));
const appts = vi.hoisted(() => ({ confirmPackageAppointment: vi.fn() }));
vi.mock('@/services/packages/appointments', () => appts);
const hooks = vi.hoisted(() => ({ settlePackageSessionSafe: vi.fn() }));
vi.mock('@/services/packages/session-hooks', () => hooks);
const jobsClient = vi.hoisted(() => ({ jobs: { enqueue: vi.fn(), cancel: vi.fn() } }));
vi.mock('@/lib/jobs/client', () => jobsClient);
const email = vi.hoisted(() => ({ sendEmail: vi.fn() }));
vi.mock('@/lib/email', () => email);
const store = vi.hoisted(() => ({ findWpUserContact: vi.fn() }));
vi.mock('@/services/approval/store', async (orig) => ({ ...(await orig<typeof import('@/services/approval/store')>()), ...store }));
const bahasa = vi.hoisted(() => ({ findPatientLanguage: vi.fn() }));
vi.mock('@/repositories/wp/patient-language.repo', () => bahasa);
const view = vi.hoisted(() => ({ purchaseView: vi.fn() }));
vi.mock('@/services/packages/view', () => view);
const pac = vi.hoisted(() => ({ refundRecipient: vi.fn() }));
vi.mock('@/services/payments/paid-after-cancel', () => pac);
const log = vi.hoisted(() => ({ logging: { audit: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock('@/lib/logging', () => log);

import { applyPaidSideEffectsPackage } from '@/services/packages/paid.service';

const PUR = 'clpembelian000000000000001';
const NOW = new Date('2026-12-08T03:00:00Z');
const ORDER = { id: 'po_pkg', source: 'package', packagePurchaseId: PUR, gateway: 'xendit', wcOrderId: 4001, transactionId: 'tx1' } as never;

const purchase = (status: string) => ({
  id: PUR, status, doctorId: 34n, clinicId: 4n, patientId: 522n, validityDays: 90, expiresAt: null,
  packageName: 'Paket Terapi 4 Sesi', price: 1_500_000, priceUsd: null, currency: 'IDR',
  items: [{ id: 'it1', sessions: [
    { id: 's1', appointmentId: 901n, status: 'scheduled' },
    { id: 's2', appointmentId: 902n, status: 'scheduled' },
  ] }],
});

beforeEach(() => {
  vi.clearAllMocks();
  process.env.APP_PUBLIC_URL = 'https://appointment.praktiqu.test';
  doctors.findDoctorById.mockResolvedValue({ id: 34n, timezone: 'Asia/Jakarta' });
  repo.activatePurchase.mockResolvedValue(true);
  sessions.listSessionsByIds.mockResolvedValue([{ id: 901, status: 'PENDING' }, { id: 902, status: 'CANCELLED' }]);
  appts.confirmPackageAppointment.mockResolvedValue('booked');
  store.findWpUserContact.mockResolvedValue({ email: 'ada@contoh.test', name: 'Ada' });
  bahasa.findPatientLanguage.mockResolvedValue('id');
  view.purchaseView.mockResolvedValue({
    packageName: 'Paket Terapi 4 Sesi', professionalName: 'Dianda',
    sessions: [{ status: 'scheduled', date: '2026-12-10', startTime: '09:00', serviceName: 'Tes Psikologi' }],
    items: [{ remaining: 3 }],
  });
});

describe('applyPaidSideEffectsPackage', () => {
  it('pembayaran pertama: aktif dengan expiresAt, sesi PENDING dikonfirmasi, sesi batal diselesaikan, email sekali', async () => {
    repo.findPurchase.mockResolvedValue(purchase('pending_payment'));
    await applyPaidSideEffectsPackage(ORDER, { justPaid: true }, NOW);

    expect(repo.activatePurchase).toHaveBeenCalledWith(PUR, NOW, new Date('2027-03-08T16:59:59.999Z'));
    expect(jobsClient.jobs.cancel).toHaveBeenCalledWith({ hook: 'praktiqu_payment_auto_cancel', args: { wcOrderId: 4001 } });
    expect(appts.confirmPackageAppointment).toHaveBeenCalledTimes(1);
    expect(appts.confirmPackageAppointment.mock.calls[0][0]).toMatchObject({ id: 901 });
    expect(hooks.settlePackageSessionSafe).toHaveBeenCalledWith(902, 'cancelled', NOW);
    expect(email.sendEmail).toHaveBeenCalledTimes(1);
    const sent = email.sendEmail.mock.calls[0][0] as { to: string; text: string; template: string };
    expect(sent.to).toBe('ada@contoh.test');
    expect(sent.template).toBe('package_confirmation');
    expect(sent.text).toContain(`https://appointment.praktiqu.test/paket/${scheduleTokenFor(PUR)}`);
  });

  it('replay (sudah aktif): sesi diproses ulang secara idempoten, tanpa email kedua', async () => {
    repo.findPurchase.mockResolvedValue(purchase('active'));
    await applyPaidSideEffectsPackage(ORDER, {}, NOW);
    expect(repo.activatePurchase).not.toHaveBeenCalled();
    expect(appts.confirmPackageAppointment).toHaveBeenCalledTimes(1);
    expect(email.sendEmail).not.toHaveBeenCalled();
  });

  it('uang masuk untuk pembelian yang sudah batal: refund harga penuh ditandai, admin klinik disurati', async () => {
    repo.findPurchase.mockResolvedValue(purchase('cancelled'));
    repo.markRefundOwed.mockResolvedValue(true);
    pac.refundRecipient.mockResolvedValue({ email: 'admin@klinik.test', name: 'Admin' });
    await applyPaidSideEffectsPackage(ORDER, { justPaid: true }, NOW);
    expect(repo.markRefundOwed).toHaveBeenCalledWith(PUR, new Prisma.Decimal(1_500_000));
    expect(email.sendEmail).toHaveBeenCalledWith(expect.objectContaining({ to: 'admin@klinik.test', template: 'package-paid-after-cancel' }));
    expect(repo.activatePurchase).not.toHaveBeenCalled();
    expect(appts.confirmPackageAppointment).not.toHaveBeenCalled();
  });

  it('pembelian batal dan bukan pembayaran baru: tidak ada apa-apa', async () => {
    repo.findPurchase.mockResolvedValue(purchase('cancelled'));
    await applyPaidSideEffectsPackage(ORDER, {}, NOW);
    expect(repo.markRefundOwed).not.toHaveBeenCalled();
  });
});
