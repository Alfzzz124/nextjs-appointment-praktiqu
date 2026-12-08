/**
 * Bentuk permintaan dan jawaban /api/v1/service-packages.
 *
 * Pesan berbahasa Indonesia karena FE meneruskannya apa adanya ke psikolog dan admin.
 * Spec: docs/superpowers/specs/2026-12-08-paket-sesi-design.md §2
 */
import { z } from 'zod';
import { descriptionSchema } from '@/services/service-catalog/validation';

export const PACKAGE_MAX_ITEMS = 10;
export const PACKAGE_MAX_ITEM_QUANTITY = 20;
export const PACKAGE_MAX_SESSIONS = 20;
export const PACKAGE_MAX_VALIDITY_DAYS = 730;

const idSchema = z.number().int().positive();

const nameSchema = z
  .string()
  .transform((v) => v.replace(/\s+/g, ' ').trim())
  .pipe(z.string().min(2, 'Nama paket 2–150 karakter').max(150, 'Nama paket 2–150 karakter'));

const priceSchema = z
  .number()
  .int('Harga paket harus bilangan bulat (Rp)')
  .min(0, 'Harga paket tidak boleh negatif');

/** Sama dengan harga dolar layanan: string desimal polos, supaya 55.10 tidak pulang sebagai 55.1. */
const priceUsdSchema = z
  .string()
  .trim()
  .regex(/^\d{1,6}(\.\d{1,2})?$/, 'Harga dolar maksimal 2 angka di belakang koma, mis. 90 atau 90.50')
  .refine((v) => Number(v) <= 100_000, 'Harga dolar 0–100000');

const validitySchema = z
  .number()
  .int('Masa berlaku 1–730 hari')
  .min(1, 'Masa berlaku 1–730 hari')
  .max(PACKAGE_MAX_VALIDITY_DAYS, 'Masa berlaku 1–730 hari')
  .nullable();

const itemSchema = z.object({
  mappingId: idSchema,
  quantity: z
    .number()
    .int('Jumlah sesi per layanan 1–20')
    .min(1, 'Jumlah sesi per layanan 1–20')
    .max(PACKAGE_MAX_ITEM_QUANTITY, 'Jumlah sesi per layanan 1–20'),
});

const itemsSchema = z
  .array(itemSchema)
  .min(1, 'Paket harus berisi minimal satu layanan')
  .max(PACKAGE_MAX_ITEMS, 'Paket berisi paling banyak 10 layanan')
  .superRefine((items, ctx) => {
    const seen = new Set<number>();
    items.forEach((it, i) => {
      if (seen.has(it.mappingId)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: [i, 'mappingId'],
          message: 'Layanan ini sudah ada di paket. Naikkan jumlah sesinya saja',
        });
      }
      seen.add(it.mappingId);
    });
    const total = items.reduce((s, it) => s + it.quantity, 0);
    if (total > PACKAGE_MAX_SESSIONS) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Total sesi dalam satu paket paling banyak 20' });
    }
  });

/**
 * Rupiah ATAU dolar, tepat satu: menerima keduanya berarti menebak mana yang menang,
 * dan tebakan itu menjadi harga yang dibayar klien.
 */
function onePrice(required: boolean) {
  return (v: { price?: number; priceUsd?: string }, ctx: z.RefinementCtx) => {
    if (v.price !== undefined && v.priceUsd !== undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['priceUsd'],
        message: 'Kirim harga rupiah atau harga dolar, bukan keduanya',
      });
    }
    if (required && v.price === undefined && v.priceUsd === undefined) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['price'], message: 'Harga paket wajib diisi' });
    }
  };
}

/**
 * `doctorId`: wajib untuk admin dan super admin, diabaikan untuk psikolog (dirinya sendiri).
 * `clinicId`: wajib untuk super admin, diabaikan untuk admin klinik (kliniknya sendiri), dan
 * untuk psikolog hanya kalau ia praktik di beberapa klinik. Lihat `resolveCreateTarget`.
 */
