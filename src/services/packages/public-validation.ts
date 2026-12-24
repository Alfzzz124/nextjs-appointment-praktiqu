// src/services/packages/public-validation.ts
/**
 * Bentuk permintaan API publik paket sesi (spec 2026-12-08 §3, §4). Skema pembelian
 * ditambahkan di Task 6, skema jawaban OpenAPI di Task 13.
 */
import { z } from 'zod';
import { PATIENT_LANGUAGES } from '@/lib/patient-language';
import { PACKAGE_MAX_SESSIONS } from './validation';

export const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
/** Halaman booking mengirim `HH:MM`; `HH:MM:SS` diterima untuk pemanggil API. */
export const TIME_RE = /^\d{2}:\d{2}(:\d{2})?$/;
export const PACKAGE_ID_RE = /^[a-z0-9]{10,40}$/;
export const MAX_SLOT_RANGE_DAYS = 31;

export const slotRangeSchema = z
  .object({
    from: z.string().regex(DATE_RE, 'from harus YYYY-MM-DD'),
    to: z.string().regex(DATE_RE, 'to harus YYYY-MM-DD'),
  })
  .refine((r) => r.from <= r.to, { message: 'from harus sebelum atau sama dengan to' })
  .refine((r) => (Date.parse(r.to) - Date.parse(r.from)) / 86_400_000 < MAX_SLOT_RANGE_DAYS, {
    message: 'Rentang tanggal paling panjang 31 hari',
  });

export const sessionRequestSchema = z.object({
  packageItemId: z.string().regex(PACKAGE_ID_RE, 'packageItemId tidak sah'),
  date: z.string().regex(DATE_RE, 'date harus YYYY-MM-DD'),
  startTime: z.string().regex(TIME_RE, 'startTime harus HH:MM'),
});

export const createPurchaseSchema = z.object({
  packageId: z.string().regex(PACKAGE_ID_RE, 'packageId tidak sah'),
  clinicId: z.coerce.number().int().positive(),
  clientName: z.string().trim().min(1).max(255),
  clientEmail: z.string().trim().email(),
  clientMobile: z.string().trim().min(1).max(32),
  notes: z.string().max(1000).optional(),
  // Bahasa halaman booking; nilai lain dibuang, bukan menggagalkan pembelian.
  locale: z.enum(PATIENT_LANGUAGES).optional().catch(undefined),
  sessions: z.array(sessionRequestSchema).max(PACKAGE_MAX_SESSIONS).default([]),
});
export type CreatePurchaseInput = z.infer<typeof createPurchaseSchema>;

export const linkSessionSchema = z.object({
  purchaseItemId: z.string().regex(PACKAGE_ID_RE, 'purchaseItemId tidak sah'),
  date: z.string().regex(DATE_RE, 'date harus YYYY-MM-DD'),
  startTime: z.string().regex(TIME_RE, 'startTime harus HH:MM'),
});
export type LinkSessionInput = z.infer<typeof linkSessionSchema>;

/* ------------------------------------------------------------------ */
/* Jawaban — dibaca scripts/generate-openapi.ts                        */
/* ------------------------------------------------------------------ */

const paymentMethodSchema = z.enum(['xendit', 'paypal', 'card']);
const usdViewSchema = z.object({
  price: z.string(),
  taxes: z.array(z.object({ name: z.string(), amount: z.string() })),
  fee: z.string().nullable(),
  total: z.string(),
});
const daySlotsSchema = z.array(
  z.object({
    date: z.string(),
    slots: z.array(z.object({ date: z.string(), startTime: z.string(), endTime: z.string() })),
  }),
);

export const publicPackageSchema = z.object({
  id: z.string(),
  clinicId: z.number(),
  name: z.string(),
  description: z.string().nullable(),
  price: z.number(),
  priceUsd: z.string().nullable(),
  normalPrice: z.number(),
  savings: z.number(),
  validityDays: z.number().nullable(),
  totalSessions: z.number(),
  items: z.array(z.object({ id: z.string(), serviceId: z.number(), name: z.string(), durationMinutes: z.number(), quantity: z.number() })),
  paymentMethods: z.array(paymentMethodSchema),
  usd: usdViewSchema.nullable(),
});
export const publicPackageListResponseSchema = z.object({ data: z.array(publicPackageSchema) });

