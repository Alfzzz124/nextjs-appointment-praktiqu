// tests/services/packages-reconcile.test.ts
/**
 * Rekonsiliasi per jam (spec 2026-12-08 §4): perubahan janji dari luar API kita (WP admin,
 * KiviCare membatalkan sesi yang tidak di-check-in) diterapkan ke kuota.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const repo = vi.hoisted(() => ({
  listScheduledSessions: vi.fn(),
  countScheduledSessionsWithoutAppointment: vi.fn(),
  listStaleUnpaidPurchaseIds: vi.fn(),
  findPaidOrderForPurchase: vi.fn(),
  listScheduledSessionsOfCancelledPurchases: vi.fn(),
  findSessionByAppointment: vi.fn(),
  resolveSession: vi.fn(),
  acquireReconcileLease: vi.fn(),
  releaseReconcileLease: vi.fn(),
  listActivePurchasesNeedingConfirmation: vi.fn(),
  findPurchase: vi.fn(),
  listFullyConsumedActivePurchaseIds: vi.fn(),
  completePurchase: vi.fn(),
  listExpiredActivePurchaseIds: vi.fn(),
  expirePurchase: vi.fn(),
  listReminderCandidates: vi.fn(),
  markRemindersSent: vi.fn(),
  deferStaleUnpaidPurchase: vi.fn(),
}));
const payments = vi.hoisted(() => ({ recoverStalePackagePayment: vi.fn() }));
vi.mock('@/services/payments/payment.service', () => payments);
const paid = vi.hoisted(() => ({ applyPaidSideEffectsPackage: vi.fn() }));
vi.mock('@/services/packages/paid.service', () => paid);
vi.mock('@/repositories/package-purchases.repo', async (orig) => ({ ...(await orig<typeof import('@/repositories/package-purchases.repo')>()), ...repo }));
const sessions = vi.hoisted(() => ({ listSessionsByIds: vi.fn() }));
vi.mock('@/repositories/wp/sessions.repo', async (orig) => ({
  ...(await orig<typeof import('@/repositories/wp/sessions.repo')>()),
  listSessionsByIds: (...a: unknown[]) => sessions.listSessionsByIds(...a),
}));
const hooks = vi.hoisted(() => ({ settlePackageSession: vi.fn() }));
vi.mock('@/services/packages/session-hooks', () => hooks);
const appts = vi.hoisted(() => ({ confirmPackageAppointment: vi.fn(), cancelPackageAppointment: vi.fn() }));
const approvals = vi.hoisted(() => ({ findApproval: vi.fn(), findApprovals: vi.fn(), cancelApproved: vi.fn() }));
vi.mock('@/services/approval/store', async (orig) => ({ ...(await orig<typeof import('@/services/approval/store')>()), ...approvals }));
vi.mock('@/services/packages/appointments', () => appts);
const unpaid = vi.hoisted(() => ({ cancelPurchaseIfUnpaid: vi.fn() }));
vi.mock('@/services/packages/unpaid', () => unpaid);
const reminders = vi.hoisted(() => ({ deliverPackageReminder: vi.fn() }));
vi.mock('@/services/packages/reminders', () => reminders);
const log = vi.hoisted(() => ({ logging: { audit: vi.fn(), warn: vi.fn(), error: vi.fn(), system: vi.fn() } }));
vi.mock('@/lib/logging', () => log);

import { reconcilePackageSessions } from '@/services/packages/reconcile.service';
import { POST } from '@/app/api/v1/internal/package-sessions/reconcile/route';

const NOW = new Date('2026-12-09T03:00:00Z'); // 10:00 WIB
/** Jam mulai janji di zona klinik. Bawaan: akan datang. */
const at = (slotDate: string | null = '2026-12-11', startTime: string | null = '10:00:00', timezone = 'Asia/Jakarta') => ({ slotDate, startTime, timezone });
const ses = (appointmentId: number, purchaseStatus = 'active') => ({
  id: `s${appointmentId}`, appointmentId: BigInt(appointmentId), status: 'scheduled',
  purchaseItem: { purchaseId: 'clpembelian000000000000001', purchase: { status: purchaseStatus } },
});

