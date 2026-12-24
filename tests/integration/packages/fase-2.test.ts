// tests/integration/packages/fase-2.test.ts
/**
 * Paket sesi fase 2 di MySQL uji: kunci kuota (dua penjadwalan bersamaan), SQL fase 2,
 * dan nilai laporan. Bagian SQL dan laporan ditambahkan di Task 6 dan Task 10.
 *
 * Spec: docs/superpowers/specs/2026-12-08-paket-sesi-design.md §1, §5, §7
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Prisma } from '@prisma/client';
import { prisma } from '@/lib/db';
import { assertTestDb } from '../../billing/fixtures';
import { idBlock } from '../../helpers/id-blocks';
import { acquireReconcileLease, releaseReconcileLease, listActivePurchasesNeedingConfirmation, markConfirmationSent, activatePurchase, insertPurchase, countScheduledSessionsWithoutAppointment, listScheduledSessions, listScheduledSessionsOfCancelledPurchases, recordSession, resolveSession, cancelPendingPurchase, cancelActivePurchaseLocked } from '@/repositories/package-purchases.repo';
import { getRevenueChart, getStatistics } from '@/services/billing/dashboard.service';
import { claimIdempotencyKey, completeIdempotencyKeyForPurchase } from '@/services/public/booking-idempotency.service';

const { BASE, END } = idBlock('integration/packages/fase-2.test.ts');
const D = BigInt(BASE + 1);
const C = BigInt(BASE + 2);

async function wipe() {
  assertTestDb();
  await prisma.sessionApproval.deleteMany({ where: { doctorWpUserId: D } });
  await prisma.$executeRawUnsafe('DELETE FROM wp_kc_appointments WHERE doctor_id = ?', Number(D));
  await prisma.paymentOrder.deleteMany({ where: { wcOrderId: { gte: BASE, lt: END } } });
  await prisma.packagePurchase.deleteMany({ where: { doctorId: { gte: BigInt(BASE), lt: BigInt(END) } } });
  await prisma.servicePackage.deleteMany({ where: { doctorId: { gte: BigInt(BASE), lt: BigInt(END) } } });
}

let packageId = '';

beforeAll(async () => {
  await wipe();
  const pkg = await prisma.servicePackage.create({
    data: { doctorId: D, clinicId: C, name: 'Paket Uji Fase 2', description: null, price: 1500000, priceUsd: null, validityDays: 90, createdBy: 'paket-uji' },
  });
  packageId = pkg.id;
});
afterAll(wipe);

async function purchaseWith(items: Array<{ quantity: number; allocatedAmount: string; allocatedLast: string }>) {
  return insertPurchase(
    { packageId, patientId: BigInt(BASE + 20), doctorId: D, clinicId: C, packageName: 'Paket Uji Fase 2', price: 1500000, priceUsd: null, currency: 'IDR', validityDays: 90 },
    items.map((it, i) => ({
      mappingId: BigInt(BASE + 100 + i), serviceId: BigInt(BASE + 200 + i), serviceName: `Layanan ${i}`, durationMinutes: 60,
      quantity: it.quantity, normalPrice: new Prisma.Decimal(it.allocatedAmount), allocatedAmount: new Prisma.Decimal(it.allocatedAmount),
      allocatedLast: new Prisma.Decimal(it.allocatedLast), sortOrder: i,
    })),
  );
}

describe('kunci kuota', () => {
  it('pembelian baru: pending_payment, hash token tersimpan (64 hex)', async () => {
    const p = await purchaseWith([{ quantity: 1, allocatedAmount: '1500000', allocatedLast: '1500000' }]);
    expect(p.status).toBe('pending_payment');
    expect(p.scheduleTokenHash).toMatch(/^[0-9a-f]{64}$/);
    expect(p.items).toHaveLength(1);
  });

  it('dua penjadwalan bersamaan untuk kuota terakhir: tepat satu lolos', async () => {
    const p = await purchaseWith([{ quantity: 1, allocatedAmount: '1500000', allocatedLast: '1500000' }]);
    const itemId = p.items[0].id;
    const [a, b] = await Promise.all([
      recordSession({ purchaseItemId: itemId, appointmentId: BASE + 31, origin: 'link', openStatuses: ['pending_payment'] }),
      recordSession({ purchaseItemId: itemId, appointmentId: BASE + 32, origin: 'link', openStatuses: ['pending_payment'] }),
    ]);
    expect([a.ok, b.ok].filter(Boolean)).toHaveLength(1);
    expect(a.ok ? b : a).toEqual({ ok: false, reason: 'quota_exhausted' });
    expect(await prisma.packagePurchaseSession.count({ where: { purchaseItemId: itemId } })).toBe(1);
  });

  it('sesi returned tidak memakai kuota', async () => {
    const p = await purchaseWith([{ quantity: 1, allocatedAmount: '1500000', allocatedLast: '1500000' }]);
    const first = await recordSession({ purchaseItemId: p.items[0].id, appointmentId: BASE + 41, origin: 'checkout', openStatuses: ['pending_payment'] });
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    expect(await resolveSession(first.session.id, 'returned', new Date())).toBe(true);
    expect(await resolveSession(first.session.id, 'consumed', new Date())).toBe(false);
    const again = await recordSession({ purchaseItemId: p.items[0].id, appointmentId: BASE + 42, origin: 'link', openStatuses: ['pending_payment'] });
    expect(again.ok).toBe(true);
  });

  it('nilai sesi: sesi terakhir item terakhir menanggung sisa pembulatan', async () => {
    const p = await purchaseWith([
      { quantity: 1, allocatedAmount: '285714', allocatedLast: '285714' },
      { quantity: 2, allocatedAmount: '404761', allocatedLast: '404764' },
    ]);
    const s1 = await recordSession({ purchaseItemId: p.items[1].id, appointmentId: BASE + 51, origin: 'checkout', openStatuses: ['pending_payment'] });
    const s2 = await recordSession({ purchaseItemId: p.items[1].id, appointmentId: BASE + 52, origin: 'checkout', openStatuses: ['pending_payment'] });
    const s3 = await recordSession({ purchaseItemId: p.items[0].id, appointmentId: BASE + 53, origin: 'checkout', openStatuses: ['pending_payment'] });
    expect([s1, s2, s3].map((s) => (s.ok === true ? s.session.amount.toFixed(0) : (s as { reason: string }).reason))).toEqual(['404761', '404764', '285714']);
  });

  it('status pembelian di luar openStatuses ditolak', async () => {
    const p = await purchaseWith([{ quantity: 2, allocatedAmount: '750000', allocatedLast: '750000' }]);
    const r = await recordSession({ purchaseItemId: p.items[0].id, appointmentId: BASE + 61, origin: 'link', openStatuses: ['active'] });
    expect(r).toEqual({ ok: false, reason: 'purchase_not_open' });
  });
});

describe('listScheduledSessionsOfCancelledPurchases', () => {
  it('hanya sesi scheduled milik pembelian cancelled', async () => {
    const p = await purchaseWith([{ quantity: 2, allocatedAmount: '750000', allocatedLast: '750000' }]);
    await appointment(BASE + 71, 0);
    await appointment(BASE + 72, 0);
    const a = await recordSession({ purchaseItemId: p.items[0].id, appointmentId: BASE + 71, origin: 'checkout', openStatuses: ['pending_payment'] });
    const b = await recordSession({ purchaseItemId: p.items[0].id, appointmentId: BASE + 72, origin: 'checkout', openStatuses: ['pending_payment'] });
    expect(a.ok && b.ok).toBe(true);
    if (!a.ok || !b.ok) return;
    // sesi pembelian pending_payment lain tidak boleh ikut
    expect((await listScheduledSessionsOfCancelledPurchases(1000)).filter((r) => r.purchaseId === p.id)).toEqual([]);
    await resolveSession(b.session.id, 'returned', new Date());
    expect(await cancelPendingPurchase(p.id, 'unpaid', new Date())).toBe(true);
    const rows = (await listScheduledSessionsOfCancelledPurchases(1000)).filter((r) => r.purchaseId === p.id);
    expect(rows).toEqual([
      { appointmentId: BigInt(BASE + 71), purchaseItemId: p.items[0].id, purchaseId: p.id, cancelReason: 'unpaid', cancelledAt: expect.any(Date), purchasedAt: null },
    ]);
  });

  it('CHECK_OUT dan PENDING yang ditahan persetujuan hanya ikut untuk batal staf; belum pernah lunas: hanya yang AWAITING', async () => {
    const seen = async (base: number, cancel: (id: string) => Promise<unknown>) => {
      const p = await purchaseWith([{ quantity: 4, allocatedAmount: '375000', allocatedLast: '375000' }]);
      for (const [n, status, approval] of [[0, 3, null], [1, 2, 'AWAITING'], [2, 2, 'APPROVED'], [3, 4, null]] as const) {
        await appointment(base + n, status);
        if (approval) {
          await prisma.sessionApproval.create({
            data: { appointmentId: BigInt(base + n), doctorWpUserId: D, clinicId: C, state: approval, requestedAt: new Date() },
          });
        }
        await recordSession({ purchaseItemId: p.items[0].id, appointmentId: base + n, origin: 'checkout', openStatuses: ['pending_payment'] });
      }
      await cancel(p.id);
      return (await listScheduledSessionsOfCancelledPurchases(1000)).filter((r) => r.purchaseId === p.id).map((r) => Number(r.appointmentId) - base).sort();
    };
    const afterPaid = async (id: string) => {
      await activatePurchase(id, new Date(), null);
      await cancelActivePurchaseLocked(id, new Date(), () => new Prisma.Decimal(0));
    };
    expect(await seen(BASE + 310, afterPaid)).toEqual([0, 1, 2]);
    expect(await seen(BASE + 320, (id) => cancelPendingPurchase(id, 'staff', new Date()))).toEqual([1]);
    expect(await seen(BASE + 330, (id) => cancelPendingPurchase(id, 'unpaid', new Date()))).toEqual([]);
  });
});

async function appointment(id: number, status: number) {
  await prisma.$executeRawUnsafe(
    `INSERT INTO wp_kc_appointments
       (id, clinic_id, doctor_id, patient_id, appointment_start_date, appointment_start_time,
        appointment_end_date, appointment_end_time, appointment_timezone, visit_type, status, created_at)
     VALUES (?, ?, ?, ?, '2026-12-20', '09:00:00', '2026-12-20', '10:00:00', 'Asia/Jakarta', 'in_clinic', ?, NOW())`,
    id, Number(C), Number(D), BASE + 20, status,
  );
}

describe('jendela rekonsiliasi hanya berisi janji yang butuh tindakan', () => {
  it('listScheduledSessions melewati BOOKED/CHECK_IN dan pembelian cancelled; sapuan melewati janji ditahan dan berjalan', async () => {
    const p = await purchaseWith([{ quantity: 6, allocatedAmount: '250000', allocatedLast: '250000' }]);
    const statuses: Record<number, number> = { 301: 1, 302: 4, 303: 0, 304: 3, 305: 2, 306: 2 };
    const made: Record<number, string> = {};
    for (const [off, st] of Object.entries(statuses)) {
      const id = BASE + Number(off);
      await appointment(id, st);
      const r = await recordSession({ purchaseItemId: p.items[0].id, appointmentId: id, origin: 'checkout', openStatuses: ['pending_payment'] });
      expect(r.ok).toBe(true);
      if (r.ok) made[Number(off)] = r.session.id;
    }
    const mine = async () =>
      (await listScheduledSessions(100000)).filter((r) => r.purchaseItem.purchaseId === p.id).map((r) => Number(r.appointmentId) - BASE).sort();
    // BOOKED (301) dan CHECK_IN (302) bukan urusan rekonsiliasi; CANCELLED/CHECK_OUT/PENDING ya.
    // 305 (PENDING ditahan AWAITING) tidak ikut; APPROVED tetap ikut.
    await prisma.sessionApproval.create({
      data: { appointmentId: BigInt(BASE + 305), doctorWpUserId: D, clinicId: C, state: 'AWAITING', requestedAt: new Date() },
    });
    await prisma.sessionApproval.create({
      data: { appointmentId: BigInt(BASE + 306), doctorWpUserId: D, clinicId: C, state: 'APPROVED', requestedAt: new Date() },
    });
    expect(await mine()).toEqual([303, 304, 306]);

    // Pembelian cancelled keluar dari daftar utama dan masuk sapuan.
    await prisma.sessionApproval.deleteMany({ where: { appointmentId: BigInt(BASE + 306) } });
    expect(await cancelPendingPurchase(p.id, 'unpaid', new Date())).toBe(true);
    expect(await mine()).toEqual([]);
    const swept = (await listScheduledSessionsOfCancelledPurchases(100000))
      .filter((r) => r.purchaseId === p.id)
      .map((r) => Number(r.appointmentId) - BASE)
      .sort();
    // CHECK_IN (302), CHECK_OUT (304), dan PENDING yang ditahan (305) tidak ikut.
    expect(swept).toEqual([301, 303, 306]);
  });
});

describe('countScheduledSessionsWithoutAppointment', () => {
  it('menghitung sesi scheduled yang janjinya tidak ada di KiviCare', async () => {
    const p = await purchaseWith([{ quantity: 1, allocatedAmount: '100000', allocatedLast: '100000' }]);
    const before = await countScheduledSessionsWithoutAppointment(100000);
    await recordSession({ purchaseItemId: p.items[0].id, appointmentId: BASE + 391, origin: 'checkout', openStatuses: ['pending_payment'] });
    expect(await countScheduledSessionsWithoutAppointment(100000)).toBe(before + 1);
  });
});

describe('SQL fase 2', () => {
  it('booking_idempotency_keys punya kolom packagePurchaseId', async () => {
    const cols = await prisma.$queryRawUnsafe<Array<{ COLUMN_NAME: string }>>(
      `SELECT COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'booking_idempotency_keys' AND COLUMN_NAME = 'packagePurchaseId'`,
    );
    expect(cols).toHaveLength(1);
  });

  it('package_purchases punya kolom confirmationSentAt (datetime NULL)', async () => {
    const cols = await prisma.$queryRawUnsafe<Array<{ IS_NULLABLE: string; DATA_TYPE: string }>>(
      `SELECT IS_NULLABLE, DATA_TYPE FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'package_purchases' AND COLUMN_NAME = 'confirmationSentAt'`,
    );
    expect(cols).toHaveLength(1);
    expect(cols[0].IS_NULLABLE).toBe('YES');
  });

  it('kunci idempotency menyimpan lalu me-replay pembelian paket', async () => {
    const key = `paket-uji-${BASE}`;
    await prisma.bookingIdempotencyKey.deleteMany({ where: { key } });
    expect(await claimIdempotencyKey(key, 'f'.repeat(64))).toEqual({ kind: 'claimed' });
    await completeIdempotencyKeyForPurchase(key, 'clpaket0000000000000000009');
    expect(await claimIdempotencyKey(key, 'f'.repeat(64))).toEqual({
      kind: 'replay',
      appointmentId: 0,
      packagePurchaseId: 'clpaket0000000000000000009',
    });
    await prisma.bookingIdempotencyKey.deleteMany({ where: { key } });
  });
});

describe('laporan: tagihan sesi paket senilai alokasinya', () => {
  const APPT_IDR = BASE + 710;
  const APPT_USD = BASE + 711;

  beforeAll(async () => {
    await prisma.$executeRawUnsafe(`DELETE FROM wp_kc_bills WHERE id >= ? AND id < ?`, BASE, END);
    const idr = await purchaseWith([{ quantity: 3, allocatedAmount: '404761', allocatedLast: '404764' }]);
    await recordSession({ purchaseItemId: idr.items[0].id, appointmentId: APPT_IDR, origin: 'checkout', openStatuses: ['pending_payment'] });
    const usd = await insertPurchase(
      { packageId, patientId: BigInt(BASE + 20), doctorId: D, clinicId: C, packageName: 'Paket USD', price: 1440000, priceUsd: new Prisma.Decimal('90.00'), currency: 'USD', validityDays: null },
      [{
        mappingId: BigInt(BASE + 150), serviceId: BigInt(BASE + 250), serviceName: 'Konseling', durationMinutes: 60, quantity: 1,
        normalPrice: new Prisma.Decimal('25.00'), allocatedAmount: new Prisma.Decimal('23.68'), allocatedLast: new Prisma.Decimal('23.68'), sortOrder: 0,
      }],
    );
    await recordSession({ purchaseItemId: usd.items[0].id, appointmentId: APPT_USD, origin: 'checkout', openStatuses: ['pending_payment'] });
    // pembelian harus lunas (active) agar sesinya dihitung pendapatan
    await prisma.packagePurchase.updateMany({ where: { id: { in: [idr.id, usd.id] } }, data: { status: 'active' } });
    await prisma.$executeRawUnsafe(
      `INSERT INTO wp_kc_bills (id, encounter_id, appointment_id, actual_amount, status, payment_status, created_at, clinic_id)
       VALUES (?, ?, ?, ?, 1, 'unpaid', '2026-12-10 12:00:00', ?), (?, ?, ?, ?, 1, 'unpaid', '2026-12-10 12:00:00', ?)`,
      BASE + 700, BASE + 720, APPT_IDR, '425000.00', Number(C),
      BASE + 701, BASE + 721, APPT_USD, '400000.00', Number(C),
    );
  });
  afterAll(async () => {
    await prisma.$executeRawUnsafe(`DELETE FROM wp_kc_bills WHERE id >= ? AND id < ?`, BASE, END);
  });

  it('pendapatan = nilai alokasi sesi (USD dikonversi proporsional), tagihannya dihitung lunas', async () => {
    const stats = await getStatistics({ limit: 10, period: 'month' }, { clinicId: C });
    expect(stats.bills).toBe(2);
    expect(stats.paid_bills).toBe(2);
    expect(stats.revenue).toBe(404761 + 378880);
    expect(stats.billed).toBe(404761 + 378880);
    const { chart } = await getRevenueChart({ limit: 10, period: 'month' }, { clinicId: C });
    expect(chart.find((r) => r.bucket === '2026-12')?.revenue).toBe(404761 + 378880);
  });
});

describe('laporan: pendapatan sesi paket hanya dari pembelian lunas', () => {
  const T = 800; // blok id terpisah dari describe di atas
  const ids = { ctlPaid: BASE + T, ctlUnpaid: BASE + T + 1, returned: BASE + T + 2, pending: BASE + T + 3, cancelled: BASE + T + 4, ok: BASE + T + 5, consumed: BASE + T + 6,
    staffConsumed: BASE + T + 7, staffReturned: BASE + T + 8, staffUnpaid: BASE + T + 9, unpaidConsumed: BASE + T + 10 };
  const CL = BigInt(BASE + 3); // klinik sendiri supaya angkanya terpisah
  const D2 = BigInt(BASE + 4);

  async function session(appt: number, purchaseStatus: string, sessionStatus: string, over: { cancelReason?: string; purchasedAt?: Date } = {}) {
    const p = await insertPurchase(
      { packageId, patientId: BigInt(BASE + 20), doctorId: D2, clinicId: CL, packageName: 'Paket Ketat', price: 1500000, priceUsd: null, currency: 'IDR', validityDays: 90 },
      [{ mappingId: BigInt(BASE + 160), serviceId: BigInt(BASE + 260), serviceName: 'Konseling', durationMinutes: 60, quantity: 3,
         normalPrice: new Prisma.Decimal('500000'), allocatedAmount: new Prisma.Decimal('500000'), allocatedLast: new Prisma.Decimal('500000'), sortOrder: 0 }],
    );
    await prisma.packagePurchase.update({ where: { id: p.id }, data: { status: purchaseStatus, ...over } });
    const r = await recordSession({ purchaseItemId: p.items[0].id, appointmentId: appt, origin: 'checkout', openStatuses: ['pending_payment', 'active', 'completed', 'cancelled'] });
    if (r.ok !== true) throw new Error((r as { reason: string }).reason);
    await prisma.packagePurchaseSession.update({ where: { id: r.session.id }, data: { status: sessionStatus } });
  }

  async function bill(id: number, appt: number, amount: string, pay: string) {
    await prisma.$executeRawUnsafe(
      `INSERT INTO wp_kc_bills (id, encounter_id, appointment_id, actual_amount, status, payment_status, created_at, clinic_id)
       VALUES (?, ?, ?, ?, 1, ?, '2026-12-10 12:00:00', ?)`,
      id, id + 5000, appt, amount, pay, Number(CL),
    );
  }

  beforeAll(async () => {
    await prisma.$executeRawUnsafe(`DELETE FROM wp_kc_bills WHERE id >= ? AND id < ?`, BASE, END);
    await prisma.packagePurchase.deleteMany({ where: { doctorId: D2 } });
    await session(ids.returned, 'active', 'returned');
    await session(ids.pending, 'pending_payment', 'scheduled');
    await session(ids.cancelled, 'cancelled', 'scheduled');
    await session(ids.ok, 'active', 'scheduled');
    await session(ids.consumed, 'completed', 'consumed');
    // Dibatalkan staf setelah lunas: hanya sesi yang terpakai (tidak direfund) tetap pendapatan.
    const paidThenStaff = { cancelReason: 'staff', purchasedAt: new Date('2026-12-01T00:00:00Z') };
    await session(ids.staffConsumed, 'cancelled', 'consumed', paidThenStaff);
    await session(ids.staffReturned, 'cancelled', 'returned', paidThenStaff);
    // Tidak pernah lunas (atau dibayar setelah batal: purchasedAt tetap kosong): 0.
    await session(ids.staffUnpaid, 'cancelled', 'consumed', { cancelReason: 'staff' });
    await session(ids.unpaidConsumed, 'cancelled', 'consumed', { cancelReason: 'unpaid' });
    await bill(ids.ctlPaid, ids.ctlPaid, '300000.00', 'paid');
    await bill(ids.ctlUnpaid, ids.ctlUnpaid, '200000.00', 'unpaid');
    // tagihan paket sendiri 'paid' tetap tidak boleh dihitung bila sesinya tak memenuhi syarat
    await bill(ids.returned, ids.returned, '999000.00', 'paid');
    await bill(ids.pending, ids.pending, '999000.00', 'paid');
    await bill(ids.cancelled, ids.cancelled, '999000.00', 'paid');
    await bill(ids.ok, ids.ok, '999000.00', 'unpaid');
    await bill(ids.consumed, ids.consumed, '999000.00', 'unpaid');
    for (const id of [ids.staffConsumed, ids.staffReturned, ids.staffUnpaid, ids.unpaidConsumed]) await bill(id, id, '999000.00', 'paid');
  });
  afterAll(async () => {
    await prisma.$executeRawUnsafe(`DELETE FROM wp_kc_bills WHERE id >= ? AND id < ?`, BASE, END);
    await prisma.packagePurchase.deleteMany({ where: { doctorId: D2 } });
  });

  it('hanya tagihan biasa lunas + sesi paket lunas (aktif/selesai, terjadwal/terpakai) yang dihitung', async () => {
    const stats = await getStatistics({ limit: 10, period: 'month' }, { clinicId: CL });
    expect(stats.bills).toBe(11);
    // 300000 (biasa lunas) + 500000 (active+scheduled) + 500000 (completed+consumed) + 500000 (batal staf+consumed)
    expect(stats.revenue).toBe(1800000);
    expect(stats.paid_bills).toBe(4);
    const { chart } = await getRevenueChart({ limit: 10, period: 'month' }, { clinicId: CL });
    expect(chart.find((r) => r.bucket === '2026-12')?.revenue).toBe(1800000);
  });
});

describe('rekonsiliasi: konfirmasi tertunda dan lease', () => {
  async function paidOrder(purchaseId: string, wc: number, status = 'paid') {
    await prisma.paymentOrder.create({
      data: { source: 'package', packagePurchaseId: purchaseId, wcOrderId: wc, expectedAmount: 1500000, status, gateway: 'xendit', transactionId: 'tx-uji' },
    });
  }

  it('hanya pembelian active tanpa confirmationSentAt yang punya order lunas', async () => {
    const mk = () => purchaseWith([{ quantity: 1, allocatedAmount: '1500000', allocatedLast: '1500000' }]);
    const needs = await mk(); await activatePurchase(needs.id, new Date(), null); await paidOrder(needs.id, BASE + 901);
    const sent = await mk(); await activatePurchase(sent.id, new Date(), null); await paidOrder(sent.id, BASE + 902); await markConfirmationSent(sent.id, new Date());
    const unpaidOrder = await mk(); await activatePurchase(unpaidOrder.id, new Date(), null); await paidOrder(unpaidOrder.id, BASE + 903, 'pending');
    const pendingPurchase = await mk(); await paidOrder(pendingPurchase.id, BASE + 904);
    const noOrder = await mk(); await activatePurchase(noOrder.id, new Date(), null);
    const ids = await listActivePurchasesNeedingConfirmation(10000);
    expect(ids).toContain(needs.id);
    for (const p of [sent, unpaidOrder, pendingPurchase, noOrder]) expect(ids).not.toContain(p.id);
  });

  it('lease: yang kedua ditolak selagi pertama memegang; setelah dilepas bisa; lease basi diambil alih', async () => {
    await prisma.setting.deleteMany({ where: { key: 'lock:package-reconcile' } });
    const t0 = new Date();
    const a = await acquireReconcileLease(t0, 60_000);
    expect(a).toBeTruthy();
    expect(await acquireReconcileLease(t0, 60_000)).toBeNull();
    await releaseReconcileLease('bukan-pemilik');
    expect(await acquireReconcileLease(t0, 60_000)).toBeNull();
    await releaseReconcileLease(a!);
    const b = await acquireReconcileLease(t0, 60_000);
    expect(b).toBeTruthy();
    // basi: ttl negatif membuat updatedAt dianggap lewat batas
    const c = await acquireReconcileLease(t0, -60_000);
    expect(c).toBeTruthy();
    await releaseReconcileLease(c!);
    await prisma.setting.deleteMany({ where: { key: 'lock:package-reconcile' } });
  });
});
