/**
 * Tabel paket sesi ada di DB uji dan cocok dengan model Prisma.
 *
 * Spec: docs/superpowers/specs/2026-12-08-paket-sesi-design.md §1
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Prisma } from '@prisma/client';
import { prisma } from '@/lib/db';
import { assertTestDb } from '../../billing/fixtures';
import { idBlock } from '../../helpers/id-blocks';

const { BASE, END } = idBlock('integration/packages/schema.test.ts');
const D = BigInt(BASE + 1);
const C = BigInt(BASE + 2);

async function wipe() {
  assertTestDb();
  await prisma.packagePurchase.deleteMany({ where: { doctorId: { gte: BigInt(BASE), lt: BigInt(END) } } });
  await prisma.servicePackage.deleteMany({ where: { doctorId: { gte: BigInt(BASE), lt: BigInt(END) } } });
}

beforeAll(wipe);
afterAll(wipe);

describe('tabel paket sesi', () => {
  it('paket, isi, pembelian, item pembelian, dan sesi bisa ditulis dan dibaca', async () => {
    const pkg = await prisma.servicePackage.create({
      data: {
        doctorId: D, clinicId: C, name: 'Paket Uji', description: null, price: 1500000, priceUsd: null,
        validityDays: 90, createdBy: 'paket-test-super',
        items: { create: [{ mappingId: BigInt(BASE + 10), quantity: 3, sortOrder: 0 }] },
      },
      include: { items: true },
    });
    expect(pkg.isActive).toBe(true);
    expect(pkg.isPublic).toBe(true);
    expect(pkg.items).toHaveLength(1);

    const purchase = await prisma.packagePurchase.create({
      data: {
        packageId: pkg.id, patientId: BigInt(BASE + 20), doctorId: D, clinicId: C, status: 'pending_payment',
        packageName: pkg.name, price: 1500000, currency: 'IDR', validityDays: 90,
        scheduleTokenHash: 'a'.repeat(64),
        items: {
          create: [{
            mappingId: BigInt(BASE + 10), serviceId: BigInt(BASE + 11), serviceName: 'Konseling', durationMinutes: 60,
            quantity: 3, normalPrice: new Prisma.Decimal('425000'), allocatedAmount: new Prisma.Decimal('500000'),
            allocatedLast: new Prisma.Decimal('500000'), sortOrder: 0,
          }],
        },
      },
      include: { items: true },
    });
    const session = await prisma.packagePurchaseSession.create({
      data: { purchaseItemId: purchase.items[0].id, appointmentId: BigInt(BASE + 30), status: 'scheduled', amount: new Prisma.Decimal('500000'), origin: 'checkout' },
    });
    expect(session.resolvedAt).toBeNull();
  });

  it('payment_orders punya kolom packagePurchaseId', async () => {
    const cols = await prisma.$queryRawUnsafe<Array<{ COLUMN_NAME: string }>>(
      `SELECT COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'payment_orders' AND COLUMN_NAME = 'packagePurchaseId'`,
    );
    expect(cols).toHaveLength(1);
  });

  it('paket yang sudah dibeli tidak bisa dihapus di level DB (RESTRICT)', async () => {
    const pkg = await prisma.servicePackage.findFirstOrThrow({ where: { doctorId: D } });
    await expect(prisma.servicePackage.delete({ where: { id: pkg.id } })).rejects.toThrow();
  });
});