beforeEach(() => {
  vi.clearAllMocks();
  delete process.env.PUBLIC_BOOKING_UNPAID_TTL_MINUTES;
  repo.countScheduledSessionsWithoutAppointment.mockResolvedValue(0);
  repo.listScheduledSessions.mockResolvedValue([ses(901), ses(902), ses(903), ses(904, 'pending_payment')]);
  sessions.listSessionsByIds.mockResolvedValue([
    { id: 901, status: 'CANCELLED' }, { id: 902, status: 'CHECK_OUT' }, { id: 903, status: 'PENDING', ...at() }, { id: 904, status: 'PENDING', ...at() },
  ]);
  hooks.settlePackageSession.mockImplementation(async (_id: number, event: string) => (event === 'checked_out' ? 'consumed' : 'returned'));
  repo.findPaidOrderForPurchase.mockResolvedValue({ id: 'po1', gateway: 'xendit', wcOrderId: 4001, transactionId: 'tx' });
  appts.confirmPackageAppointment.mockResolvedValue('booked');
  repo.listStaleUnpaidPurchaseIds.mockResolvedValue(['clbasi00000000000000000001']);
  unpaid.cancelPurchaseIfUnpaid.mockResolvedValue(true);
  repo.listScheduledSessionsOfCancelledPurchases.mockResolvedValue([]);
  repo.findSessionByAppointment.mockImplementation(async (id: number) => ({ id: `s${id}`, status: 'scheduled' }));
  repo.resolveSession.mockResolvedValue(true);
  approvals.findApproval.mockResolvedValue(null);
  approvals.findApprovals.mockResolvedValue(new Map());
  appts.cancelPackageAppointment.mockResolvedValue(undefined);
  repo.acquireReconcileLease.mockResolvedValue('tok');
  repo.releaseReconcileLease.mockResolvedValue(undefined);
  repo.listActivePurchasesNeedingConfirmation.mockResolvedValue([]);
  paid.applyPaidSideEffectsPackage.mockResolvedValue(undefined);
  repo.findPurchase.mockResolvedValue(null);
  repo.listFullyConsumedActivePurchaseIds.mockResolvedValue([]);
  repo.completePurchase.mockResolvedValue(true);
  repo.listExpiredActivePurchaseIds.mockResolvedValue([]);
  repo.expirePurchase.mockResolvedValue(true);
  repo.listReminderCandidates.mockResolvedValue([]);
  repo.markRemindersSent.mockResolvedValue(undefined);
  repo.deferStaleUnpaidPurchase.mockResolvedValue(undefined);
  payments.recoverStalePackagePayment.mockResolvedValue('none');
  reminders.deliverPackageReminder.mockResolvedValue('sent');
});

describe('reconcilePackageSessions', () => {
  it('batal → settle cancelled, check-out → consumed, PENDING pembelian aktif → dikonfirmasi, pembelian basi dilepas', async () => {
    const r = await reconcilePackageSessions(NOW);
    expect(hooks.settlePackageSession).toHaveBeenCalledWith(901, 'cancelled', NOW);
    expect(hooks.settlePackageSession).toHaveBeenCalledWith(902, 'checked_out', NOW);
    expect(appts.confirmPackageAppointment).toHaveBeenCalledTimes(1);
    expect(appts.confirmPackageAppointment.mock.calls[0][0]).toMatchObject({ id: 903 });
    expect(repo.listStaleUnpaidPurchaseIds).toHaveBeenCalledWith(new Date(NOW.getTime() - 75 * 60_000), 100);
    expect(unpaid.cancelPurchaseIfUnpaid).toHaveBeenCalledWith('clbasi00000000000000000001', 'unpaid', NOW);
    expect(r).toEqual({ checked: 4, returned: 1, consumed: 1, confirmed: 1, cancelledSwept: 0, unpaidCancelled: 1, confirmationsRetried: 0, skipped: 0, orphaned: 0, failed: 0, expired: 0, remindersSent: 0, completed: 0, paymentsChecked: 0, paymentsRecovered: 0, paymentsStuck: 0 });
    expect(payments.recoverStalePackagePayment).not.toHaveBeenCalled();
  });

  it('asal sesi diteruskan ke konfirmasi: sesi staf tidak boleh ditahan untuk persetujuan', async () => {
    repo.listScheduledSessions.mockResolvedValue([{ ...ses(903), origin: 'staff' }, { ...ses(904), origin: 'link' }]);
    sessions.listSessionsByIds.mockResolvedValue([{ id: 903, status: 'PENDING', ...at() }, { id: 904, status: 'PENDING', ...at() }]);
    await reconcilePackageSessions(NOW);
    expect(appts.confirmPackageAppointment.mock.calls.map((c) => [c[0].id, c[3]])).toEqual([[903, 'staff'], [904, 'link']]);
  });

  it('satu kegagalan tidak menghentikan sapuan', async () => {
    hooks.settlePackageSession.mockRejectedValueOnce(new Error('db down'));
    const r = await reconcilePackageSessions(NOW);
    expect(r.failed).toBe(1);
    expect(r.consumed).toBe(1);
    expect(log.logging.error).toHaveBeenCalled();
  });
});

