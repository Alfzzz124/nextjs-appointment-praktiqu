// src/services/packages/staff-validation.ts
/**
 * Masukan API staf pembelian paket (spec 2026-12-18 §2). Task 14 menambah skema jawaban yang dibaca
 * scripts/generate-openapi.ts. Rencana FE dibangun dari "Kontrak API staf" rencana BE fase 3.
 */
import { z } from 'zod';
import { DATE_RE, PACKAGE_ID_RE, TIME_RE } from './public-validation';

export const PURCHASE_STATUSES = ['pending_payment', 'active', 'completed', 'expired', 'cancelled'] as const;
export const STAFF_PAGE_MAX = 50;
/** Halaman tertinggi yang skip-nya, (page − 1) × perPage, masih bilangan bulat aman. */
const PAGE_NUMBER_MAX = Math.floor(Number.MAX_SAFE_INTEGER / STAFF_PAGE_MAX);

/** String kosong (`?q=`) dibaca sebagai tidak dikirim. */
const blankAsMissing = (v: unknown) => (typeof v === 'string' && v.trim() === '' ? undefined : v);

export const staffPurchaseListQuerySchema = z.object({
  doctorId: z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER).optional(),
  status: z.enum(PURCHASE_STATUSES).optional(),
  refund: z.enum(['needed']).optional(),
  patientId: z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER).optional(),
  q: z.preprocess(blankAsMissing, z.string().trim().min(2, 'Pencarian minimal 2 huruf').max(100).optional()),
  page: z.coerce.number().int().min(1).max(PAGE_NUMBER_MAX).default(1),
  perPage: z.coerce.number().int().min(1).max(STAFF_PAGE_MAX).default(STAFF_PAGE_MAX),
});
export type StaffPurchaseListQuery = z.infer<typeof staffPurchaseListQuerySchema>;

/** POST …/cancel. Alasan hanya masuk audit log; kolom cancelReason berisi 'staff'. */
export const cancelPurchaseBodySchema = z
  .object({ reason: z.string().trim().min(3, 'Alasan minimal 3 karakter').max(500, 'Alasan paling panjang 500 karakter') })
  .strict();

/** POST …/refund-done. Catatan kosong = tanpa catatan. */
export const refundDoneBodySchema = z
  .object({
    note: z.preprocess(blankAsMissing, z.string().trim().max(500, 'Catatan paling panjang 500 karakter').nullable().optional()),
  })
  .strict();

/** Panjang maksimum header Idempotency-Key Janji Manual dari kuota (kolom kunci varchar 191). */
export const IDEMPOTENCY_KEY_MAX = 128;

function isCalendarDate(v: string): boolean {
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
}
const isClockTime = (v: string): boolean => /^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/.test(v);

/** POST …/sessions — Janji Manual dari kuota. */
export const staffSessionBodySchema = z
  .object({
    purchaseItemId: z.string().regex(PACKAGE_ID_RE, 'purchaseItemId tidak sah'),
    // Di luar jadwal tidak ada slot yang mencocokkan jamnya, dan plugin menulis tanggal/jam apa adanya:
    // nilai yang tidak ada di kalender atau jam harus ditolak di sini.
    date: z.string().regex(DATE_RE, 'date harus YYYY-MM-DD').refine(isCalendarDate, 'Tanggal tidak ada di kalender'),
    startTime: z.string().regex(TIME_RE, 'startTime harus HH:MM').refine(isClockTime, 'Jam tidak sah'),
    outsideSchedule: z.boolean().default(false),
    /** Catatan janji, sama dengan Janji Manual (`notes` booking publik): ≤ 1000, tidak dipangkas. */
    notes: z.string().max(1000, 'Catatan paling panjang 1000 karakter').optional(),
  })
  .strict();
export type StaffSessionInput = z.infer<typeof staffSessionBodySchema>;