export const packageSlotsResponseSchema = z.object({
  data: z.object({ packageItemId: z.string(), lastDate: z.string(), days: daySlotsSchema }),
});
export const linkSlotsResponseSchema = z.object({
  data: z.object({ purchaseItemId: z.string(), lastDate: z.string().nullable(), days: daySlotsSchema }),
});

export const purchaseViewSchema = z.object({
  id: z.string(),
  status: z.enum(['pending_payment', 'active', 'completed', 'expired', 'cancelled']),
  packageName: z.string(),
  professionalName: z.string(),
  professionalId: z.number(),
  clinicId: z.number(),
  currency: z.enum(['IDR', 'USD']),
  price: z.number(),
  priceUsd: z.string().nullable(),
  validityDays: z.number().nullable(),
  purchasedAt: z.string().nullable(),
  expiresAt: z.string().nullable(),
  lastDate: z.string().nullable(),
  canSchedule: z.boolean(),
  cancelCutoffHours: z.number(),
  items: z.array(
    z.object({
      id: z.string(),
      serviceName: z.string(),
      durationMinutes: z.number(),
      quantity: z.number(),
      remaining: z.number(),
      available: z.boolean(),
    }),
  ),
  sessions: z.array(
    z.object({
      appointmentId: z.number(),
      purchaseItemId: z.string(),
      serviceName: z.string(),
      date: z.string().nullable(),
      startTime: z.string().nullable(),
      status: z.enum(['scheduled', 'consumed', 'returned']),
      appointmentStatus: z.enum(['CANCELLED', 'BOOKED', 'PENDING', 'CHECK_OUT', 'CHECK_IN']).nullable(),
      approval: z
        .object({
          state: z.string(),
          requestedAt: z.string(),
          decidedAt: z.string().nullable(),
          refundStatus: z.string(),
          isOverdue: z.boolean(),
        })
        .nullable(),
      cancellable: z.boolean(),
    }),
  ),
});
export const purchaseResponseSchema = z.object({ data: purchaseViewSchema });
/** Sesi checkout: hanya sesi origin `checkout` membawa token janji temu (spec 2026-12-18 §5b). */
const createdSessionSchema = purchaseViewSchema.shape.sessions.element.extend({ appointmentToken: z.string().optional() });
/** Tiga field register hanya ada bila server FE mengirim header `X-Praktiqu-Register: 1`; jangan diteruskan ke peramban. */
export const linkScheduledResponseSchema = z.object({
  data: purchaseViewSchema.extend({
    appointmentId: z.number().optional(),
    appointmentToken: z.string().optional(),
    client: z.object({ name: z.string(), email: z.string() }).optional(),
  }),
});
export const purchaseCreatedResponseSchema = z.object({
  data: purchaseViewSchema.extend({
    sessions: z.array(createdSessionSchema),
    paymentToken: z.string(),
    paymentMethods: z.array(paymentMethodSchema),
    usd: usdViewSchema.nullable(),
  }),
});
export const packagePaymentBodySchema = z.object({ token: z.string(), method: paymentMethodSchema.default('xendit') });
export const packagePaymentResponseSchema = z.object({
  data: z.object({ checkoutUrl: z.string(), chargedAmount: z.number(), chargedCurrency: z.string() }),
});
export const packagePaymentStatusResponseSchema = z.object({
  data: z.object({
    status: z.enum(['pending', 'paid', 'failed', 'expired', 'cancelled']),
    expectedAmount: z.number(),
    chargedAmount: z.number(),
    chargedCurrency: z.string(),
    purchaseStatus: z.string(),
    scheduleToken: z.string().nullable(),
    purchase: purchaseViewSchema.nullable(),
  }),
});
export const reconcileResponseSchema = z.object({
  data: z.object({
    checked: z.number(),
    returned: z.number(),
    consumed: z.number(),
    confirmed: z.number(),
    cancelledSwept: z.number(),
    unpaidCancelled: z.number(),
    paymentsChecked: z.number(),
    paymentsRecovered: z.number(),
    paymentsStuck: z.number(),
    confirmationsRetried: z.number(),
    skipped: z.number(),
    orphaned: z.number(),
    expired: z.number(),
    remindersSent: z.number(),
    completed: z.number(),
    failed: z.number(),
    /** Hanya ada (true) bila lari lain masih memegang kunci; semua angkanya lalu 0. */
    lockedOut: z.literal(true).optional(),
  }),
});
