// src/services/packages/staff-validation.ts
/**
 * Masukan API staf pembelian paket (spec 2026-12-18 §2). Skema jawaban di bagian bawah dibaca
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

/** Bentuk dokumen badan yang sama, tanpa preprocess (generator OpenAPI tidak bisa membacanya). */
export const refundDoneBodyDocSchema = z.object({ note: z.string().max(500).nullable().optional() }).strict();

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

/* ------------------------------------------------------------------ */
/* Jawaban — dibaca scripts/generate-openapi.ts dan staff-contract    */
/* ------------------------------------------------------------------ */

const refundStatusSchema = z.enum(['NONE', 'NEEDED', 'DONE']);
const appointmentStatusSchema = z.enum(['CANCELLED', 'BOOKED', 'PENDING', 'CHECK_OUT', 'CHECK_IN']);
const personSchema = z.object({ id: z.number(), name: z.string() }).strict();

export const staffPurchaseItemSchema = z
  .object({
    id: z.string(),
    serviceName: z.string(),
    durationMinutes: z.number(),
    quantity: z.number(),
    used: z.number(),
    remaining: z.number(),
    available: z.boolean(),
  })
  .strict();

export const staffPurchaseRowSchema = z
  .object({
    id: z.string(),
    buyer: z.object({ patientId: z.number(), name: z.string(), email: z.string(), mobile: z.string().nullable() }).strict(),
    packageId: z.string(),
    packageName: z.string(),
    professional: personSchema,
    clinic: personSchema,
    status: z.enum(PURCHASE_STATUSES),
    createdAt: z.string(),
    purchasedAt: z.string().nullable(),
    expiresAt: z.string().nullable(),
    cancelledAt: z.string().nullable(),
    cancelReason: z.string().nullable(),
    currency: z.enum(['IDR', 'USD']),
    price: z.number(),
    priceUsd: z.string().nullable(),
    items: z.array(staffPurchaseItemSchema),
    totalSessions: z.number(),
    remainingSessions: z.number(),
    refundStatus: refundStatusSchema,
    refundAmount: z.string().nullable(),
  })
  .strict();

export const staffPurchaseSessionSchema = z
  .object({
    appointmentId: z.number(),
    purchaseItemId: z.string(),
    serviceName: z.string(),
    date: z.string().nullable(),
    startTime: z.string().nullable(),
    appointmentStatus: appointmentStatusSchema.nullable(),
    quotaStatus: z.enum(['scheduled', 'consumed', 'returned']),
    origin: z.enum(['checkout', 'link', 'staff']),
    amount: z.string(),
    createdAt: z.string(),
    resolvedAt: z.string().nullable(),
  })
  .strict();

export const staffPurchaseDetailSchema = staffPurchaseRowSchema
  .extend({
    sessions: z.array(staffPurchaseSessionSchema),
    refund: z
      .object({
        status: refundStatusSchema,
        amount: z.string().nullable(),
        note: z.string().nullable(),
        refundedAt: z.string().nullable(),
        closedBy: personSchema.nullable(),
      })
      .strict(),
    refundPreview: z.string().nullable(),
    lastDate: z.string().nullable(),
  })
  .strict();

export const quotaPurchaseSchema = z
  .object({
    purchaseId: z.string(),
    packageName: z.string(),
    professional: personSchema,
    clinicId: z.number(),
    expiresAt: z.string().nullable(),
    lastDate: z.string(),
    items: z.array(
      z
        .object({
          purchaseItemId: z.string(),
          mappingId: z.number(),
          serviceId: z.number(),
          serviceName: z.string(),
          durationMinutes: z.number(),
          quantity: z.number(),
          remaining: z.number(),
        })
        .strict(),
    ),
  })
  .strict();

const paginationSchema = z.object({
  currentPage: z.number(),
  totalPages: z.number(),
  totalItems: z.number(),
  itemsPerPage: z.number(),
});

export const staffPurchaseListResponseSchema = z.object({ data: z.array(staffPurchaseRowSchema), pagination: paginationSchema });
export const staffPurchaseResponseSchema = z.object({ data: staffPurchaseDetailSchema });
export const staffCancelResponseSchema = z.object({
  data: staffPurchaseDetailSchema,
  meta: z.object({ failedAppointmentIds: z.array(z.number()) }),
});
export const resendLinkResponseSchema = z.object({ data: z.object({ sentTo: z.string() }) });
export const packageQuotaResponseSchema = z.object({ data: z.array(quotaPurchaseSchema) });
export const staffScheduledResponseSchema = z.object({
  data: z.object({ appointmentId: z.number(), appointmentToken: z.string(), purchase: staffPurchaseDetailSchema }),
});
