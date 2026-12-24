// tests/integration/packages/fase-3.test.ts
/**
 * Paket sesi fase 3 di MySQL uji: SQL fase 3 dan backfill, penanda refund, alokasi tanpa selisih,
 * klaim pembayaran bersamaan, daftar staf beserta cakupannya, pembatalan staf yang berbarengan
 * dengan penjadwalan, dan kueri kandidat rekonsiliasi. Bagian-bagiannya ditambahkan Task 1, 2,
 * 5, 6, 8, dan 12.
 *
 * Spec: docs/superpowers/specs/2026-12-18-paket-sesi-fase-3-design.md §1, §3, §5, §6, §7
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { Prisma } from '@prisma/client';
import { prisma } from '@/lib/db';
import { assertTestDb } from '../../billing/fixtures';
import { idBlock } from '../../helpers/id-blocks';
import {
  activatePurchase,
  cancelActivePurchaseLocked,
  claimPackagePayment,
  completePurchase,
  deferStaleUnpaidPurchase,
  expirePurchase,
  insertPurchase,
  listExpiredActivePurchaseIds,
  listFullyConsumedActivePurchaseIds,
  listReminderCandidates,
  listScheduledSessions,
  listStaleUnpaidPurchaseIds,
  markPurchaseRefundDone,
  markRefundOwed,
  markRemindersSent,
  recordSession,
  releasePackagePaymentClaim,
  resolveSession,
  returnRefundedSession,
  type PurchaseRow,
} from '@/repositories/package-purchases.repo';
import { getStaffPurchase, listStaffPurchases } from '@/services/packages/staff.service';
import { cancelPurchaseByStaff } from '@/services/packages/staff-cancel.service';
import { staffPurchaseDetailSchema, staffPurchaseListQuerySchema, staffPurchaseRowSchema } from '@/services/packages/staff-validation';
import { PaymentAlreadyInitiatedError, createPaymentOrder, initiatePackagePayment, recoverStalePackagePayment } from '@/services/payments/payment.service';
import { cancelPurchaseIfUnpaid } from '@/services/packages/unpaid';
import { settlePackageSession } from '@/services/packages/session-hooks';

// Hanya panggilan plugin (WooCommerce, janji) dan Action Scheduler yang dipalsukan; DB-nya asli.
const wp = vi.hoisted(() => ({ createWcOrder: vi.fn(), wpRequestJson: vi.fn(), getWcOrderStatus: vi.fn() }));
vi.mock('@/lib/wp-endpoint', async (orig) => ({ ...(await orig<typeof import('@/lib/wp-endpoint')>()), ...wp }));
vi.mock('@/lib/jobs/client', () => ({ jobs: { enqueue: vi.fn(), cancel: vi.fn() } }));

const { BASE, END } = idBlock('integration/packages/fase-3.test.ts');
const D = BigInt(BASE + 1);
const C = BigInt(BASE + 2);
const PATIENT = BigInt(BASE + 20);

async function wipe() {
  assertTestDb();
  const ids = (
    await prisma.packagePurchase.findMany({ where: { doctorId: { gte: BigInt(BASE), lt: BigInt(END) } }, select: { id: true } })
  ).map((p) => p.id);
  for (const id of ids) {
    await prisma.bookingIdempotencyKey.deleteMany({ where: { key: { startsWith: `paket-bayar:${id}` } } });
    await prisma.bookingIdempotencyKey.deleteMany({ where: { key: { startsWith: `paket-staf:${id}:` } } });
  }
  await prisma.sessionApproval.deleteMany({ where: { doctorWpUserId: { gte: BigInt(BASE), lt: BigInt(END) } } });
  await prisma.$executeRawUnsafe('DELETE FROM wp_kc_appointments WHERE doctor_id >= ? AND doctor_id < ?', BASE, END);
  await prisma.paymentOrder.deleteMany({ where: { wcOrderId: { gte: BASE, lt: END } } });
  await prisma.packagePurchase.deleteMany({ where: { doctorId: { gte: BigInt(BASE), lt: BigInt(END) } } });
  await prisma.servicePackage.deleteMany({ where: { doctorId: { gte: BigInt(BASE), lt: BigInt(END) } } });
  await prisma.kcUserMeta.deleteMany({ where: { userId: { gte: BigInt(BASE), lt: BigInt(END) } } });
  await prisma.kcUser.deleteMany({ where: { id: { gte: BigInt(BASE), lt: BigInt(END) } } });
}

let packageId = '';

beforeAll(async () => {
  await wipe();
  const pkg = await prisma.servicePackage.create({
    data: { doctorId: D, clinicId: C, name: 'Paket Uji Fase 3', description: null, price: 1500000, priceUsd: null, validityDays: 90, createdBy: 'paket-uji-3' },
  });
  packageId = pkg.id;
});
afterAll(wipe);

type ItemSeed = { quantity: number; allocatedAmount: string; allocatedLast: string };

async function purchase(
  items: ItemSeed[] = [{ quantity: 2, allocatedAmount: '750000', allocatedLast: '750000' }],
  over: { doctorId?: bigint; clinicId?: bigint; patientId?: bigint } = {},
): Promise<PurchaseRow> {
  return insertPurchase(
    {
      packageId,
      patientId: over.patientId ?? PATIENT,
      doctorId: over.doctorId ?? D,
      clinicId: over.clinicId ?? C,
      packageName: 'Paket Uji Fase 3',
      price: 1500000,
      priceUsd: null,
      currency: 'IDR',
      validityDays: 90,
    },
    items.map((it, i) => ({
      mappingId: BigInt(BASE + 100 + i),
      serviceId: BigInt(BASE + 200 + i),
      serviceName: `Layanan ${i}`,
      durationMinutes: 60,
      quantity: it.quantity,
      normalPrice: new Prisma.Decimal(it.allocatedAmount),
      allocatedAmount: new Prisma.Decimal(it.allocatedAmount),
      allocatedLast: new Prisma.Decimal(it.allocatedLast),
      sortOrder: i,
    })),
  );
}

/** Klien WP dengan kapabilitas kiviCare_patient (dibaca findPatientsByIds / findPatientIdsMatching). */
async function seedWpPatient(id: number, name: string, email: string) {
  await prisma.kcUser.create({
    data: { id: BigInt(id), userLogin: `paket3-${id}`, userEmail: email, displayName: name, userRegistered: new Date() },
  });
  await prisma.kcUserMeta.createMany({
    data: [
      { userId: BigInt(id), metaKey: 'wp_capabilities', metaValue: 'a:1:{s:16:"kiviCare_patient";b:1;}' },
      { userId: BigInt(id), metaKey: 'first_name', metaValue: name.split(' ')[0] },
      { userId: BigInt(id), metaKey: 'last_name', metaValue: name.split(' ').slice(1).join(' ') },
    ],
  });
}

