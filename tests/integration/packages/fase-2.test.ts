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
import { insertPurchase, listScheduledSessionsOfCancelledPurchases, recordSession, resolveSession, cancelPendingPurchase } from '@/repositories/package-purchases.repo';
import { claimIdempotencyKey, completeIdempotencyKeyForPurchase } from '@/services/public/booking-idempotency.service';

const { BASE, END } = idBlock('integration/packages/fase-2.test.ts');
const D = BigInt(BASE + 1);
const C = BigInt(BASE + 2);

async function wipe() {
  assertTestDb();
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
    const a = await recordSession({ purchaseItemId: p.items[0].id, appointmentId: BASE + 71, origin: 'checkout', openStatuses: ['pending_payment'] });
    const b = await recordSession({ purchaseItemId: p.items[0].id, appointmentId: BASE + 72, origin: 'checkout', openStatuses: ['pending_payment'] });
    expect(a.ok && b.ok).toBe(true);
    if (!a.ok || !b.ok) return;
    // sesi pembelian pending_payment lain tidak boleh ikut
    expect((await listScheduledSessionsOfCancelledPurchases(1000)).filter((r) => r.purchaseId === p.id)).toEqual([]);
    await resolveSession(b.session.id, 'returned', new Date());
    expect(await cancelPendingPurchase(p.id, 'unpaid', new Date())).toBe(true);
    const rows = (await listScheduledSessionsOfCancelledPurchases(1000)).filter((r) => r.purchaseId === p.id);
    expect(rows).toEqual([{ appointmentId: BigInt(BASE + 71), purchaseItemId: p.items[0].id, purchaseId: p.id }]);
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
