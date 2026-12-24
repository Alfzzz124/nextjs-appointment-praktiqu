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
import { REMINDER_LEAD_DAYS, type ReminderKind } from '@/services/packages/policy';
import { APPOINTMENT_STATUS } from '@/repositories/wp/appointments.repo';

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

export const PURCHASE_REFUND_STATUS = { NONE: 'NONE', NEEDED: 'NEEDED', DONE: 'DONE' } as const;
export type PurchaseRefundStatus = (typeof PURCHASE_REFUND_STATUS)[keyof typeof PURCHASE_REFUND_STATUS];

/** cancelReason pembatalan oleh admin klinik / super admin (spec 2026-12-18 §2). */
export const STAFF_CANCEL_REASON = 'staff' as const;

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

export type StaffPurchaseFilter = {
  clinicId?: bigint;
  doctorId?: bigint;
  status?: PurchaseStatus;
  refundStatus?: PurchaseRefundStatus;
  /** undefined = tanpa filter klien; [] tidak pernah dikirim (service menjawab kosong lebih dulu). */
  patientIds?: bigint[];
  skip: number;
  take: number;
};

/** Paket Klien: satu halaman pembelian terbaru dulu, beserta jumlah totalnya. Dua query berurutan. */
export async function listPurchasesForStaff(f: StaffPurchaseFilter): Promise<{ rows: PurchaseRow[]; total: number }> {
  const where: Prisma.PackagePurchaseWhereInput = {
    ...(f.clinicId !== undefined ? { clinicId: f.clinicId } : {}),
    ...(f.doctorId !== undefined ? { doctorId: f.doctorId } : {}),
    ...(f.status !== undefined ? { status: f.status } : {}),
    ...(f.refundStatus !== undefined ? { refundStatus: f.refundStatus } : {}),
    ...(f.patientIds !== undefined ? { patientId: { in: f.patientIds } } : {}),
  };
  const rows = (await prisma.packagePurchase.findMany({
    where,
    include: INCLUDE,
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    skip: f.skip,
    take: f.take,
  })) as PurchaseRow[];
  const total = await prisma.packagePurchase.count({ where });
  return { rows, total };
}

/** Pembelian active milik satu klien dalam cakupan (Janji Manual). Urutan akhir diatur service. */
export async function listActivePurchasesForPatient(
  patientId: bigint,
  scope: { clinicId?: bigint; doctorId?: bigint },
  limit = 20,
): Promise<PurchaseRow[]> {
  return (await prisma.packagePurchase.findMany({
    where: {
      patientId,
      status: PURCHASE_STATUS.ACTIVE,
      ...(scope.clinicId !== undefined ? { clinicId: scope.clinicId } : {}),
      ...(scope.doctorId !== undefined ? { doctorId: scope.doctorId } : {}),
    },
    include: INCLUDE,
    orderBy: [{ expiresAt: 'asc' }, { createdAt: 'asc' }],
    take: limit,
  })) as PurchaseRow[];
}

/**
 * Waktu baris audit `action` untuk pembelian ini sejak `since`, naik. Batas kirim ulang tautan dihitung
 * dari sini (indeks log_entries (action, occurredAt)), supaya berlaku lintas worker Passenger.
 */
