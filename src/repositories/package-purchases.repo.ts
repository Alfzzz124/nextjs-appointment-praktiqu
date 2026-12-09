// src/repositories/package-purchases.repo.ts
/**
 * Pembelian paket sesi dan sesi yang memakai kuotanya (tabel aplikasi, InnoDB).
 *
 * Setiap penulisan sesi lewat recordSession: transaksi yang mengunci baris pembelian dan
 * itemnya (`SELECT … FOR UPDATE`), menghitung sisa kuota dengan pembacaan READ COMMITTED,
 * lalu menyisipkan sesi. Dua penjadwalan bersamaan untuk kuota terakhir: satu lolos, yang
 * lain mendapat quota_exhausted. Spec 2026-12-08 §1.
 */
import { randomBytes, randomUUID } from 'node:crypto';
import {
  Prisma,
  type PackagePurchase,
  type PackagePurchaseItem,
  type PackagePurchaseSession,
  type PaymentOrder,
} from '@prisma/client';
import { prisma } from '@/lib/db';
import { hashScheduleToken, scheduleTokenFor } from '@/lib/public/package-token';
import { sessionAmount } from '@/services/packages/allocation';

export const PURCHASE_STATUS = {
  PENDING_PAYMENT: 'pending_payment',
  ACTIVE: 'active',
  COMPLETED: 'completed',
  EXPIRED: 'expired',
  CANCELLED: 'cancelled',
} as const;
export type PurchaseStatus = (typeof PURCHASE_STATUS)[keyof typeof PURCHASE_STATUS];

export const SESSION_QUOTA_STATUS = { SCHEDULED: 'scheduled', CONSUMED: 'consumed', RETURNED: 'returned' } as const;
export type SessionQuotaStatus = (typeof SESSION_QUOTA_STATUS)[keyof typeof SESSION_QUOTA_STATUS];
export type SessionOrigin = 'checkout' | 'link' | 'staff';

export type PurchaseItemRow = PackagePurchaseItem & { sessions: PackagePurchaseSession[] };
export type PurchaseRow = PackagePurchase & { items: PurchaseItemRow[] };
export type SessionLinkRow = PackagePurchaseSession & { purchaseItem: PackagePurchaseItem & { purchase: PackagePurchase } };
export type ScheduledSessionRow = PackagePurchaseSession & {
  purchaseItem: { purchaseId: string; purchase: { status: string } };
};

const INCLUDE = {
  items: {
    orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
    include: { sessions: { orderBy: { createdAt: 'asc' } } },
  },
} satisfies Prisma.PackagePurchaseInclude;

export type NewPurchase = {
  packageId: string;
  patientId: bigint;
  doctorId: bigint;
  clinicId: bigint;
  packageName: string;
  price: number;
  priceUsd: Prisma.Decimal | null;
  currency: 'IDR' | 'USD';
  validityDays: number | null;
};

export type NewPurchaseItem = {
  mappingId: bigint;
  serviceId: bigint;
  serviceName: string;
  durationMinutes: number;
  quantity: number;
  normalPrice: Prisma.Decimal;
  allocatedAmount: Prisma.Decimal;
  allocatedLast: Prisma.Decimal;
  sortOrder: number;
};

/**
 * Pembelian baru berstatus pending_payment. Hash token tautan diturunkan dari id, yang baru
 * ada setelah INSERT, jadi baris dibuat dengan hash acak sekali pakai lalu diperbarui dalam
 * transaksi yang sama.
 */
export async function insertPurchase(data: NewPurchase, items: NewPurchaseItem[]): Promise<PurchaseRow> {
  return (await prisma.$transaction(async (tx) => {
    const created = await tx.packagePurchase.create({
      data: {
        ...data,
        status: PURCHASE_STATUS.PENDING_PAYMENT,
        scheduleTokenHash: randomBytes(32).toString('hex'),
        items: { create: items },
      },
    });
    return tx.packagePurchase.update({
      where: { id: created.id },
      data: { scheduleTokenHash: hashScheduleToken(scheduleTokenFor(created.id)) },
      include: INCLUDE,
    });
  })) as PurchaseRow;
}

export async function findPurchase(id: string): Promise<PurchaseRow | null> {
  return (await prisma.packagePurchase.findUnique({ where: { id }, include: INCLUDE })) as PurchaseRow | null;
}

export async function findPurchaseByTokenHash(hash: string): Promise<PurchaseRow | null> {
  return (await prisma.packagePurchase.findUnique({ where: { scheduleTokenHash: hash }, include: INCLUDE })) as PurchaseRow | null;
}

export type RecordSessionResult =
  | { ok: true; session: PackagePurchaseSession }
  | { ok: false; reason: 'quota_exhausted' | 'purchase_not_open' | 'item_not_found' };

