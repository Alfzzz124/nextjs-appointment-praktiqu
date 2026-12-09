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