export const createPackageSchema = z
  .object({
    name: nameSchema,
    doctorId: idSchema.optional(),
    clinicId: idSchema.optional(),
    items: itemsSchema,
    price: priceSchema.optional(),
    priceUsd: priceUsdSchema.optional(),
    validityDays: validitySchema.optional(),
    description: descriptionSchema.optional(),
    isActive: z.boolean().default(true),
    isPublic: z.boolean().default(true),
  })
  .superRefine(onePrice(true));

/** Psikolog dan klinik paket tidak bisa dipindah: hapus lalu buat paket baru. */
export const updatePackageSchema = z
  .object({
    name: nameSchema.optional(),
    items: itemsSchema.optional(),
    price: priceSchema.optional(),
    priceUsd: priceUsdSchema.optional(),
    validityDays: validitySchema.optional(),
    description: descriptionSchema.optional(),
    isActive: z.boolean().optional(),
    isPublic: z.boolean().optional(),
  })
  .superRefine(onePrice(false))
  .refine((v) => Object.keys(v).length > 0, { message: 'Minimal satu field harus dikirim' });

/** `includeInactive` dibaca sebagai string literal: `z.coerce.boolean()` mengubah 'false' jadi true. */
export const listPackagesQuerySchema = z.object({
  clinicId: z.coerce.number().int().positive().optional(),
  doctorId: z.coerce.number().int().positive().optional(),
  includeInactive: z
    .enum(['true', 'false'])
    .transform((v) => v === 'true')
    .optional(),
});

/** cuid: huruf kecil dan angka. Segmen lain menjadi 400 sebelum sampai ke kueri. */
export const packageIdSchema = z.string().regex(/^[a-z0-9]{10,40}$/);

export type CreatePackageInput = z.infer<typeof createPackageSchema>;
export type UpdatePackageInput = z.infer<typeof updatePackageSchema>;
export type ListPackagesQuery = z.infer<typeof listPackagesQuerySchema>;
export type PackageItemInput = z.infer<typeof itemSchema>;

/* ------------------------------------------------------------------ */
/* Jawaban — dibaca scripts/generate-openapi.ts                        */
/* ------------------------------------------------------------------ */

export const packageItemViewSchema = z.object({
  id: z.string(),
  mappingId: z.number().int(),
  serviceId: z.number().int().nullable(),
  name: z.string(),
  durationMinutes: z.number().int().nullable(),
  quantity: z.number().int(),
  price: z.number().nullable().describe('Harga normal per sesi (rupiah, dari mapping)'),
  priceUsd: z.string().nullable(),
  available: z.boolean().describe('false kalau layanannya kini nonaktif, dihapus, atau pindah psikolog/klinik'),
});

export const packageViewSchema = z.object({
  id: z.string(),
  doctorId: z.number().int(),
  clinicId: z.number().int(),
  name: z.string(),
  description: z.string().nullable(),
  price: z.number().int().describe('Harga paket dalam rupiah (diturunkan dari priceUsd kalau ada)'),
  priceUsd: z.string().nullable(),
  normalPrice: z.number().int().describe('Σ harga normal × jumlah sesi, rupiah'),
  normalPriceUsd: z.string().nullable().describe('Hanya kalau semua layanan di paket berharga dolar'),
  savings: z.number().int().describe('normalPrice − price, minimal 0'),
  savingsUsd: z.string().nullable(),
  validityDays: z.number().int().nullable(),
  isActive: z.boolean(),
  isPublic: z.boolean(),
  hasPurchases: z.boolean(),
  totalSessions: z.number().int(),
  items: z.array(packageItemViewSchema),
  createdAt: z.string(),
  updatedAt: z.string(),
});

export const packageListResponseSchema = z.object({ packages: z.array(packageViewSchema) });
export const deletePackageResponseSchema = z.object({ ok: z.literal(true) });