export async function recordSession(input: {
  purchaseItemId: string;
  appointmentId: number;
  origin: SessionOrigin;
  openStatuses: readonly PurchaseStatus[];
}): Promise<RecordSessionResult> {
  return prisma.$transaction(
    async (tx) => {
      const locked = await tx.$queryRaw<Array<{ purchaseId: string; status: string }>>`
        SELECT p.id AS purchaseId, p.status AS status
        FROM package_purchase_items i
        JOIN package_purchases p ON p.id = i.purchaseId
        WHERE i.id = ${input.purchaseItemId}
        FOR UPDATE`;
      if (locked.length === 0) return { ok: false, reason: 'item_not_found' } as const;
      const { purchaseId, status } = locked[0];
      if (!input.openStatuses.includes(status as PurchaseStatus)) return { ok: false, reason: 'purchase_not_open' } as const;

      const item = await tx.packagePurchaseItem.findUniqueOrThrow({ where: { id: input.purchaseItemId } });
      const used = await tx.packagePurchaseSession.count({
        where: {
          purchaseItemId: item.id,
          status: { in: [SESSION_QUOTA_STATUS.SCHEDULED, SESSION_QUOTA_STATUS.CONSUMED] },
        },
      });
      if (used >= item.quantity) return { ok: false, reason: 'quota_exhausted' } as const;

      const last = await tx.packagePurchaseItem.findFirst({
        where: { purchaseId },
        orderBy: [{ sortOrder: 'desc' }, { id: 'desc' }],
        select: { id: true },
      });
      const session = await tx.packagePurchaseSession.create({
        data: {
          purchaseItemId: item.id,
          appointmentId: BigInt(input.appointmentId),
          status: SESSION_QUOTA_STATUS.SCHEDULED,
          amount: sessionAmount(item, last?.id === item.id, used + 1),
          origin: input.origin,
        },
      });
      return { ok: true, session } as const;
    },
    { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted },
  );
}

export async function findSessionByAppointment(appointmentId: number): Promise<SessionLinkRow | null> {
  return (await prisma.packagePurchaseSession.findUnique({
    where: { appointmentId: BigInt(appointmentId) },
    include: { purchaseItem: { include: { purchase: true } } },
  })) as SessionLinkRow | null;
}

/** Janji ini "lunas via paket" kalau punya baris sesi paket, apa pun statusnya. */
export async function isPackageAppointment(appointmentId: number): Promise<boolean> {
  const row = await prisma.packagePurchaseSession.findUnique({
    where: { appointmentId: BigInt(appointmentId) },
    select: { id: true },
  });
  return row !== null;
}

/** scheduled → consumed/returned, sekali. False kalau sesi sudah diselesaikan pemanggil lain. */
export async function resolveSession(sessionId: string, status: 'consumed' | 'returned', at: Date): Promise<boolean> {
  const { count } = await prisma.packagePurchaseSession.updateMany({
    where: { id: sessionId, status: SESSION_QUOTA_STATUS.SCHEDULED },
    data: { status, resolvedAt: at },
  });
  return count === 1;
}

export async function listScheduledSessions(limit: number): Promise<ScheduledSessionRow[]> {
  return (await prisma.packagePurchaseSession.findMany({
    // Sesi pembelian cancelled ditangani sapuan khusus; disaring di SQL supaya tidak memakan jendela.
    where: { status: SESSION_QUOTA_STATUS.SCHEDULED, purchaseItem: { purchase: { status: { not: PURCHASE_STATUS.CANCELLED } } } },
    include: { purchaseItem: { select: { purchaseId: true, purchase: { select: { status: true } } } } },
    orderBy: { createdAt: 'asc' },
    take: limit,
  })) as ScheduledSessionRow[];
}

/**
 * Sesi yang masih scheduled padahal pembeliannya sudah cancelled: pembatalan janji PENDING-nya
 * gagal saat pelepasan. Dipakai rekonsiliasi per jam untuk mencoba lagi.
 */
export async function listScheduledSessionsOfCancelledPurchases(
  limit = 100,
): Promise<Array<{ appointmentId: bigint; purchaseItemId: string; purchaseId: string }>> {
  const rows = await prisma.packagePurchaseSession.findMany({
    where: {
      status: SESSION_QUOTA_STATUS.SCHEDULED,
      purchaseItem: { purchase: { status: PURCHASE_STATUS.CANCELLED } },
    },
    select: { appointmentId: true, purchaseItemId: true, purchaseItem: { select: { purchaseId: true } } },
    orderBy: { createdAt: 'asc' },
    take: limit,
  });
  return rows.map((r) => ({
    appointmentId: r.appointmentId,
    purchaseItemId: r.purchaseItemId,
    purchaseId: r.purchaseItem.purchaseId,
  }));
}