describe('SQL fase 3', () => {
  it('enam kolom baru di package_purchases dengan tipe yang benar', async () => {
    const cols = await prisma.$queryRawUnsafe<Array<{ COLUMN_NAME: string; COLUMN_TYPE: string; IS_NULLABLE: string; COLUMN_DEFAULT: string | null }>>(
      `SELECT COLUMN_NAME, COLUMN_TYPE, IS_NULLABLE, COLUMN_DEFAULT FROM information_schema.COLUMNS
        WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'package_purchases'
          AND COLUMN_NAME IN ('refundStatus','refundNote','refundedAt','refundClosedBy','reminder14SentAt','reminder3SentAt')`,
    );
    const by = Object.fromEntries(cols.map((c) => [c.COLUMN_NAME, c]));
    expect(Object.keys(by).sort()).toEqual(['refundClosedBy', 'refundNote', 'refundStatus', 'refundedAt', 'reminder14SentAt', 'reminder3SentAt']);
    expect(by.refundStatus).toMatchObject({ COLUMN_TYPE: 'varchar(10)', IS_NULLABLE: 'NO', COLUMN_DEFAULT: 'NONE' });
    expect(by.refundNote).toMatchObject({ COLUMN_TYPE: 'varchar(500)', IS_NULLABLE: 'YES' });
    expect(by.refundedAt).toMatchObject({ COLUMN_TYPE: 'datetime(3)', IS_NULLABLE: 'YES' });
    expect(by.refundClosedBy.COLUMN_TYPE).toMatch(/^bigint(\(20\))? unsigned$/);
    expect(by.refundClosedBy.IS_NULLABLE).toBe('YES');
    expect(by.reminder14SentAt).toMatchObject({ COLUMN_TYPE: 'datetime(3)', IS_NULLABLE: 'YES' });
    expect(by.reminder3SentAt).toMatchObject({ COLUMN_TYPE: 'datetime(3)', IS_NULLABLE: 'YES' });
  });

  it('indeks refundStatus ada', async () => {
    const idx = await prisma.$queryRawUnsafe<Array<{ INDEX_NAME: string }>>(
      `SELECT INDEX_NAME FROM information_schema.STATISTICS
        WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'package_purchases' AND INDEX_NAME = 'package_purchases_refundStatus_idx'`,
    );
    expect(idx.length).toBeGreaterThan(0);
  });

  it('backfill: refundAmount terisi dan refundStatus NONE → NEEDED; yang lain tidak berubah', async () => {
    const owed = await purchase();
    await prisma.packagePurchase.update({
      where: { id: owed.id },
      data: { status: 'cancelled', refundAmount: new Prisma.Decimal(1500000), refundStatus: 'NONE' },
    });
    const clean = await purchase();
    const done = await purchase();
    await prisma.packagePurchase.update({
      where: { id: done.id },
      data: { status: 'cancelled', refundAmount: new Prisma.Decimal(1500000), refundStatus: 'DONE' },
    });
    // Batal staf tanpa refund (fase 3) menulis 0/NONE: backfill yang diulang tidak boleh menyentuhnya.
    const zero = await purchase();
    await prisma.packagePurchase.update({
      where: { id: zero.id },
      data: { status: 'cancelled', refundAmount: new Prisma.Decimal(0), refundStatus: 'NONE' },
    });
    const backfill = readFileSync(resolve(process.cwd(), 'prisma/manual/2026-12-18-paket-sesi-fase-3.sql'), 'utf8')
      .split('\n')
      .find((l) => l.startsWith('UPDATE'));
    expect(backfill).toBeDefined();
    const statusOf = async (id: string) => (await prisma.packagePurchase.findUniqueOrThrow({ where: { id } })).refundStatus;
    for (let run = 0; run < 2; run += 1) {
      await prisma.$executeRawUnsafe(backfill!.replace(/;\s*$/, ''));
      expect([await statusOf(owed.id), await statusOf(clean.id), await statusOf(done.id), await statusOf(zero.id)]).toEqual(['NEEDED', 'NONE', 'DONE', 'NONE']);
    }
  });
});

