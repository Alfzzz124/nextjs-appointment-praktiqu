// src/services/packages/staff-validation.ts
/**
 * Masukan API staf pembelian paket (spec 2026-12-18 §2). Task 14 menambah skema jawaban yang dibaca
 * scripts/generate-openapi.ts. Rencana FE dibangun dari "Kontrak API staf" rencana BE fase 3.
 */
import { z } from 'zod';

export const PURCHASE_STATUSES = ['pending_payment', 'active', 'completed', 'expired', 'cancelled'] as const;
export const STAFF_PAGE_MAX = 50;

/** String kosong (`?q=`) dibaca sebagai tidak dikirim. */
const blankAsMissing = (v: unknown) => (typeof v === 'string' && v.trim() === '' ? undefined : v);

export const staffPurchaseListQuerySchema = z.object({
  doctorId: z.coerce.number().int().positive().optional(),
  status: z.enum(PURCHASE_STATUSES).optional(),
  refund: z.enum(['needed']).optional(),
  patientId: z.coerce.number().int().positive().optional(),
  q: z.preprocess(blankAsMissing, z.string().trim().min(2, 'Pencarian minimal 2 huruf').max(100).optional()),
  page: z.coerce.number().int().min(1).default(1),
  perPage: z.coerce.number().int().min(1).max(STAFF_PAGE_MAX).default(STAFF_PAGE_MAX),
});
export type StaffPurchaseListQuery = z.infer<typeof staffPurchaseListQuerySchema>;