describe.each(['active', 'expired'])('PENDING yang belum terkonfirmasi, pembelian %s: jam mulai menentukan', (status) => {
  const run = async (rows: Array<Record<string, unknown>>) => {
    repo.listScheduledSessions.mockResolvedValue(rows.map((r) => ses(r.id as number, status)));
    sessions.listSessionsByIds.mockResolvedValue(rows.map((r) => ({ status: 'PENDING', ...r })));
    repo.listStaleUnpaidPurchaseIds.mockResolvedValue([]);
    hooks.settlePackageSession.mockResolvedValue('returned');
    return reconcilePackageSessions(NOW);
  };
  const expectUntouched = () => {
    expect(appts.confirmPackageAppointment).not.toHaveBeenCalled();
    expect(appts.cancelPackageAppointment).not.toHaveBeenCalled();
    expect(hooks.settlePackageSession).not.toHaveBeenCalled();
    expect(repo.resolveSession).not.toHaveBeenCalled();
  };

  it('akan datang (menit berikutnya pun): dikonfirmasi seperti biasa', async () => {
    const r = await run([{ id: 903, ...at('2026-12-09', '10:01:00') }]);
    expect(appts.confirmPackageAppointment).toHaveBeenCalledTimes(1);
    expect(r).toMatchObject({ confirmed: 1, skipped: 0, returned: 0 });
  });

  it('baru lewat sampai kurang dari 24 jam: dibiarkan, dihitung skipped', async () => {
    const r = await run([
      { id: 903, ...at('2026-12-09', '10:00:00') },
      { id: 904, ...at('2026-12-08', '10:01:00') },
      { id: 905, ...at('2026-12-09', '11:30:00', 'Asia/Jayapura') }, // 09:30 WIB
    ]);
    expectUntouched();
    expect(r).toMatchObject({ checked: 3, skipped: 3, confirmed: 0, returned: 0, failed: 0 });
  });

  it('lewat 24 jam atau lebih: dibatalkan, returned sebagai cancelled_unbooked, peringatan dengan id janji', async () => {
    const r = await run([{ id: 903, ...at('2026-12-08', '10:00:00') }, { id: 904, ...at('2026-12-01', '09:00:00') }]);
    expect(appts.confirmPackageAppointment).not.toHaveBeenCalled();
    expect(appts.cancelPackageAppointment.mock.calls).toEqual([[903, null, NOW], [904, null, NOW]]);
    expect(hooks.settlePackageSession.mock.calls).toEqual([[903, 'cancelled_unbooked', NOW], [904, 'cancelled_unbooked', NOW]]);
    expect(appts.cancelPackageAppointment.mock.invocationCallOrder[0]).toBeLessThan(hooks.settlePackageSession.mock.invocationCallOrder[0]);
    expect(log.logging.warn).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ resourceId: '903' }));
    expect(approvals.cancelApproved).not.toHaveBeenCalled();
    expect(r).toMatchObject({ returned: 2, confirmed: 0, skipped: 0, failed: 0 });
  });

  it('disetujui psikolog tapi konfirmasinya macet: aturan yang sama, catatannya ditutup tanpa refund', async () => {
    approvals.findApproval.mockResolvedValue({ state: 'APPROVED' });
    await run([{ id: 903, ...at('2026-12-01') }]);
    expect(appts.cancelPackageAppointment).toHaveBeenCalledWith(903, null, NOW);
    expect(approvals.cancelApproved).toHaveBeenCalledWith(903, NOW, null, false);
    expect(appts.confirmPackageAppointment).not.toHaveBeenCalled();
  });

  it('tanpa tanggal atau jam: dibiarkan dengan peringatan', async () => {
    const r = await run([{ id: 903, ...at(null) }, { id: 904, ...at('2026-12-01', null) }]);
    expectUntouched();
    expect(log.logging.warn).toHaveBeenCalledTimes(2);
    expect(r).toMatchObject({ skipped: 2 });
  });

  it('pembatalan janji gagal: sesinya tidak dikembalikan, sisanya tetap diproses', async () => {
    appts.cancelPackageAppointment.mockRejectedValueOnce(new Error('plugin down'));
    const r = await run([{ id: 903, ...at('2026-12-01') }, { id: 904, ...at('2026-12-01') }]);
    expect(hooks.settlePackageSession.mock.calls).toEqual([[904, 'cancelled_unbooked', NOW]]);
    expect(r).toMatchObject({ failed: 1, returned: 1 });
  });
});

