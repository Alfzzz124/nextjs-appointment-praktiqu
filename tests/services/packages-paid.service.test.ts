// tests/services/packages-paid.service.test.ts
/**
 * Lunas → pembelian aktif, sesi awal diproses seperti booking lunas (persetujuan atau BOOKED),
 * email konfirmasi sekali; uang setelah batal → refund ditandai. Spec 2026-12-08 §3.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Prisma } from '@prisma/client';
import { scheduleTokenFor } from '@/lib/public/package-token';

const repo = vi.hoisted(() => ({ findPurchase: vi.fn(), activatePurchase: vi.fn(), markRefundOwed: vi.fn(), markConfirmationSent: vi.fn() }));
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

const push = vi.hoisted(() => ({ pushPackageActivated: vi.fn(), pushPackagePaidAfterCancel: vi.fn() }));
vi.mock('@/services/push/events', () => push);

import { applyPaidSideEffectsPackage, deliverPackageConfirmation } from '@/services/packages/paid.service';

const PUR = 'clpembelian000000000000001';
const NOW = new Date('2026-12-08T03:00:00Z');
const ORDER = { id: 'po_pkg', source: 'package', packagePurchaseId: PUR, gateway: 'xendit', wcOrderId: 4001, transactionId: 'tx1' } as never;

const purchase = (status: string, confirmationSentAt: Date | null = null, refundAmount: unknown = null) => ({
  id: PUR, status, confirmationSentAt, refundAmount, doctorId: 34n, clinicId: 4n, patientId: 522n, validityDays: 90, expiresAt: null,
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
  repo.markConfirmationSent.mockResolvedValue(true);
  sessions.listSessionsByIds.mockResolvedValue([{ id: 901, status: 'PENDING' }, { id: 902, status: 'CANCELLED' }]);
  appts.confirmPackageAppointment.mockResolvedValue('booked');
  store.findWpUserContact.mockResolvedValue({ email: 'ada@contoh.test', name: 'Ada' });
  bahasa.findPatientLanguage.mockResolvedValue('id');
  view.purchaseView.mockResolvedValue({
    packageName: 'Paket Terapi 4 Sesi', professionalName: 'Dianda',
    sessions: [{ status: 'scheduled', date: '2026-12-10', startTime: '09:00', serviceName: 'Tes Psikologi' }],
    items: [{ remaining: 3 }],
  });
  // Tidak pernah selesai: tes di berkas ini macet bila ada yang menunggunya. Notifikasi tidak boleh menahan jawaban.
  for (const f of Object.values(push)) f.mockReturnValue(new Promise(() => {}));
});

describe('kabar notifikasi paket', () => {
  const paidFor = (expectedAmount: number) => ({ ...(ORDER as object), expectedAmount }) as never;

  it('baru lunas: sekali, sesudah sesi awalnya dikonfirmasi, supaya kabarnya sudah memuat statusnya', async () => {
    repo.findPurchase.mockResolvedValue(purchase('pending_payment'));
    await applyPaidSideEffectsPackage(paidFor(1_500_000), { justPaid: true }, NOW);
    expect(push.pushPackageActivated.mock.calls).toEqual([[purchase('pending_payment'), false]]);
    expect(push.pushPackageActivated.mock.invocationCallOrder[0]).toBeGreaterThan(appts.confirmPackageAppointment.mock.invocationCallOrder[0]);
  });

  it('paket gratis ditandai, supaya klinik tidak membaca "Pembayaran masuk"', async () => {
    repo.findPurchase.mockResolvedValue(purchase('pending_payment'));
    await applyPaidSideEffectsPackage(paidFor(0), { justPaid: true }, NOW);
    expect(push.pushPackageActivated.mock.calls[0][1]).toBe(true);
  });

  it('diaktifkan panggilan lain, atau sudah lama aktif: diam', async () => {
    repo.findPurchase.mockResolvedValueOnce(purchase('pending_payment')).mockResolvedValue(purchase('active'));
    repo.activatePurchase.mockResolvedValue(false);
    await applyPaidSideEffectsPackage(paidFor(1_500_000), { justPaid: true }, NOW);
    await applyPaidSideEffectsPackage(paidFor(1_500_000), {}, NOW);
    expect(appts.confirmPackageAppointment).toHaveBeenCalled();
    expect(push.pushPackageActivated).not.toHaveBeenCalled();
  });

  it('dibayar setelah batal: sekali, oleh panggilan yang mencatat refundnya, juga tanpa alamat email klinik', async () => {
    repo.findPurchase.mockResolvedValue(purchase('cancelled'));
    pac.refundRecipient.mockResolvedValue(null);
    repo.markRefundOwed.mockResolvedValueOnce(true).mockResolvedValue(false);
    await applyPaidSideEffectsPackage(paidFor(1_500_000), { justPaid: true }, NOW);
    await applyPaidSideEffectsPackage(paidFor(1_500_000), {}, NOW);
    expect(push.pushPackagePaidAfterCancel.mock.calls).toEqual([[purchase('cancelled')]]);
    expect(push.pushPackageActivated).not.toHaveBeenCalled();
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
    expect(hooks.settlePackageSessionSafe).toHaveBeenCalledWith(902, 'cancelled_unactivated', NOW);
    expect(email.sendEmail).toHaveBeenCalledTimes(1);
    const sent = email.sendEmail.mock.calls[0][0] as { to: string; text: string; template: string };
    expect(sent.to).toBe('ada@contoh.test');
    expect(sent.template).toBe('package_confirmation');
    expect(sent.text).toContain(`https://appointment.praktiqu.test/paket/${scheduleTokenFor(PUR)}`);
  });

  it('replay setelah aktif: asal sesi diteruskan, supaya sesi staf tidak ditahan untuk persetujuan', async () => {
    const p = purchase('active', new Date());
    Object.assign(p.items[0].sessions[0], { origin: 'staff' });
    repo.findPurchase.mockResolvedValue(p);
    await applyPaidSideEffectsPackage(ORDER, {}, NOW);
    expect(appts.confirmPackageAppointment).toHaveBeenCalledWith(expect.objectContaining({ id: 901 }), ORDER, NOW, 'staff');
  });

  it('replay setelah aktif: janji batal memakai aturan batas waktu biasa', async () => {
    repo.findPurchase.mockResolvedValue(purchase('active', new Date()));
    await applyPaidSideEffectsPackage(ORDER, {}, NOW);
    expect(hooks.settlePackageSessionSafe).toHaveBeenCalledWith(902, 'cancelled', NOW);
  });

  it('pembayaran pertama: konfirmasi ditandai terkirim setelah email', async () => {
    repo.findPurchase.mockResolvedValue(purchase('pending_payment'));
    await applyPaidSideEffectsPackage(ORDER, { justPaid: true }, NOW);
    expect(repo.markConfirmationSent).toHaveBeenCalledWith(PUR, NOW);
  });

  it('replay sesudah aktivasi, konfirmasi belum terkirim: email dikirim sekali dan ditandai', async () => {
    repo.findPurchase.mockResolvedValue(purchase('active'));
    await applyPaidSideEffectsPackage(ORDER, {}, NOW);
    expect(repo.activatePurchase).not.toHaveBeenCalled();
    expect(appts.confirmPackageAppointment).toHaveBeenCalledTimes(1);
    expect(email.sendEmail).toHaveBeenCalledTimes(1);
    expect(repo.markConfirmationSent).toHaveBeenCalledWith(PUR, NOW);
  });

  it('replay, konfirmasi sudah terkirim: tanpa email kedua', async () => {
    repo.findPurchase.mockResolvedValue(purchase('active', new Date('2026-12-08T03:00:01Z')));
    await applyPaidSideEffectsPackage(ORDER, {}, NOW);
    expect(appts.confirmPackageAppointment).toHaveBeenCalledTimes(1);
    expect(email.sendEmail).not.toHaveBeenCalled();
    expect(repo.markConfirmationSent).not.toHaveBeenCalled();
  });

  it('email gagal terkirim: tidak ditandai, supaya panggilan berikutnya mengulang', async () => {
    repo.findPurchase.mockResolvedValue(purchase('active'));
    email.sendEmail.mockRejectedValueOnce(new Error('smtp down'));
    await applyPaidSideEffectsPackage(ORDER, {}, NOW);
    expect(repo.markConfirmationSent).not.toHaveBeenCalled();
  });

  it('sesi yang menunggu persetujuan dipisah dari sesi terjadwal di email', async () => {
    repo.findPurchase.mockResolvedValue(purchase('active'));
    view.purchaseView.mockResolvedValue({
      packageName: 'Paket Terapi 4 Sesi', professionalName: 'Dianda',
      sessions: [
        { status: 'scheduled', appointmentStatus: 'BOOKED', date: '2026-12-10', startTime: '09:00', serviceName: 'Sesi Terjadwal' },
        { status: 'scheduled', appointmentStatus: 'PENDING', date: '2026-12-11', startTime: '10:00', serviceName: 'Sesi Ditahan' },
      ],
      items: [{ remaining: 2 }],
    });
    await applyPaidSideEffectsPackage(ORDER, {}, NOW);
    const text = (email.sendEmail.mock.calls[0][0] as { text: string }).text;
    const [dijadwalkan, menunggu] = text.split('Menunggu persetujuan psikolog');
    expect(dijadwalkan).toContain('Sesi yang sudah dijadwalkan');
    expect(dijadwalkan).toContain('Sesi Terjadwal');
    expect(dijadwalkan).not.toContain('Sesi Ditahan');
    expect(menunggu).toContain('Sesi Ditahan');
  });

  it('sesi PENDING yang jamnya sudah lewat tidak ditulis menunggu persetujuan maupun terjadwal', async () => {
    repo.findPurchase.mockResolvedValue(purchase('active'));
    view.purchaseView.mockResolvedValue({
      packageName: 'Paket Terapi 4 Sesi', professionalName: 'Dianda',
      sessions: [
        // NOW = 8 Des 10:00 WIB.
        { status: 'scheduled', appointmentStatus: 'PENDING', date: '2026-12-08', startTime: '09:00', serviceName: 'Sesi Sudah Lewat' },
        { status: 'scheduled', appointmentStatus: 'PENDING', date: '2026-12-08', startTime: '11:00', serviceName: 'Sesi Ditahan' },
      ],
      items: [{ remaining: 2 }],
    });
    await applyPaidSideEffectsPackage(ORDER, {}, NOW);
    const text = (email.sendEmail.mock.calls[0][0] as { text: string }).text;
    expect(text).toContain('Sesi Ditahan');
    expect(text).not.toContain('Sesi Sudah Lewat');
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

  it('pembelian batal, bukan pembayaran baru (proses sebelumnya terhenti): refund tetap dicatat dan admin disurati', async () => {
    repo.findPurchase.mockResolvedValue(purchase('cancelled'));
    repo.markRefundOwed.mockResolvedValue(true);
    pac.refundRecipient.mockResolvedValue({ email: 'admin@klinik.test', name: 'Admin' });
    await applyPaidSideEffectsPackage(ORDER, {}, NOW);
    expect(repo.markRefundOwed).toHaveBeenCalledWith(PUR, new Prisma.Decimal(1_500_000));
    expect(email.sendEmail).toHaveBeenCalledWith(expect.objectContaining({ to: 'admin@klinik.test' }));
  });

  it('pembelian batal dengan refundAmount sudah terisi: tanpa tulis ulang dan tanpa email', async () => {
    repo.findPurchase.mockResolvedValue(purchase('cancelled', null, new Prisma.Decimal(1_500_000)));
    repo.markRefundOwed.mockResolvedValue(false);
    await applyPaidSideEffectsPackage(ORDER, {}, NOW);
    expect(email.sendEmail).not.toHaveBeenCalled();
  });
});

describe('deliverPackageConfirmation (fase 3: juga dipakai kirim ulang tautan)', () => {
  it('no_email / failed / sent, dan tidak pernah menandai confirmationSentAt', async () => {
    repo.findPurchase.mockResolvedValue(purchase('active'));
    view.purchaseView.mockResolvedValue({ packageName: 'Paket Terapi 4 Sesi', professionalName: 'Dianda', sessions: [], items: [{ remaining: 4 }] });
    bahasa.findPatientLanguage.mockResolvedValue('id');
    store.findWpUserContact.mockResolvedValueOnce(null);
    expect(await deliverPackageConfirmation(PUR, NOW)).toBe('no_email');
    store.findWpUserContact.mockResolvedValue({ email: 'ada@contoh.test', name: 'Ada' });
    email.sendEmail.mockResolvedValueOnce({ ok: false });
    expect(await deliverPackageConfirmation(PUR, NOW)).toBe('failed');
    email.sendEmail.mockResolvedValueOnce({ ok: true });
    expect(await deliverPackageConfirmation(PUR, NOW)).toBe('sent');
    expect(email.sendEmail).toHaveBeenLastCalledWith(expect.objectContaining({ to: 'ada@contoh.test', template: 'package_confirmation' }));
    expect(repo.markConfirmationSent).not.toHaveBeenCalled();
  });
});

describe('pembelian yang dibatalkan staf (fase 3)', () => {
  it('dibatalkan setelah lunas: replay webhook/polling tidak menandai refund penuh', async () => {
    repo.findPurchase.mockResolvedValue({ ...purchase('cancelled'), cancelReason: 'staff', purchasedAt: NOW });
    await applyPaidSideEffectsPackage(ORDER, { justPaid: false }, NOW);
    expect(repo.markRefundOwed).not.toHaveBeenCalled();
  });

  it('dibatalkan staf saat masih pending_payment, lalu dibayar: tetap dibayar-setelah-batal (harga penuh)', async () => {
    repo.findPurchase.mockResolvedValue({ ...purchase('cancelled'), cancelReason: 'staff', purchasedAt: null });
    repo.markRefundOwed.mockResolvedValue(true);
    pac.refundRecipient.mockResolvedValue(null);
    await applyPaidSideEffectsPackage(ORDER, { justPaid: true }, NOW);
    expect(repo.markRefundOwed).toHaveBeenCalledWith(PUR, new Prisma.Decimal(1_500_000));
  });
});

describe('dibatalkan admin selagi pembayaran diproses', () => {
  it('batal di antara baca dan aktivasi (belum pernah lunas): uangnya dicatat harus dikembalikan', async () => {
    repo.findPurchase.mockResolvedValueOnce(purchase('pending_payment')).mockResolvedValue({ ...purchase('cancelled'), cancelReason: 'staff', purchasedAt: null });
    repo.activatePurchase.mockResolvedValue(false);
    repo.markRefundOwed.mockResolvedValue(true);
    pac.refundRecipient.mockResolvedValue(null);
    await applyPaidSideEffectsPackage(ORDER, { justPaid: true }, NOW);
    expect(repo.markRefundOwed).toHaveBeenCalledWith(PUR, new Prisma.Decimal(1_500_000));
    expect(appts.confirmPackageAppointment).not.toHaveBeenCalled();
    expect(email.sendEmail).not.toHaveBeenCalled();
  });

  it('diaktifkan pemanggil lain lalu dibatalkan staf: refund penuh tidak ditandai', async () => {
    repo.findPurchase.mockResolvedValueOnce(purchase('pending_payment')).mockResolvedValue({ ...purchase('cancelled'), cancelReason: 'staff', purchasedAt: NOW });
    repo.activatePurchase.mockResolvedValue(false);
    await applyPaidSideEffectsPackage(ORDER, { justPaid: true }, NOW);
    expect(repo.markRefundOwed).not.toHaveBeenCalled();
  });

  it('sesi yang gagal dikonfirmasi karena sudah batal tidak dikirim ke klien sebagai paket aktif', async () => {
    repo.findPurchase.mockResolvedValueOnce(purchase('active')).mockResolvedValue(purchase('cancelled'));
    appts.confirmPackageAppointment.mockResolvedValue('skipped');
    await applyPaidSideEffectsPackage(ORDER, {}, NOW);
    expect(email.sendEmail).not.toHaveBeenCalled();
    expect(repo.markConfirmationSent).not.toHaveBeenCalled();
  });
});