export async function activatePurchase(id: string, purchasedAt: Date, expiresAt: Date | null): Promise<boolean> {
  const { count } = await prisma.packagePurchase.updateMany({
    where: { id, status: PURCHASE_STATUS.PENDING_PAYMENT },
    data: { status: PURCHASE_STATUS.ACTIVE, purchasedAt, expiresAt },
  });
  return count === 1;
}

export async function cancelPendingPurchase(id: string, reason: string, at: Date): Promise<boolean> {
  const { count } = await prisma.packagePurchase.updateMany({
    where: { id, status: PURCHASE_STATUS.PENDING_PAYMENT },
    data: { status: PURCHASE_STATUS.CANCELLED, cancelledAt: at, cancelReason: reason },
  });
  return count === 1;
}

/** Refund ditandai sekali: replay webhook tidak menimpa atau menyurati lagi. */
export async function markRefundOwed(id: string, amount: Prisma.Decimal): Promise<boolean> {
  const { count } = await prisma.packagePurchase.updateMany({
    where: { id, refundAmount: null },
    data: { refundAmount: amount },
  });
  return count === 1;
}

export async function listStaleUnpaidPurchaseIds(createdBefore: Date, limit: number): Promise<string[]> {
  const rows = await prisma.packagePurchase.findMany({
    where: { status: PURCHASE_STATUS.PENDING_PAYMENT, createdAt: { lt: createdBefore } },
    select: { id: true },
    orderBy: { createdAt: 'asc' },
    take: limit,
  });
  return rows.map((r) => r.id);
}

export async function findPaidOrderForPurchase(purchaseId: string): Promise<PaymentOrder | null> {
  return prisma.paymentOrder.findFirst({
    where: { packagePurchaseId: purchaseId, status: 'paid' },
    orderBy: [{ paidAt: 'desc' }, { createdAt: 'desc' }],
  });
}

/** Email konfirmasi dicatat terkirim sekali; update bersyarat supaya dua proses tidak saling menimpa. */
export async function markConfirmationSent(purchaseId: string, at: Date): Promise<boolean> {
  const { count } = await prisma.packagePurchase.updateMany({
    where: { id: purchaseId, confirmationSentAt: null },
    data: { confirmationSentAt: at },
  });
  return count === 1;
}

/** Pembelian aktif yang email konfirmasinya belum terkirim tetapi sudah punya order lunas. */
export async function listActivePurchasesNeedingConfirmation(limit = 100): Promise<string[]> {
  // Dua query Prisma, bukan JOIN mentah: kolase package_purchases dan payment_orders berbeda (error 1267).
  const candidates = await prisma.packagePurchase.findMany({
    where: { status: PURCHASE_STATUS.ACTIVE, confirmationSentAt: null },
    select: { id: true },
    orderBy: { createdAt: 'asc' },
    take: limit * 10,
  });
  if (candidates.length === 0) return [];
  const paid = await prisma.paymentOrder.findMany({
    where: { status: 'paid', packagePurchaseId: { in: candidates.map((c) => c.id) } },
    select: { packagePurchaseId: true },
  });
  const paidIds = new Set(paid.map((o) => o.packagePurchaseId));
  return candidates.filter((c) => paidIds.has(c.id)).map((c) => c.id).slice(0, limit);
}

const RECONCILE_LOCK_KEY = 'lock:package-reconcile';

/**
 * Kunci lari rekonsiliasi berupa baris `settings` (lease), bukan GET_LOCK: GET_LOCK terikat ke satu
 * koneksi MySQL, sedangkan Prisma memakai pool, jadi acquire/release bisa jatuh di koneksi berbeda
 * dan max_user_connections kecil. Baris dibuat atomik (key unik); lease basi (updatedAt lewat
 * `ttlMs`, mis. proses mati) diambil alih lewat updateMany bersyarat. Mengembalikan token, atau null
 * bila lari lain masih memegangnya.
 */
export async function acquireReconcileLease(now: Date, ttlMs: number): Promise<string | null> {
  const token = randomUUID();
  try {
    await prisma.setting.create({ data: { key: RECONCILE_LOCK_KEY, value: { at: now.toISOString() }, type: 'lock', ownerId: token } });
    return token;
  } catch (err) {
    if ((err as { code?: string })?.code !== 'P2002') throw err;
  }
  const { count } = await prisma.setting.updateMany({
    where: { key: RECONCILE_LOCK_KEY, updatedAt: { lt: new Date(now.getTime() - ttlMs) } },
    data: { ownerId: token, value: { at: now.toISOString() } },
  });
  return count === 1 ? token : null;
}

export async function releaseReconcileLease(token: string): Promise<void> {
  await prisma.setting.deleteMany({ where: { key: RECONCILE_LOCK_KEY, ownerId: token } });
}