describe('pembelian basi yang tidak bisa dibatalkan karena ada ordernya', () => {
  const ids = (n: number) => Array.from({ length: n }, (_, i) => `clorder${String(i).padStart(18, '0')}`);
  beforeEach(() => {
    repo.listScheduledSessions.mockResolvedValue([]);
    unpaid.cancelPurchaseIfUnpaid.mockResolvedValue(false);
  });

  it('pembayarannya dicek satu per satu; hasilnya dihitung, yang belum pulih dipindah ke belakang antrean', async () => {
    const [a, b, c, d, e] = ids(5);
    repo.listStaleUnpaidPurchaseIds.mockResolvedValue([a, b, c, d, e]);
    payments.recoverStalePackagePayment
      .mockResolvedValueOnce('activated').mockResolvedValueOnce('released').mockResolvedValueOnce('waiting')
      .mockResolvedValueOnce('stuck').mockRejectedValueOnce(new Error('WC down'));
    const r = await reconcilePackageSessions(NOW);
    expect(payments.recoverStalePackagePayment.mock.calls).toEqual([[a, NOW], [b, NOW], [c, NOW], [d, NOW], [e, NOW]]);
    expect(r).toMatchObject({ paymentsChecked: 5, paymentsRecovered: 1, unpaidCancelled: 1, paymentsStuck: 1, failed: 1 });
    expect(repo.deferStaleUnpaidPurchase.mock.calls).toEqual([[c, NOW], [d, NOW], [e, NOW]]);
    expect(log.logging.error).toHaveBeenCalledWith(expect.any(String), expect.any(Error), expect.objectContaining({ resourceId: e }));
  });

  it('paling banyak 20 pengecekan per lari; yang belum kebagian tidak dipindah, tapi batal-tak-dibayar tetap dicoba untuk semua', async () => {
    repo.listStaleUnpaidPurchaseIds.mockResolvedValue(ids(25));
    payments.recoverStalePackagePayment.mockResolvedValue('waiting');
    const r = await reconcilePackageSessions(NOW);
    expect(unpaid.cancelPurchaseIfUnpaid).toHaveBeenCalledTimes(25);
    expect(payments.recoverStalePackagePayment).toHaveBeenCalledTimes(20);
    expect(repo.deferStaleUnpaidPurchase).toHaveBeenCalledTimes(20);
    expect(r.paymentsChecked).toBe(20);
  });
});

describe('sapuan sesi scheduled milik pembelian cancelled', () => {
  const stuck = (appointmentId: number) => ({ appointmentId: BigInt(appointmentId), purchaseItemId: 'it1', purchaseId: 'clbatal000000000000000001' });
  beforeEach(() => {
    repo.listScheduledSessions.mockResolvedValue([]);
    repo.listStaleUnpaidPurchaseIds.mockResolvedValue([]);
  });

  it('janji PENDING/BOOKED dibatalkan tanpa refund lalu sesi returned; janji sudah batal langsung returned', async () => {
    repo.listScheduledSessionsOfCancelledPurchases.mockResolvedValue([stuck(951), stuck(952), stuck(953)]);
    sessions.listSessionsByIds.mockResolvedValue([
      { id: 951, status: 'PENDING' }, { id: 952, status: 'BOOKED' }, { id: 953, status: 'CANCELLED' },
    ]);
    const r = await reconcilePackageSessions(NOW);
    expect(appts.cancelPackageAppointment).toHaveBeenCalledTimes(2);
    expect(appts.cancelPackageAppointment).toHaveBeenCalledWith(951, null, NOW);
    expect(appts.cancelPackageAppointment).toHaveBeenCalledWith(952, null, NOW);
    expect(appts.cancelPackageAppointment).not.toHaveBeenCalledWith(953, expect.anything(), expect.anything());
    expect(repo.resolveSession).toHaveBeenCalledTimes(3);
    expect(repo.resolveSession).toHaveBeenCalledWith('s953', 'returned', NOW);
    expect(r).toMatchObject({ returned: 3, cancelledSwept: 3, consumed: 0, failed: 0 });
  });

  it('janji ditahan untuk persetujuan psikolog: dibiarkan, kuota tidak dikembalikan, peringatan dicatat', async () => {
    repo.listScheduledSessionsOfCancelledPurchases.mockResolvedValue([stuck(961)]);
    sessions.listSessionsByIds.mockResolvedValue([{ id: 961, status: 'PENDING' }]);
    approvals.findApproval.mockResolvedValue({ appointmentId: 961, state: 'AWAITING' });
    const r = await reconcilePackageSessions(NOW);
    expect(appts.cancelPackageAppointment).not.toHaveBeenCalled();
    expect(repo.resolveSession).not.toHaveBeenCalled();
    expect(log.logging.warn).toHaveBeenCalled();
    expect(r).toMatchObject({ returned: 0, cancelledSwept: 0, failed: 0 });
  });

  it('janji sudah check-in/check-out: dilewati dengan peringatan', async () => {
    repo.listScheduledSessionsOfCancelledPurchases.mockResolvedValue([stuck(971)]);
    sessions.listSessionsByIds.mockResolvedValue([{ id: 971, status: 'CHECK_OUT' }]);
    await reconcilePackageSessions(NOW);
    expect(repo.resolveSession).not.toHaveBeenCalled();
    expect(log.logging.warn).toHaveBeenCalled();
  });

  it('galat satu item dicatat dan tidak menghentikan sisanya; sesi tidak di-returned bila batal janji gagal', async () => {
    repo.listScheduledSessionsOfCancelledPurchases.mockResolvedValue([stuck(981), stuck(982)]);
    sessions.listSessionsByIds.mockResolvedValue([{ id: 981, status: 'BOOKED' }, { id: 982, status: 'BOOKED' }]);
    appts.cancelPackageAppointment.mockRejectedValueOnce(new Error('plugin down'));
    const r = await reconcilePackageSessions(NOW);
    expect(r).toMatchObject({ failed: 1, returned: 1, cancelledSwept: 1 });
    expect(repo.resolveSession).toHaveBeenCalledTimes(1);
    expect(repo.resolveSession).toHaveBeenCalledWith('s982', 'returned', NOW);
    expect(log.logging.error).toHaveBeenCalled();
  });

  it('sesi pembelian cancelled tidak diselesaikan lewat aturan batas waktu di sapuan utama', async () => {
    repo.listScheduledSessions.mockResolvedValue([]);
    await reconcilePackageSessions(NOW);
    expect(repo.listScheduledSessions).toHaveBeenCalledWith(500);
    expect(hooks.settlePackageSession).not.toHaveBeenCalled();
  });
});