export async function listPurchaseAuditTimes(action: string, purchaseId: string, since: Date): Promise<Date[]> {
  const rows = await prisma.logEntry.findMany({
    where: { action, resource: 'package_purchase', resourceId: purchaseId, occurredAt: { gte: since } },
    select: { occurredAt: true },
    orderBy: { occurredAt: 'asc' },
    take: 20,
  });
  return rows.map((r) => r.occurredAt);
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
      // Sesi yang memakai kuota beserta nilainya: sessionAmount perlu tahu apakah penanggung sisa
      // pembulatan masih hidup.
      const live = await tx.packagePurchaseSession.findMany({
        where: {
          purchaseItemId: item.id,
          status: { in: [SESSION_QUOTA_STATUS.SCHEDULED, SESSION_QUOTA_STATUS.CONSUMED] },
        },
        select: { amount: true },
      });
      if (live.length >= item.quantity) return { ok: false, reason: 'quota_exhausted' } as const;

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
          amount: sessionAmount(item, last?.id === item.id, live.map((s) => s.amount)),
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

/**
 * consumed → returned untuk sesi yang nilainya sudah direfund oleh batal staf, atau Janji Manual yang
 * dibatalkan sebelum sempat di-BOOKED. Hanya untuk kalah balapan: pemanggil lain sudah menandai
 * sesinya consumed dengan aturan 24 jam.
 */
export async function returnRefundedSession(sessionId: string, at: Date): Promise<boolean> {
  const { count } = await prisma.packagePurchaseSession.updateMany({
    where: { id: sessionId, status: SESSION_QUOTA_STATUS.CONSUMED },
    data: { status: SESSION_QUOTA_STATUS.RETURNED, resolvedAt: at },
  });
  return count === 1;
}

/**
 * Sesi scheduled yang janjinya butuh tindakan rekonsiliasi (CANCELLED, CHECK_OUT, atau PENDING).
 * Sesi BOOKED/CHECK_IN berumur panjang tidak ikut, supaya tidak memenuhi jendela `limit`
 * selamanya. Sesi pembelian cancelled ditangani sapuan khusus; janji yang hilang di KiviCare
 * tidak ikut (inner join). Join hanya antar tabel aplikasi dan ke wp_kc_appointments lewat id
 * numerik (tidak ada perbandingan teks, jadi tidak ada galat collation).
 */
export async function listScheduledSessions(limit: number): Promise<ScheduledSessionRow[]> {
  const ids = await prisma.$queryRaw<Array<{ id: string }>>`
    SELECT s.id AS id
      FROM package_purchase_sessions s
      JOIN package_purchase_items i ON i.id = s.purchaseItemId
      JOIN package_purchases p ON p.id = i.purchaseId
      JOIN wp_kc_appointments a ON a.id = s.appointmentId
      LEFT JOIN session_approvals sa ON sa.appointmentId = s.appointmentId
     WHERE s.status = ${SESSION_QUOTA_STATUS.SCHEDULED}
       AND p.status <> ${PURCHASE_STATUS.CANCELLED}
       AND a.status IN (${APPOINTMENT_STATUS.CANCELLED}, ${APPOINTMENT_STATUS.CHECK_OUT}, ${APPOINTMENT_STATUS.PENDING})
       AND NOT (a.status = ${APPOINTMENT_STATUS.PENDING} AND COALESCE(sa.state, '') = 'AWAITING')
     ORDER BY s.createdAt ASC
     LIMIT ${limit}`;
  if (ids.length === 0) return [];
  return (await prisma.packagePurchaseSession.findMany({
    where: { id: { in: ids.map((r) => r.id) } },
    include: { purchaseItem: { select: { purchaseId: true, purchase: { select: { status: true } } } } },
    orderBy: { createdAt: 'asc' },
  })) as ScheduledSessionRow[];
}

/** Sesi scheduled yang baris janjinya hilang di KiviCare (tidak ikut daftar di atas). Dihitung paling banyak `limit`. */
export async function countScheduledSessionsWithoutAppointment(limit = 1000): Promise<number> {
  const rows = await prisma.$queryRaw<Array<{ id: string }>>`
    SELECT s.id AS id
      FROM package_purchase_sessions s
      LEFT JOIN wp_kc_appointments a ON a.id = s.appointmentId
     WHERE s.status = ${SESSION_QUOTA_STATUS.SCHEDULED} AND a.id IS NULL
     LIMIT ${limit}`;
  return rows.length;
}

export type CancelledPurchaseSessionRow = {
  appointmentId: bigint;
  purchaseItemId: string;
  purchaseId: string;
  cancelReason: string | null;
  cancelledAt: Date | null;
  /** null = tidak pernah lunas. */
  purchasedAt: Date | null;
};

/**
 * Sesi yang masih scheduled padahal pembeliannya sudah cancelled: pembatalan janji PENDING-nya
 * gagal saat pelepasan, atau — untuk pembelian lunas yang dibatalkan staf — sesinya memakai kuota saat
 * dibatalkan. Dipakai rekonsiliasi per jam. Janji yang sapuan pasti lewati (CHECK_IN, atau hilang di
 * KiviCare) disaring di SQL supaya tidak memegang jendela `limit`. CHECK_OUT dan PENDING yang ditahan
 * untuk persetujuan hanya ikut untuk pembelian lunas yang dibatalkan staf: yang pertama consumed, yang
 * kedua sudah direfund dan harus dibatalkan. Batal staf sebelum lunas: hanya yang masih AWAITING.
 */
export async function listScheduledSessionsOfCancelledPurchases(limit = 100): Promise<CancelledPurchaseSessionRow[]> {
  const rows = await prisma.$queryRaw<Array<CancelledPurchaseSessionRow>>`
    SELECT s.appointmentId AS appointmentId, s.purchaseItemId AS purchaseItemId, i.purchaseId AS purchaseId,
           p.cancelReason AS cancelReason, p.cancelledAt AS cancelledAt, p.purchasedAt AS purchasedAt
      FROM package_purchase_sessions s
      JOIN package_purchase_items i ON i.id = s.purchaseItemId
      JOIN package_purchases p ON p.id = i.purchaseId
      JOIN wp_kc_appointments a ON a.id = s.appointmentId
      LEFT JOIN session_approvals sa ON sa.appointmentId = s.appointmentId
     WHERE s.status = ${SESSION_QUOTA_STATUS.SCHEDULED}
       AND p.status = ${PURCHASE_STATUS.CANCELLED}
       AND (
         a.status IN (${APPOINTMENT_STATUS.CANCELLED}, ${APPOINTMENT_STATUS.BOOKED})
         OR (a.status = ${APPOINTMENT_STATUS.PENDING} AND COALESCE(sa.state, '') NOT IN ('AWAITING', 'APPROVED'))
         OR (p.cancelReason = ${STAFF_CANCEL_REASON} AND p.purchasedAt IS NOT NULL
             AND a.status IN (${APPOINTMENT_STATUS.PENDING}, ${APPOINTMENT_STATUS.CHECK_OUT}))
         OR (p.cancelReason = ${STAFF_CANCEL_REASON} AND a.status = ${APPOINTMENT_STATUS.PENDING} AND sa.state = 'AWAITING')
       )
     ORDER BY s.createdAt ASC
     LIMIT ${limit}`;
  return rows.map((r) => ({
    appointmentId: BigInt(r.appointmentId),
    purchaseItemId: r.purchaseItemId,
    purchaseId: r.purchaseId,
    cancelReason: r.cancelReason,
    cancelledAt: r.cancelledAt,
    purchasedAt: r.purchasedAt,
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

export type StaffCancelResult =
  | { ok: true; purchase: PurchaseRow; refundAmount: Prisma.Decimal }
  | { ok: false; status: string | null };

/**
 * Batal staf untuk pembelian active (spec 2026-12-18 §2) dalam urutan aman: baris pembelian dikunci
 * FOR UPDATE, refund dihitung (`refundFor`, MURNI — janji WP dibaca pemanggil SEBELUM transaksi) dari
 * sesi yang terbaca di bawah kunci, lalu status, alasan, dan refund ditulis bersama. Penjadwalan yang
 * bersamaan (recordSession mengunci baris yang sama) entah sudah tercatat dan ikut terbaca, entah
 * menunggu lalu melihat status cancelled (purchase_not_open). refundAmount selalu diisi, juga 0,
 * supaya markRefundOwed (syarat refundAmount IS NULL) tidak pernah menimpanya.
 */
export async function cancelActivePurchaseLocked(
  id: string,
  at: Date,
  refundFor: (locked: PurchaseRow) => Prisma.Decimal,
): Promise<StaffCancelResult> {
  return prisma.$transaction(
    async (tx) => {
      const locked = await tx.$queryRaw<Array<{ status: string }>>`
        SELECT status FROM package_purchases WHERE id = ${id} FOR UPDATE`;
      if (locked.length === 0) return { ok: false, status: null } as const;
      if (locked[0].status !== PURCHASE_STATUS.ACTIVE) return { ok: false, status: locked[0].status } as const;
      const current = (await tx.packagePurchase.findUniqueOrThrow({ where: { id }, include: INCLUDE })) as PurchaseRow;
      const refundAmount = refundFor(current);
      const purchase = (await tx.packagePurchase.update({
        where: { id },
        data: {
          status: PURCHASE_STATUS.CANCELLED,
          cancelledAt: at,
          cancelReason: STAFF_CANCEL_REASON,
          refundAmount,
          refundStatus: refundAmount.gt(0) ? PURCHASE_REFUND_STATUS.NEEDED : PURCHASE_REFUND_STATUS.NONE,
        },
        include: INCLUDE,
      })) as PurchaseRow;
      return { ok: true, purchase, refundAmount } as const;
    },
    { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted, timeout: 15_000 },
  );
}

/**
 * Refund ditandai sekali: replay webhook tidak menimpa atau menyurati lagi. Fase 3: refundAmount dan
 * refundStatus NEEDED ditulis bersama (spec 2026-12-18 §1). Batal staf selalu mengisi refundAmount
 * (juga 0), jadi pembelian yang dibatalkan staf tidak pernah tertimpa harga penuh di sini.
 */
export async function markRefundOwed(id: string, amount: Prisma.Decimal): Promise<boolean> {
  const { count } = await prisma.packagePurchase.updateMany({
    where: { id, refundAmount: null },
    data: { refundAmount: amount, refundStatus: PURCHASE_REFUND_STATUS.NEEDED },
  });
  return count === 1;
}

/** NEEDED → DONE, sekali (spec 2026-12-18 §2). False kalau refund tidak sedang NEEDED (mis. admin lain lebih dulu). */
export async function markPurchaseRefundDone(id: string, by: bigint, note: string | null, at: Date): Promise<boolean> {
  const { count } = await prisma.packagePurchase.updateMany({
    where: { id, refundStatus: PURCHASE_REFUND_STATUS.NEEDED },
    data: { refundStatus: PURCHASE_REFUND_STATUS.DONE, refundNote: note, refundedAt: at, refundClosedBy: by },
  });
  return count === 1;
}

/**
 * Pembelian pending_payment yang lewat batas bayar. Urutannya antrean (`updatedAt`), bukan umur: yang
 * sudah dicoba dan belum selesai dipindah ke belakang oleh deferStaleUnpaidPurchase, jadi pembelian yang
 * macet tidak menyumbat kepala daftar.
 */
export async function listStaleUnpaidPurchaseIds(createdBefore: Date, limit: number): Promise<string[]> {
  const rows = await prisma.packagePurchase.findMany({
    where: { status: PURCHASE_STATUS.PENDING_PAYMENT, createdAt: { lt: createdBefore } },
    select: { id: true },
    orderBy: [{ updatedAt: 'asc' }, { createdAt: 'asc' }],
    take: limit,
  });
  return rows.map((r) => r.id);
}

/** Ke belakang antrean listStaleUnpaidPurchaseIds. Hanya menyentuh pembelian yang masih pending_payment. */
export async function deferStaleUnpaidPurchase(id: string, at: Date): Promise<void> {
  await prisma.packagePurchase.updateMany({
    where: { id, status: PURCHASE_STATUS.PENDING_PAYMENT },
    data: { updatedAt: at },
  });
}

export async function findPaidOrderForPurchase(purchaseId: string): Promise<PaymentOrder | null> {
  return prisma.paymentOrder.findFirst({
    where: { packagePurchaseId: purchaseId, status: 'paid' },
    orderBy: [{ paidAt: 'desc' }, { createdAt: 'desc' }],
  });
}

/**
 * Klaim pembukaan checkout paket dianggap masih berjalan selama ini. HARUS lebih lama dari panggilan
 * WooCommerce yang paling lambat: fetch createWcOrder tidak punya timeout sendiri (dipakai bersama
 * booking biasa) dan baru menyerah di ~300 d (batas bawaan undici). Klaim yang basi lebih cepat
 * diambil alih selagi permintaan pertama masih menunggu, dan lahirlah order kedua.
 */
export const PAYMENT_CLAIM_STALE_MS = 6 * 60_000;

export function paymentClaimKey(purchaseId: string): string {
  return `paket-bayar:${purchaseId}`;
}

export type PaymentClaim =
  /** `token` menandai pemilik klaim; dibutuhkan untuk melepasnya. */
  | { ok: true; key: string; token: string }
  | { ok: false; reason: 'not_found' | 'not_pending' | 'already_initiated' };

async function paymentState(tx: Prisma.TransactionClient, purchaseId: string, now: Date) {
  // Klaim dibaca SEBELUM order (lihat claimPackagePayment).
  const held = await tx.bookingIdempotencyKey.findUnique({ where: { key: paymentClaimKey(purchaseId) } });
  if (held && held.createdAt.getTime() > now.getTime() - PAYMENT_CLAIM_STALE_MS) return { live: true, held };
  const order = await tx.paymentOrder.findFirst({
    where: { packagePurchaseId: purchaseId, status: { in: ['pending', 'paid'] } },
    select: { id: true },
  });
  return { live: order !== null, held };
}

/**
 * Batal tak dibayar, di bawah kunci baris yang sama dengan claimPackagePayment: checkout yang sedang
 * dibuka (klaim segar) sama dengan order pending/paid, jadi pembelian tidak disentuh. false juga
 * bila pembelian tidak lagi pending_payment.
 */
export async function cancelPurchaseIfNoPayment(id: string, reason: string, at: Date): Promise<boolean> {
  return prisma.$transaction(
    async (tx) => {
      const locked = await tx.$queryRaw<Array<{ status: string }>>`
        SELECT status FROM package_purchases WHERE id = ${id} FOR UPDATE`;
      if (locked[0]?.status !== PURCHASE_STATUS.PENDING_PAYMENT) return false;
      if ((await paymentState(tx, id, at)).live) return false;
      await tx.packagePurchase.update({
        where: { id },
        data: { status: PURCHASE_STATUS.CANCELLED, cancelledAt: at, cancelReason: reason },
      });
      return true;
    },
    { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted },
  );
}

/**
 * Satu pembukaan checkout per pembelian (spec 2026-12-18 §5.1). Baris pembelian dikunci FOR UPDATE;
 * di bawah kunci itu klaim lalu order pending/paid diperiksa, dan klaim ditulis sebagai baris
 * booking_idempotency_keys `paket-bayar:<id>`. Klaim HARUS dibaca sebelum order: pemenang mencatat
 * order lalu melepas klaim tanpa memegang kunci ini, jadi klaim yang sudah hilang menjamin ordernya
 * sudah terlihat oleh pembacaan sesudahnya (urutan sebaliknya bisa melewatkan keduanya).
 * Klaim bukan baris payment_orders: wcOrderId di sana NOT NULL dan unik, padahal order WooCommerce baru dibuat SESUDAH transaksi ini, di luar kunci.
 * package_purchases dan payment_orders dibaca dengan dua query (kolase berbeda, JOIN mentah galat 1267).
 * Hanya klien `tx` di dalam transaksi.
 */
export async function claimPackagePayment(purchaseId: string, now: Date): Promise<PaymentClaim> {
  const key = paymentClaimKey(purchaseId);
  return prisma.$transaction(
    async (tx) => {
      const locked = await tx.$queryRaw<Array<{ status: string }>>`
        SELECT status FROM package_purchases WHERE id = ${purchaseId} FOR UPDATE`;
      if (locked.length === 0) return { ok: false, reason: 'not_found' } as const;
      if (locked[0].status !== PURCHASE_STATUS.PENDING_PAYMENT) return { ok: false, reason: 'not_pending' } as const;
      const { live, held } = await paymentState(tx, purchaseId, now);
      if (live) return { ok: false, reason: 'already_initiated' } as const;
      // Disimpan di kolom fingerprint (Char 64); diganti saat klaim basi diambil alih.
      const token = randomBytes(32).toString('hex');
      if (held) await tx.bookingIdempotencyKey.update({ where: { key }, data: { fingerprint: token, createdAt: now } });
      else await tx.bookingIdempotencyKey.create({ data: { key, fingerprint: token, createdAt: now } });
      return { ok: true, key, token } as const;
    },
    { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted },
  );
}

/** Hanya menghapus klaim milik `token`: permintaan lambat tidak boleh melepas klaim pengambil alih. */
export async function releasePackagePaymentClaim(key: string, token: string): Promise<void> {
  await prisma.bookingIdempotencyKey.deleteMany({ where: { key, fingerprint: token } });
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

/* ------------------------------------------------------------------ */
/* Rekonsiliasi fase 3 (spec 2026-12-18 §3)                            */
/* ------------------------------------------------------------------ */

const DAY_MS = 86_400_000;

/**
 * Pembelian active yang setiap itemnya punya sesi consumed sebanyak quantity. Hanya tabel aplikasi
 * (kolase sama); service memeriksa ulang dengan isFullyConsumed sebelum menulis.
 */
export async function listFullyConsumedActivePurchaseIds(limit: number): Promise<string[]> {
  const rows = await prisma.$queryRaw<Array<{ id: string }>>`
    SELECT p.id AS id
      FROM package_purchases p
     WHERE p.status = ${PURCHASE_STATUS.ACTIVE}
       AND NOT EXISTS (
         SELECT 1 FROM package_purchase_items i
          WHERE i.purchaseId = p.id
            AND i.quantity > (SELECT COUNT(*) FROM package_purchase_sessions s
                               WHERE s.purchaseItemId = i.id AND s.status = ${SESSION_QUOTA_STATUS.CONSUMED}))
     ORDER BY p.updatedAt ASC
     LIMIT ${limit}`;
  return rows.map((r) => r.id);
}

export async function completePurchase(id: string): Promise<boolean> {
  const { count } = await prisma.packagePurchase.updateMany({
    where: { id, status: PURCHASE_STATUS.ACTIVE },
    data: { status: PURCHASE_STATUS.COMPLETED },
  });
  return count === 1;
}

/** Pembelian active yang masa berlakunya sudah lewat. expiresAt NULL (tanpa batas) tidak pernah ikut. */
export async function listExpiredActivePurchaseIds(now: Date, limit: number): Promise<string[]> {
  const rows = await prisma.packagePurchase.findMany({
    where: { status: PURCHASE_STATUS.ACTIVE, expiresAt: { lt: now } },
    select: { id: true },
    orderBy: { expiresAt: 'asc' },
    take: limit,
  });
  return rows.map((r) => r.id);
}

export async function expirePurchase(id: string, now: Date): Promise<boolean> {
  const { count } = await prisma.packagePurchase.updateMany({
    where: { id, status: PURCHASE_STATUS.ACTIVE, expiresAt: { lt: now } },
    data: { status: PURCHASE_STATUS.EXPIRED },
  });
  return count === 1;
}

/**
 * Pembelian active yang mungkin butuh pengingat: belum lewat, kedaluwarsa ≤ 14 hari lagi, masih bersisa
 * kuota, dan H-14 belum ditandai — atau H-3 belum ditandai padahal ≤ 3 hari lagi. reminderPlan (policy)
 * yang memutuskan; kueri ini hanya menyaring supaya batch tidak terisi pembelian yang tidak relevan.
 */
export async function listReminderCandidates(now: Date, limit: number): Promise<PurchaseRow[]> {
  const in14 = new Date(now.getTime() + REMINDER_LEAD_DAYS.h14 * DAY_MS);
  const in3 = new Date(now.getTime() + REMINDER_LEAD_DAYS.h3 * DAY_MS);
  const ids = await prisma.$queryRaw<Array<{ id: string }>>`
    SELECT p.id AS id
      FROM package_purchases p
     WHERE p.status = ${PURCHASE_STATUS.ACTIVE}
       AND p.expiresAt IS NOT NULL AND p.expiresAt > ${now} AND p.expiresAt <= ${in14}
       AND (p.reminder14SentAt IS NULL OR (p.reminder3SentAt IS NULL AND p.expiresAt <= ${in3}))
       AND EXISTS (
         SELECT 1 FROM package_purchase_items i
          WHERE i.purchaseId = p.id
            AND i.quantity > (SELECT COUNT(*) FROM package_purchase_sessions s
                               WHERE s.purchaseItemId = i.id
                                 AND s.status IN (${SESSION_QUOTA_STATUS.SCHEDULED}, ${SESSION_QUOTA_STATUS.CONSUMED})))
     ORDER BY p.expiresAt ASC
     LIMIT ${limit}`;
  if (ids.length === 0) return [];
  return (await prisma.packagePurchase.findMany({
    where: { id: { in: ids.map((r) => r.id) } },
    include: INCLUDE,
    orderBy: { expiresAt: 'asc' },
  })) as PurchaseRow[];
}

/** Diisi SETELAH email terkirim (atau klien tanpa email), supaya kegagalan kirim dicoba lagi jam berikutnya. */
export async function markRemindersSent(id: string, kinds: ReminderKind[], at: Date): Promise<void> {
  await prisma.packagePurchase.update({
    where: { id },
    data: {
      ...(kinds.includes('h14') ? { reminder14SentAt: at } : {}),
      ...(kinds.includes('h3') ? { reminder3SentAt: at } : {}),
    },
  });
}