describe('markRefundOwed (fase 3)', () => {
  it('mengisi refundAmount dan refundStatus NEEDED, sekali saja', async () => {
    const p = await purchase();
    expect(await markRefundOwed(p.id, new Prisma.Decimal(1500000))).toBe(true);
    expect(await markRefundOwed(p.id, new Prisma.Decimal(1))).toBe(false);
    const row = await prisma.packagePurchase.findUniqueOrThrow({ where: { id: p.id } });
    expect(row.refundAmount?.toFixed(0)).toBe('1500000');
    expect(row.refundStatus).toBe('NEEDED');
  });
});

describe('alokasi tanpa selisih (recordSession, spec 2026-12-18 §5.2)', () => {
  it('penanggung sisa yang masih hidup tidak digandakan setelah sesi lain dikembalikan', async () => {
    const p = await purchase([{ quantity: 2, allocatedAmount: '749999', allocatedLast: '750001' }]);
    const item = p.items[0].id;
    const rec = (appointmentId: number) =>
      recordSession({ purchaseItemId: item, appointmentId, origin: 'link', openStatuses: ['pending_payment'] });
    const a = await rec(BASE + 31);
    const b = await rec(BASE + 32);
    if (!a.ok || !b.ok) throw new Error('setup gagal');
    expect([a.session.amount.toFixed(0), b.session.amount.toFixed(0)]).toEqual(['749999', '750001']);
    await resolveSession(a.session.id, 'returned', new Date());
    const c = await rec(BASE + 33);
    expect(c.ok && c.session.amount.toFixed(0)).toBe('749999');
    const live = await prisma.packagePurchaseSession.findMany({ where: { purchaseItemId: item, status: { not: 'returned' } } });
    expect(live.reduce((s, x) => s.add(x.amount), new Prisma.Decimal(0)).toFixed(0)).toBe('1500000');
  });
});