describe('sesi tanpa janji, ulang konfirmasi, kunci lari', () => {
  it('sesi tanpa janji di KiviCare dihitung, dicatat, dan dilaporkan sebagai orphaned', async () => {
    repo.countScheduledSessionsWithoutAppointment.mockResolvedValue(3);
    const r = await reconcilePackageSessions(NOW);
    expect(r.orphaned).toBe(3);
    expect(log.logging.warn).toHaveBeenCalledWith(expect.stringContaining('tanpa janji'), expect.objectContaining({ metadata: { orphaned: 3 } }));
  });
  it('sesi main-loop tanpa janji di KiviCare: peringatan + dihitung skipped', async () => {
    repo.listScheduledSessions.mockResolvedValue([ses(901)]);
    sessions.listSessionsByIds.mockResolvedValue([]);
    const r = await reconcilePackageSessions(NOW);
    expect(r).toMatchObject({ skipped: 1, checked: 0, failed: 0 });
    expect(log.logging.warn).toHaveBeenCalled();
  });

  it('pembelian aktif tanpa konfirmasi: order lunas dimuat dan applyPaidSideEffectsPackage(justPaid:false) dipanggil; galat satu tidak menghentikan', async () => {
    repo.listActivePurchasesNeedingConfirmation.mockResolvedValue(['pa', 'pb', 'pc']);
    repo.findPaidOrderForPurchase.mockImplementation(async (id: string) => (id === 'pc' ? null : { id: `o-${id}`, wcOrderId: 1 }));
    paid.applyPaidSideEffectsPackage.mockRejectedValueOnce(new Error('smtp down'));
    const r = await reconcilePackageSessions(NOW);
    expect(paid.applyPaidSideEffectsPackage).toHaveBeenCalledTimes(2);
    expect(paid.applyPaidSideEffectsPackage).toHaveBeenCalledWith(expect.objectContaining({ id: 'o-pa' }), { justPaid: false }, NOW);
    expect(r).toMatchObject({ confirmationsRetried: 1, failed: 1 });
  });

  it('lari lain masih memegang kunci: tidak melakukan apa-apa dan tidak melepas kunci milik orang lain', async () => {
    repo.acquireReconcileLease.mockResolvedValue(null);
    const r = await reconcilePackageSessions(NOW);
    expect(r.lockedOut).toBe(true);
    expect(repo.listScheduledSessions).not.toHaveBeenCalled();
    expect(repo.releaseReconcileLease).not.toHaveBeenCalled();
  });

  it('kunci dilepas walau lari melempar galat', async () => {
    repo.listScheduledSessions.mockRejectedValue(new Error('db down'));
    await expect(reconcilePackageSessions(NOW)).rejects.toThrow('db down');
    expect(repo.releaseReconcileLease).toHaveBeenCalledWith('tok');
  });
});

describe('POST /api/v1/internal/package-sessions/reconcile', () => {
  const req = (secret?: string) =>
    new NextRequest('http://localhost/api/v1/internal/package-sessions/reconcile', {
      method: 'POST',
      headers: secret ? { 'x-cron-secret': secret } : {},
    });
  it('tanpa CRON_SECRET: 503, gagal tertutup', async () => {
    delete process.env.CRON_SECRET;
    expect((await POST(req('apa-saja'))).status).toBe(503);
  });
  it('rahasia salah: 401', async () => {
    process.env.CRON_SECRET = 'rahasia-cron';
    expect((await POST(req('salah'))).status).toBe(401);
  });
  it('rahasia benar: 200 dengan ringkasan', async () => {
    process.env.CRON_SECRET = 'rahasia-cron';
    const res = await POST(req('rahasia-cron'));
    expect(res.status).toBe(200);
    expect((await res.json()).data).toMatchObject({ checked: 4 });
  });
});

describe('sapuan pembelian yang dibatalkan staf (spec 2026-12-18 §2 butir 5)', () => {
  const CANCELLED_AT = new Date('2026-12-09T01:00:00Z'); // 08:00 WIB
  const staffRow = (appointmentId: number) => ({
    appointmentId: BigInt(appointmentId), purchaseItemId: 'it1', purchaseId: 'clpembelian000000000000001',
    cancelReason: 'staff', cancelledAt: CANCELLED_AT, purchasedAt: new Date('2026-12-01T01:00:00Z') as Date | null,
  });

  it('sesi yang sudah mulai saat dibatalkan diselesaikan dengan aturan biasa; yang belum mulai tetap dilepas', async () => {
    repo.listScheduledSessions.mockResolvedValue([]);
    repo.listScheduledSessionsOfCancelledPurchases.mockResolvedValue([staffRow(961), staffRow(962), staffRow(963), staffRow(964)]);
    sessions.listSessionsByIds.mockResolvedValue([
      { id: 961, status: 'CANCELLED', slotDate: '2026-12-08', startTime: '09:00:00', timezone: 'Asia/Jakarta' },
      { id: 962, status: 'CHECK_OUT', slotDate: '2026-12-09', startTime: '07:00:00', timezone: 'Asia/Jakarta' },
      { id: 963, status: 'BOOKED', slotDate: '2026-12-09', startTime: '07:30:00', timezone: 'Asia/Jakarta' },
      { id: 964, status: 'BOOKED', slotDate: '2026-12-12', startTime: '10:00:00', timezone: 'Asia/Jakarta' },
    ]);
    hooks.settlePackageSession.mockResolvedValue('consumed');
    const r = await reconcilePackageSessions(NOW);
    expect(hooks.settlePackageSession).toHaveBeenCalledWith(961, 'cancelled', NOW);
    expect(hooks.settlePackageSession).toHaveBeenCalledWith(962, 'checked_out', NOW);
    expect(hooks.settlePackageSession).toHaveBeenCalledTimes(2);
    expect(appts.cancelPackageAppointment).toHaveBeenCalledTimes(1);
    expect(appts.cancelPackageAppointment).toHaveBeenCalledWith(964, null, NOW);
    expect(r).toMatchObject({ consumed: 2, returned: 1, cancelledSwept: 1, failed: 0 });
  });

  it('menunggu persetujuan saat dibatalkan (refundnya sudah dihitung): dibatalkan dan returned walau jamnya lewat', async () => {
    repo.listScheduledSessions.mockResolvedValue([]);
    repo.listScheduledSessionsOfCancelledPurchases.mockResolvedValue([staffRow(966), staffRow(967)]);
    const started = { slotDate: '2026-12-09', startTime: '07:00:00', timezone: 'Asia/Jakarta' };
    sessions.listSessionsByIds.mockResolvedValue([
      { id: 966, status: 'PENDING', ...started }, // pembatalan lewat plugin gagal
      { id: 967, status: 'CANCELLED', ...started }, // janji batal, tapi sesinya gagal ditandai
    ]);
    approvals.findApprovals.mockResolvedValue(new Map([
      [966, { state: 'AWAITING', decidedAt: null }],
      [967, { state: 'CANCELLED', decidedAt: CANCELLED_AT }],
    ]));
    const r = await reconcilePackageSessions(NOW);
    expect(approvals.findApprovals).toHaveBeenCalledTimes(1);
    expect(appts.cancelPackageAppointment).toHaveBeenCalledTimes(1);
    expect(appts.cancelPackageAppointment).toHaveBeenCalledWith(966, null, NOW);
    expect(hooks.settlePackageSession).not.toHaveBeenCalled();
    expect(r).toMatchObject({ returned: 2, cancelledSwept: 2, consumed: 0, failed: 0 });
  });

  it('PENDING tanpa catatan persetujuan yang jamnya lewat (sudah direfund): dibatalkan dan returned', async () => {
    repo.listScheduledSessions.mockResolvedValue([]);
    repo.listScheduledSessionsOfCancelledPurchases.mockResolvedValue([staffRow(969)]);
    sessions.listSessionsByIds.mockResolvedValue([
      { id: 969, status: 'PENDING', slotDate: '2026-12-09', startTime: '07:00:00', timezone: 'Asia/Jakarta' },
    ]);
    const r = await reconcilePackageSessions(NOW);
    expect(appts.cancelPackageAppointment.mock.calls).toEqual([[969, null, NOW]]);
    expect(r).toMatchObject({ returned: 1, cancelledSwept: 1, consumed: 0 });
  });

  it('dibatalkan staf sebelum pernah lunas, masih menunggu persetujuan: dibatalkan; yang APPROVED tetap ditahan', async () => {
    repo.listScheduledSessions.mockResolvedValue([]);
    repo.listScheduledSessionsOfCancelledPurchases.mockResolvedValue([{ ...staffRow(970), purchasedAt: null }, { ...staffRow(971), purchasedAt: null }]);
    sessions.listSessionsByIds.mockResolvedValue([{ id: 970, status: 'PENDING', ...at() }, { id: 971, status: 'PENDING', ...at() }]);
    approvals.findApproval.mockImplementation(async (id: number) => ({ state: id === 970 ? 'AWAITING' : 'APPROVED' }));
    const r = await reconcilePackageSessions(NOW);
    expect(appts.cancelPackageAppointment.mock.calls).toEqual([[970, null, NOW]]);
    expect(r).toMatchObject({ returned: 1, cancelledSwept: 1 });
  });

  it('dibatalkan staf sebelum pernah lunas: sesi yang sudah lewat jam pun dilepas', async () => {
    repo.listScheduledSessions.mockResolvedValue([]);
    repo.listScheduledSessionsOfCancelledPurchases.mockResolvedValue([{ ...staffRow(968), purchasedAt: null }]);
    sessions.listSessionsByIds.mockResolvedValue([
      { id: 968, status: 'PENDING', slotDate: '2026-12-09', startTime: '07:00:00', timezone: 'Asia/Jakarta' },
    ]);
    const r = await reconcilePackageSessions(NOW);
    expect(appts.cancelPackageAppointment).toHaveBeenCalledWith(968, null, NOW);
    expect(r).toMatchObject({ returned: 1, consumed: 0 });
  });

  it('di-check-out sebelum jam mulainya: tetap consumed, tidak tertahan di jendela sapuan', async () => {
    repo.listScheduledSessions.mockResolvedValue([]);
    repo.listScheduledSessionsOfCancelledPurchases.mockResolvedValue([staffRow(965)]);
    sessions.listSessionsByIds.mockResolvedValue([
      { id: 965, status: 'CHECK_OUT', slotDate: '2026-12-09', startTime: '08:10:00', timezone: 'Asia/Jakarta' },
    ]);
    hooks.settlePackageSession.mockResolvedValue('consumed');
    const r = await reconcilePackageSessions(NOW);
    expect(hooks.settlePackageSession).toHaveBeenCalledWith(965, 'checked_out', NOW);
    expect(r).toMatchObject({ consumed: 1, returned: 0, cancelledSwept: 0 });
  });
});