describe('inisiasi pembayaran bersamaan (spec 2026-12-18 §5.1)', () => {
  it('dua permintaan serentak: satu order WooCommerce; yang kalah PaymentAlreadyInitiatedError', async () => {
    process.env.APP_PUBLIC_URL = 'https://fe.test';
    const p = await purchase();
    let n = 0;
    wp.createWcOrder.mockReset();
    wp.createWcOrder.mockImplementation(async () => {
      await new Promise((r) => setTimeout(r, 150));
      n += 1;
      return { orderId: BASE + 500 + n, checkoutUrl: `https://pay.test/${n}`, chargedAmount: 1500000, chargedCurrency: 'IDR', fxRate: null };
    });
    const results = await Promise.allSettled([initiatePackagePayment(p.id, 'xendit'), initiatePackagePayment(p.id, 'xendit')]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const lost = results.find((r) => r.status === 'rejected') as PromiseRejectedResult;
    expect(lost.reason).toBeInstanceOf(PaymentAlreadyInitiatedError);
    expect(wp.createWcOrder).toHaveBeenCalledTimes(1);
    expect(await prisma.paymentOrder.count({ where: { packagePurchaseId: p.id } })).toBe(1);
    expect(await prisma.bookingIdempotencyKey.count({ where: { key: `paket-bayar:${p.id}` } })).toBe(0);
  });

  it('klaim segar menolak sampai lewat 6 menit; klaim basi (proses mati) diambil alih', async () => {
    const p = await purchase();
    const key = `paket-bayar:${p.id}`;
    const t0 = new Date();
    const at = (ms: number) => new Date(t0.getTime() + ms);
    const mine = { ok: true, key, token: expect.any(String) };
    expect(await claimPackagePayment(p.id, t0)).toEqual(mine);
    // Di atas ~300 d: fetch createWcOrder baru menyerah sendiri di situ.
    expect(await claimPackagePayment(p.id, at(5 * 60_000))).toEqual({ ok: false, reason: 'already_initiated' });
    expect(await claimPackagePayment(p.id, at(6 * 60_000 - 1000))).toEqual({ ok: false, reason: 'already_initiated' });
    expect(await claimPackagePayment(p.id, at(6 * 60_000 + 1000))).toEqual(mine);
    expect(await claimPackagePayment('clbelumpernahada000000001', t0)).toEqual({ ok: false, reason: 'not_found' });
  });

  it('melepas klaim hanya menghapus milik sendiri, bukan milik yang mengambil alih', async () => {
    const p = await purchase();
    const key = `paket-bayar:${p.id}`;
    const t0 = new Date();
    const lama = await claimPackagePayment(p.id, t0);
    const baru = await claimPackagePayment(p.id, new Date(t0.getTime() + 7 * 60_000));
    if (!('token' in lama) || !('token' in baru)) throw new Error('setup gagal');
    expect(baru.token).not.toBe(lama.token);
    await releasePackagePaymentClaim(key, lama.token);
    expect(await prisma.bookingIdempotencyKey.count({ where: { key } })).toBe(1);
    await releasePackagePaymentClaim(key, baru.token);
    expect(await prisma.bookingIdempotencyKey.count({ where: { key } })).toBe(0);
  });

  it('createWcOrder gagal sangat lama sesudah klaimnya diambil alih: klaim pengambil alih tetap ada', async () => {
    process.env.APP_PUBLIC_URL = 'https://fe.test';
    const p = await purchase();
    wp.createWcOrder.mockReset();
    wp.createWcOrder.mockImplementation(async () => {
      expect(await claimPackagePayment(p.id, new Date(Date.now() + 7 * 60_000))).toMatchObject({ ok: true });
      throw new Error('WC timeout');
    });
    await expect(initiatePackagePayment(p.id, 'xendit')).rejects.toThrow('WC timeout');
    expect(await prisma.bookingIdempotencyKey.count({ where: { key: `paket-bayar:${p.id}` } })).toBe(1);
  });
});

describe('order yang sudah ada menahan checkout kedua (sesudah klaim dilepas)', () => {
  it.each(['pending', 'paid'])('berurutan, order %s: ditolak tanpa order WooCommerce kedua', async (status) => {
    process.env.APP_PUBLIC_URL = 'https://fe.test';
    const p = await purchase();
    let n = status === 'pending' ? 600 : 650;
    wp.createWcOrder.mockReset();
    wp.createWcOrder.mockImplementation(async () => {
      n += 1;
      return { orderId: BASE + n, checkoutUrl: `https://pay.test/${n}`, chargedAmount: 1500000, chargedCurrency: 'IDR', fxRate: null };
    });
    await initiatePackagePayment(p.id, 'xendit');
    await prisma.paymentOrder.updateMany({ where: { packagePurchaseId: p.id }, data: { status } });
    await expect(initiatePackagePayment(p.id, 'xendit')).rejects.toBeInstanceOf(PaymentAlreadyInitiatedError);
    expect(wp.createWcOrder).toHaveBeenCalledTimes(1);
  });
});

describe('batal tak dibayar vs checkout yang sedang dibuka', () => {
  const statusOf = async (id: string) => (await prisma.packagePurchase.findUniqueOrThrow({ where: { id } })).status;

  it('klaim segar: tidak dibatalkan', async () => {
    const p = await purchase();
    const t0 = new Date();
    await claimPackagePayment(p.id, t0);
    expect(await cancelPurchaseIfUnpaid(p.id, 'unpaid', new Date(t0.getTime() + 5 * 60_000))).toBe(false);
    expect(await statusOf(p.id)).toBe('pending_payment');
  });

  it('klaim basi: dibatalkan', async () => {
    const p = await purchase();
    const t0 = new Date();
    await claimPackagePayment(p.id, t0);
    expect(await cancelPurchaseIfUnpaid(p.id, 'unpaid', new Date(t0.getTime() + 7 * 60_000))).toBe(true);
    expect(await statusOf(p.id)).toBe('cancelled');
  });

  it('berbarengan: klaim dan batal tidak pernah berhasil dua-duanya', async () => {
    for (let i = 0; i < 10; i += 1) {
      const p = await purchase();
      const now = new Date();
      const claim = () => claimPackagePayment(p.id, now);
      const cancel = () => cancelPurchaseIfUnpaid(p.id, 'unpaid', now);
      let claimed: Awaited<ReturnType<typeof claim>>;
      let cancelled: boolean;
      if (i % 2 === 0) [claimed, cancelled] = await Promise.all([claim(), cancel()]);
      else [cancelled, claimed] = await Promise.all([cancel(), claim()]);
      expect([claimed.ok, cancelled].filter(Boolean)).toHaveLength(1);
      expect(await statusOf(p.id)).toBe(cancelled ? 'cancelled' : 'pending_payment');
    }
  });
});

describe('daftar staf: filter dan cakupan di MySQL (spec 2026-12-18 §7)', () => {
  const D2 = BigInt(BASE + 3);
  const C2 = BigInt(BASE + 4);
  const P1 = BASE + 21;
  const P2 = BASE + 22;
  let a: PurchaseRow;
  let b: PurchaseRow;
  let c: PurchaseRow;

  beforeAll(async () => {
    await seedWpPatient(P1, 'Sekar Wangi', `sekar${P1}@uji.test`);
    await seedWpPatient(P2, 'Bima Sakti', `bima${P2}@uji.test`);
    a = await purchase(undefined, { patientId: BigInt(P1) });
    b = await purchase(undefined, { patientId: BigInt(P2), doctorId: D2 });
    c = await purchase(undefined, { patientId: BigInt(P2), doctorId: D2, clinicId: C2 });
    await activatePurchase(a.id, new Date(), null);
    await prisma.packagePurchase.update({
      where: { id: b.id },
      data: { status: 'cancelled', refundAmount: new Prisma.Decimal(1500000), refundStatus: 'NEEDED' },
    });
  });

  const ours = (p: { data: Array<{ id: string }> }) => p.data.map((r) => r.id).filter((id) => [a.id, b.id, c.id].includes(id)).sort();
  const list = (raw: Record<string, string>, scope: { clinicId: bigint | null; doctorId: bigint | null }) =>
    listStaffPurchases(staffPurchaseListQuerySchema.parse(raw), { ...scope, empty: false });

  it('super melihat ketiganya; admin klinik C hanya a dan b; psikolog D2 hanya b dan c', async () => {
    expect(ours(await list({}, { clinicId: null, doctorId: null }))).toEqual([a.id, b.id, c.id].sort());
    expect(ours(await list({}, { clinicId: C, doctorId: null }))).toEqual([a.id, b.id].sort());
    expect(ours(await list({ doctorId: String(D) }, { clinicId: null, doctorId: D2 }))).toEqual([b.id, c.id].sort());
  });

  it('filter status, refund, patientId, dan q (nama atau email klien)', async () => {
    const all = { clinicId: null, doctorId: null };
    expect(ours(await list({ status: 'active' }, all))).toEqual([a.id]);
    expect(ours(await list({ refund: 'needed' }, all))).toEqual([b.id]);
    expect(ours(await list({ patientId: String(P2) }, all))).toEqual([b.id, c.id].sort());
    expect(ours(await list({ q: 'Sekar' }, all))).toEqual([a.id]);
    expect(ours(await list({ q: `bima${P2}@uji` }, all))).toEqual([b.id, c.id].sort());
    const row = (await list({ q: 'Sekar' }, all)).data.find((r) => r.id === a.id)!;
    expect(staffPurchaseRowSchema.parse(row)).toEqual(row);
    expect(row.buyer).toEqual({ patientId: P1, name: 'Sekar Wangi', email: `sekar${P1}@uji.test`, mobile: null });
  });
});

describe('batal staf berbarengan dengan penjadwalan (spec 2026-12-18 §6)', () => {
  it('kunci baris: yang menang konsisten — sesi tercatat ikut terbaca, atau penjadwalan mendapat purchase_not_open', async () => {
    for (let k = 0; k < 6; k++) {
      const p = await purchase();
      expect(await activatePurchase(p.id, new Date(), null)).toBe(true);
      const appt = BASE + 600 + k;
      const [cancelled, rec] = await Promise.all([
        cancelActivePurchaseLocked(p.id, new Date(), () => new Prisma.Decimal(0)),
        recordSession({ purchaseItemId: p.items[0].id, appointmentId: appt, origin: 'link', openStatuses: ['active'] }),
      ]);
      expect(cancelled.ok).toBe(true);
      if (!cancelled.ok) continue;
      const seen = cancelled.purchase.items.flatMap((i) => i.sessions.map((s) => Number(s.appointmentId)));
      if (rec.ok) {
        expect(seen).toContain(appt);
      } else {
        expect(rec).toEqual({ ok: false, reason: 'purchase_not_open' });
        expect(await prisma.packagePurchaseSession.count({ where: { appointmentId: BigInt(appt) } })).toBe(0);
      }
    }
  });

  it('refund dihitung SETELAH menunggu kunci: sesi yang baru dicatat pemegang kunci ikut terbaca', async () => {
    const p = await purchase();
    await activatePurchase(p.id, new Date(), null);
    const appt = BASE + 620;
    let seen: number[] = [];
    let cancelling: ReturnType<typeof cancelActivePurchaseLocked>;
    await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM package_purchases WHERE id = ${p.id} FOR UPDATE`;
      cancelling = cancelActivePurchaseLocked(p.id, new Date(), (locked) => {
        seen = locked.items.flatMap((i) => i.sessions.map((s) => Number(s.appointmentId)));
        return new Prisma.Decimal(0);
      });
      await new Promise((r) => setTimeout(r, 300));
      await tx.packagePurchaseSession.create({
        data: { purchaseItemId: p.items[0].id, appointmentId: BigInt(appt), status: 'scheduled', amount: new Prisma.Decimal(750000), origin: 'link' },
      });
    });
    expect((await cancelling!).ok).toBe(true);
    expect(seen).toEqual([appt]);
  });

  it('status, alasan, dan refund ditulis bersama; refund 0 tetap tercatat dan menutup jalur dibayar-setelah-batal', async () => {
    const p = await purchase();
    await activatePurchase(p.id, new Date(), null);
    const r = await cancelActivePurchaseLocked(p.id, new Date(), () => new Prisma.Decimal(750000));
    expect(r.ok && [r.purchase.status, r.purchase.cancelReason, r.purchase.refundStatus, r.purchase.refundAmount?.toFixed(0)]).toEqual([
      'cancelled', 'staff', 'NEEDED', '750000',
    ]);
    expect(await cancelActivePurchaseLocked(p.id, new Date(), () => new Prisma.Decimal(1))).toEqual({ ok: false, status: 'cancelled' });
    expect(await markRefundOwed(p.id, new Prisma.Decimal(1500000))).toBe(false);

    const q = await purchase();
    await activatePurchase(q.id, new Date(), null);
    const zero = await cancelActivePurchaseLocked(q.id, new Date(), () => new Prisma.Decimal(0));
    expect(zero.ok && [zero.purchase.refundStatus, zero.purchase.refundAmount?.toFixed(0)]).toEqual(['NONE', '0']);
    expect(await markRefundOwed(q.id, new Prisma.Decimal(1500000))).toBe(false);
  });
});

describe('returnRefundedSession', () => {
  it('consumed → returned; sesi scheduled dan returned tidak disentuh', async () => {
    const p = await purchase([{ quantity: 2, allocatedAmount: '750000', allocatedLast: '750000' }]);
    const rec = await recordSession({ purchaseItemId: p.items[0].id, appointmentId: BASE + 690, origin: 'link', openStatuses: ['pending_payment'] });
    if (!rec.ok) throw new Error('setup gagal');
    expect(await returnRefundedSession(rec.session.id, new Date())).toBe(false);
    await resolveSession(rec.session.id, 'consumed', new Date());
    expect(await returnRefundedSession(rec.session.id, new Date())).toBe(true);
    expect((await prisma.packagePurchaseSession.findUniqueOrThrow({ where: { id: rec.session.id } })).status).toBe('returned');
    expect(await returnRefundedSession(rec.session.id, new Date())).toBe(false);
  });
});

describe('batal staf ujung ke ujung: refundPreview = refund yang disimpan', () => {
  it('campuran consumed, sudah mulai, AWAITING lewat jam, check-in/out lebih awal, dan akan datang', async () => {
    const now = new Date('2026-12-18T03:00:00Z'); // 10:00 WIB
    const past = '2026-12-17';
    const future = '2026-12-22';
    const seeds = [
      { n: 0, date: past, status: 3, kept: true }, // consumed
      { n: 1, date: past, status: 1, kept: true }, // sudah mulai, terkonfirmasi
      { n: 2, date: past, status: 2, approval: true, kept: false }, // lewat jam, masih AWAITING
      { n: 3, date: future, status: 4, kept: true }, // check-in lebih awal
      { n: 4, date: future, status: 3, kept: true }, // check-out lebih awal
      { n: 5, date: future, status: 1, kept: false },
      { n: 6, date: future, status: 2, approval: true, kept: false },
      { n: 7, date: past, status: 2, kept: false }, // lewat jam, tidak pernah terkonfirmasi (PENDING tanpa catatan)
    ];
    const p = await purchase([{ quantity: 8, allocatedAmount: '187500', allocatedLast: '187500' }]);
    await activatePurchase(p.id, new Date('2026-12-01T03:00:00Z'), null);
    for (const s of seeds) {
      const id = BASE + 700 + s.n;
      await prisma.$executeRawUnsafe(
        `INSERT INTO wp_kc_appointments
           (id, clinic_id, doctor_id, patient_id, appointment_start_date, appointment_start_time,
            appointment_end_date, appointment_end_time, appointment_timezone, visit_type, status, created_at)
         VALUES (?, ?, ?, ?, ?, '09:00:00', ?, '10:00:00', 'Asia/Jakarta', 'in_clinic', ?, NOW())`,
        id, Number(C), Number(D), Number(PATIENT), s.date, s.date, s.status,
      );
      if (s.approval) {
        await prisma.sessionApproval.create({
          data: { appointmentId: BigInt(id), doctorWpUserId: D, clinicId: C, state: 'AWAITING', requestedAt: new Date('2026-12-02T00:00:00Z') },
        });
      }
      const rec = await recordSession({ purchaseItemId: p.items[0].id, appointmentId: id, origin: 'link', openStatuses: ['active'] });
      if (!rec.ok) throw new Error('setup gagal');
      if (s.n === 0) await resolveSession(rec.session.id, 'consumed', now);
    }
    wp.wpRequestJson.mockImplementation(async (path: string, opts: { body: { status: number } }) => {
      const id = Number(/^\/appointments\/(\d+)\/status$/.exec(path)![1]);
      await prisma.$executeRawUnsafe('UPDATE wp_kc_appointments SET status = ? WHERE id = ?', opts.body.status, id);
      return { id, status: opts.body.status, cancelled: opts.body.status === 0 };
    });
    const scope = { clinicId: C, doctorId: null, empty: false };
    const detail = await getStaffPurchase(p.id, scope, now);
    expect(staffPurchaseDetailSchema.parse(detail)).toEqual(detail);
    const preview = detail.refundPreview;
    const out = await cancelPurchaseByStaff(p.id, scope, { id: 'paket-uji-3', role: 'CLINIC_ADMIN', practiceId: null } as never, 'alasan uji', now);

    expect(preview).toBe('750000'); // 1.500.000 − 4 × 187.500
    expect(out.purchase.refund).toMatchObject({ status: 'NEEDED', amount: preview });
    expect(out.failedAppointmentIds).toEqual([]);
    expect(staffPurchaseDetailSchema.parse(out.purchase)).toEqual(out.purchase);
    const after = new Map(out.purchase.sessions.map((s) => [s.appointmentId - BASE - 700, s]));
    for (const s of seeds) {
      const quota = s.n === 0 ? 'consumed' : s.kept ? 'scheduled' : 'returned';
      expect([s.n, after.get(s.n)!.quotaStatus, after.get(s.n)!.appointmentStatus === 'CANCELLED']).toEqual([s.n, quota, !s.kept]);
    }
    const approvals = await prisma.sessionApproval.findMany({ where: { appointmentId: { in: [BigInt(BASE + 702), BigInt(BASE + 706)] } } });
    expect(approvals.map((a) => [a.state, a.refundStatus])).toEqual([['CANCELLED', 'NONE'], ['CANCELLED', 'NONE']]);
  });
});

describe('pembelian pending yang ordernya macet (webhook hilang)', () => {
  const order = async (p: PurchaseRow, n: number, over: Record<string, unknown> = {}) => {
    const o = await createPaymentOrder({ source: 'package', packagePurchaseId: p.id, wcOrderId: BASE + n, expectedAmount: 1500000 });
    return prisma.paymentOrder.update({ where: { id: o.id }, data: { createdAt: new Date(Date.now() - 25 * 3_600_000), ...over } });
  };
  const wcSays = (over: Record<string, unknown>) => {
    wp.getWcOrderStatus.mockReset();
    wp.getWcOrderStatus.mockResolvedValue({ isPaid: false, status: 'pending', amount: 1500000, currency: 'IDR', transactionId: null, ...over });
  };
  const read = (id: string) => prisma.packagePurchase.findUniqueOrThrow({ where: { id } });

  it('WC lunas: order paid dan pembelian active', async () => {
    const p = await purchase();
    const o = await order(p, 750);
    wcSays({ isPaid: true, status: 'completed', transactionId: 'tx-750' });
    expect(await cancelPurchaseIfUnpaid(p.id, 'unpaid')).toBe(false);
    expect(await recoverStalePackagePayment(p.id)).toBe('activated');
    expect((await read(p.id)).status).toBe('active');
    expect((await prisma.paymentOrder.findUniqueOrThrow({ where: { id: o.id } })).status).toBe('paid');
  });

  it('order sudah paid tapi pembelian belum aktif: diaktifkan tanpa WC', async () => {
    const p = await purchase();
    await order(p, 751, { status: 'paid', paidAt: new Date() });
    wcSays({});
    expect(await recoverStalePackagePayment(p.id)).toBe('activated');
    expect((await read(p.id)).status).toBe('active');
    expect(wp.getWcOrderStatus).not.toHaveBeenCalled();
  });

  it('tidak pernah dibayar selama 24 jam: order expired, pembelian cancelled', async () => {
    const p = await purchase();
    const o = await order(p, 752);
    wcSays({});
    expect(await recoverStalePackagePayment(p.id)).toBe('released');
    expect(await read(p.id)).toMatchObject({ status: 'cancelled', cancelReason: 'payment_failed' });
    expect((await prisma.paymentOrder.findUniqueOrThrow({ where: { id: o.id } })).status).toBe('expired');
  });

  it('antrean: yang ditunda pindah ke belakang, jadi yang macet tidak menyumbat kepala daftar', async () => {
    const a = await purchase();
    const b = await purchase();
    const old = new Date('2026-01-01T00:00:00Z');
    await prisma.packagePurchase.updateMany({ where: { id: { in: [a.id, b.id] } }, data: { createdAt: old } });
    await prisma.packagePurchase.update({ where: { id: a.id }, data: { updatedAt: old } });
    await prisma.packagePurchase.update({ where: { id: b.id }, data: { updatedAt: new Date(old.getTime() + 1000) } });
    const ours = async () => (await listStaleUnpaidPurchaseIds(new Date('2026-01-02T00:00:00Z'), 10_000)).filter((id) => id === a.id || id === b.id);
    expect(await ours()).toEqual([a.id, b.id]);
    await deferStaleUnpaidPurchase(a.id, new Date());
    expect(await ours()).toEqual([b.id, a.id]);
    await activatePurchase(b.id, new Date(), null);
    const before = (await read(b.id)).updatedAt;
    await deferStaleUnpaidPurchase(b.id, new Date(Date.now() + 60_000));
    expect((await read(b.id)).updatedAt).toEqual(before); // hanya pending_payment yang disentuh
  });
});

describe('rekonsiliasi fase 3: kueri kandidat di MySQL (spec 2026-12-18 §3)', () => {
  const DAY = 86_400_000;

  it('pengingat: hanya active, expiresAt ≤ 14 hari, sisa kuota > 0, dan belum ditandai', async () => {
    const now = new Date();
    const soon = await purchase();
    await activatePurchase(soon.id, now, new Date(now.getTime() + 2 * DAY));
    const far = await purchase();
    await activatePurchase(far.id, now, new Date(now.getTime() + 30 * DAY));
    const full = await purchase([{ quantity: 1, allocatedAmount: '1500000', allocatedLast: '1500000' }]);
    await activatePurchase(full.id, now, new Date(now.getTime() + 2 * DAY));
    const r = await recordSession({ purchaseItemId: full.items[0].id, appointmentId: BASE + 731, origin: 'link', openStatuses: ['active'] });
    expect(r.ok).toBe(true);

    const ids = async () => (await listReminderCandidates(now, 10_000)).map((p) => p.id);
    expect(await ids()).toContain(soon.id);
    expect(await ids()).not.toContain(far.id);
    expect(await ids()).not.toContain(full.id);
    await markRemindersSent(soon.id, ['h14'], now);
    expect(await ids()).toContain(soon.id); // H-3 masih jatuh tempo
    await markRemindersSent(soon.id, ['h3'], now);
    expect(await ids()).not.toContain(soon.id);
    const row = await prisma.packagePurchase.findUniqueOrThrow({ where: { id: soon.id } });
    expect(row.reminder14SentAt).not.toBeNull();
    expect(row.reminder3SentAt).not.toBeNull();
  });

  it('selesai: setiap item consumed sebanyak quantity; kedaluwarsa: expiresAt sudah lewat; keduanya sekali saja', async () => {
    const now = new Date();
    const done = await purchase([{ quantity: 1, allocatedAmount: '1500000', allocatedLast: '1500000' }]);
    await activatePurchase(done.id, now, null);
    const rec = await recordSession({ purchaseItemId: done.items[0].id, appointmentId: BASE + 711, origin: 'link', openStatuses: ['active'] });
    if (!rec.ok) throw new Error('setup gagal');
    expect(await listFullyConsumedActivePurchaseIds(10_000)).not.toContain(done.id);
    await resolveSession(rec.session.id, 'consumed', now);
    expect(await listFullyConsumedActivePurchaseIds(10_000)).toContain(done.id);
    expect(await completePurchase(done.id)).toBe(true);
    expect(await completePurchase(done.id)).toBe(false);

    const old = await purchase();
    await activatePurchase(old.id, new Date(now.getTime() - 100 * DAY), new Date(now.getTime() - 1000));
    const forever = await purchase();
    await activatePurchase(forever.id, now, null);
    expect(await listExpiredActivePurchaseIds(now, 10_000)).toContain(old.id);
    expect(await listExpiredActivePurchaseIds(now, 10_000)).not.toContain(forever.id); // tanpa masa berlaku: tidak pernah expired
    expect((await listReminderCandidates(now, 10_000)).map((p) => p.id)).not.toContain(forever.id);
    expect(await expirePurchase(old.id, now)).toBe(true);
    expect(await expirePurchase(old.id, now)).toBe(false);
    expect((await prisma.packagePurchase.findUniqueOrThrow({ where: { id: old.id } })).status).toBe('expired');
  });
});

describe('markPurchaseRefundDone', () => {
  it('sekali saja: panggilan kedua false; catatan, waktu, dan penutup pertama tetap', async () => {
    const p = await purchase();
    await activatePurchase(p.id, new Date(), null);
    await cancelActivePurchaseLocked(p.id, new Date(), () => new Prisma.Decimal(750000));
    const first = new Date('2026-12-20T03:00:00Z');
    expect(await markPurchaseRefundDone(p.id, BigInt(BASE + 10), 'transfer pertama', first)).toBe(true);
    expect(await markPurchaseRefundDone(p.id, BigInt(BASE + 11), 'transfer kedua', new Date('2026-12-21T03:00:00Z'))).toBe(false);
    const row = await prisma.packagePurchase.findUniqueOrThrow({ where: { id: p.id } });
    expect([row.refundStatus, row.refundNote, row.refundedAt, row.refundClosedBy]).toEqual(['DONE', 'transfer pertama', first, BigInt(BASE + 10)]);
  });
});

describe('sesi scheduled milik pembelian expired tetap diselesaikan rekonsiliasi', () => {
  it('masuk daftar sapuan utama setelah expired; check-out dan batal lewat waktu → consumed', async () => {
    const now = new Date();
    const p = await purchase();
    await activatePurchase(p.id, new Date(now.getTime() - 100 * 86_400_000), new Date(now.getTime() - 1000));
    const ids = [BASE + 740, BASE + 741];
    for (const id of ids) {
      await prisma.$executeRawUnsafe(
        `INSERT INTO wp_kc_appointments
           (id, clinic_id, doctor_id, patient_id, appointment_start_date, appointment_start_time,
            appointment_end_date, appointment_end_time, appointment_timezone, visit_type, status, created_at)
         VALUES (?, ?, ?, ?, '2026-01-05', '09:00:00', '2026-01-05', '10:00:00', 'Asia/Jakarta', 'in_clinic', 1, NOW())`,
        id, Number(C), Number(D), Number(PATIENT),
      );
      const rec = await recordSession({ purchaseItemId: p.items[0].id, appointmentId: id, origin: 'link', openStatuses: ['active'] });
      if (!rec.ok) throw new Error('setup gagal');
    }
    expect(await expirePurchase(p.id, now)).toBe(true);

    // Sudah lewat jam tapi belum di-check-out (BOOKED): menunggu, sama seperti pembelian active.
    const waiting = (await listScheduledSessions(10_000)).map((s) => Number(s.appointmentId));
    for (const id of ids) expect(waiting).not.toContain(id);
    await prisma.$executeRawUnsafe('UPDATE wp_kc_appointments SET status = 3 WHERE id = ?', ids[0]);
    await prisma.$executeRawUnsafe('UPDATE wp_kc_appointments SET status = 0 WHERE id = ?', ids[1]);
    const listed = (await listScheduledSessions(10_000)).map((s) => Number(s.appointmentId));
    expect(listed).toEqual(expect.arrayContaining(ids));
    expect(await settlePackageSession(ids[0], 'checked_out', now)).toBe('consumed');
    expect(await settlePackageSession(ids[1], 'cancelled', now)).toBe('consumed');
    expect((await prisma.packagePurchase.findUniqueOrThrow({ where: { id: p.id } })).status).toBe('expired');
  });
});