describe('fase 3: selesai, kedaluwarsa, dan pengingat (spec 2026-12-18 §3)', () => {
  const DAY = 86_400_000;
  const active = (id: string, items: unknown[], over: Record<string, unknown> = {}) => ({ id, status: 'active', items, ...over });

  beforeEach(() => {
    repo.listScheduledSessions.mockResolvedValue([]);
    repo.listStaleUnpaidPurchaseIds.mockResolvedValue([]);
  });

  it('selesai: hanya yang setiap itemnya consumed sebanyak quantity; dijalankan sebelum kedaluwarsa', async () => {
    repo.listFullyConsumedActivePurchaseIds.mockResolvedValue(['clselesai0000000000000001', 'clbelum00000000000000001']);
    repo.findPurchase.mockImplementation(async (id: string) =>
      id.startsWith('clselesai')
        ? active(id, [{ quantity: 1, sessions: [{ status: 'consumed' }] }])
        : active(id, [{ quantity: 2, sessions: [{ status: 'consumed' }] }]),
    );
    repo.listExpiredActivePurchaseIds.mockResolvedValue(['clkedaluwarsa000000000001']);
    const r = await reconcilePackageSessions(NOW);
    expect(repo.completePurchase).toHaveBeenCalledTimes(1);
    expect(repo.completePurchase).toHaveBeenCalledWith('clselesai0000000000000001');
    expect(repo.listExpiredActivePurchaseIds).toHaveBeenCalledWith(NOW, 100);
    expect(repo.expirePurchase).toHaveBeenCalledWith('clkedaluwarsa000000000001', NOW);
    expect(repo.completePurchase.mock.invocationCallOrder[0]).toBeLessThan(repo.expirePurchase.mock.invocationCallOrder[0]);
    expect(r).toMatchObject({ completed: 1, expired: 1, failed: 0 });
    expect(log.logging.audit).toHaveBeenCalledWith('package_purchase.completed', expect.objectContaining({ resourceId: 'clselesai0000000000000001' }));
    expect(log.logging.audit).toHaveBeenCalledWith('package_purchase.expired', expect.objectContaining({ resourceId: 'clkedaluwarsa000000000001' }));
  });

  it('kedaluwarsa yang kalah balapan tidak dihitung; satu pembelian gagal hanya dicatat', async () => {
    repo.listExpiredActivePurchaseIds.mockResolvedValue(['cla00000000000000000000001', 'clb00000000000000000000001', 'clc00000000000000000000001']);
    repo.expirePurchase.mockResolvedValueOnce(false).mockRejectedValueOnce(new Error('db')).mockResolvedValueOnce(true);
    const r = await reconcilePackageSessions(NOW);
    expect(r).toMatchObject({ expired: 1, failed: 1 });
  });

  it('pengingat: H-14 dan H-3 bersamaan → satu email, keduanya ditandai SETELAH terkirim', async () => {
    const p = active('clingat00000000000000001', [{ quantity: 2, sessions: [] }], {
      expiresAt: new Date(NOW.getTime() + 2 * DAY), reminder14SentAt: null, reminder3SentAt: null,
    });
    repo.listReminderCandidates.mockResolvedValue([p]);
    const r = await reconcilePackageSessions(NOW);
    expect(repo.listReminderCandidates).toHaveBeenCalledWith(NOW, 100);
    expect(reminders.deliverPackageReminder).toHaveBeenCalledTimes(1);
    expect(repo.markRemindersSent).toHaveBeenCalledWith(p.id, ['h14', 'h3'], NOW);
    expect(reminders.deliverPackageReminder.mock.invocationCallOrder[0]).toBeLessThan(repo.markRemindersSent.mock.invocationCallOrder[0]);
    expect(r.remindersSent).toBe(1);
  });

  it('kirim gagal: tidak ditandai (dicoba jam berikutnya); klien tanpa email: ditandai, tidak dihitung', async () => {
    const p = (id: string) =>
      active(id, [{ quantity: 2, sessions: [] }], { expiresAt: new Date(NOW.getTime() + 10 * DAY), reminder14SentAt: null, reminder3SentAt: null });
    repo.listReminderCandidates.mockResolvedValue([p('clgagal00000000000000001'), p('cltanpaemail0000000000001')]);
    reminders.deliverPackageReminder.mockResolvedValueOnce('failed').mockResolvedValueOnce('no_email');
    const r = await reconcilePackageSessions(NOW);
    expect(repo.markRemindersSent).toHaveBeenCalledTimes(1);
    expect(repo.markRemindersSent).toHaveBeenCalledWith('cltanpaemail0000000000001', ['h14'], NOW);
    expect(r.remindersSent).toBe(0);
  });

  it('kandidat yang ternyata belum jatuh tempo (masa berlaku tanpa sisa, dsb.) dilewati tanpa email', async () => {
    repo.listReminderCandidates.mockResolvedValue([
      active('clhabis00000000000000001', [{ quantity: 1, sessions: [{ status: 'scheduled' }] }], {
        expiresAt: new Date(NOW.getTime() + 2 * DAY), reminder14SentAt: null, reminder3SentAt: null,
      }),
    ]);
    await reconcilePackageSessions(NOW);
    expect(reminders.deliverPackageReminder).not.toHaveBeenCalled();
  });

  it('langkah yang gagal total hanya menambah failed', async () => {
    repo.listExpiredActivePurchaseIds.mockRejectedValue(new Error('db down'));
    const r = await reconcilePackageSessions(NOW);
    expect(r.failed).toBe(1);
    expect(log.logging.error).toHaveBeenCalled();
  });
});
