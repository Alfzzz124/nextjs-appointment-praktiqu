/**
 * Request shapes for `/api/v1/services`.
 *
 * The bounds are KiviCare's, read off `DoctorServiceController::validateDuration` and
 * `::validateStatus` — 1..1440 minutes, status 0 or 1 — not invented here.
 */
import { z } from 'zod';
import {
  DESCRIPTION_MAX_CHARS,
  DESCRIPTION_MAX_WORDS,
  charCount,
  countWords,
  normalizeDescription,
} from '@/repositories/wp/description-marker';

const flag = z.union([z.literal(0), z.literal(1)]);

const nameSchema = z.string().trim().min(1, 'Service name is required').max(255);
const durationSchema = z
  .number()
  .int('Duration must be a whole number of minutes')
  .min(1, 'Duration must be between 1 and 1440 minutes')
  .max(1440, 'Duration must be between 1 and 1440 minutes');
const priceSchema = z.number().min(0, 'Price cannot be negative');
const idSchema = z.number().int().positive();

/**
 * A service type the user typed instead of picking (2026-11-30). Runs of spaces collapse
 * to one, so "Sesi  Online" and "Sesi Online" are the same type. Resolved in service.ts:
 * an existing type visible to the clinic with the same label (ignoring case) is reused,
 * otherwise a new one is made for that clinic only.
 */
const categoryNameSchema = z
  .string()
  .transform((v) => v.replace(/\s+/g, ' ').trim())
  .pipe(
    z
      .string()
      .min(2, 'Service type must be 2 to 100 characters')
      .max(100, 'Service type must be 2 to 100 characters'),
  );

/**
 * Harga dolar: STRING desimal polos, maksimal 2 desimal, 0–100.000.
 *
 * String dan bukan angka supaya format masukan dan format penyimpanan punya satu aturan
 * (`usd-price-marker.ts`), dan supaya `55.10` tidak pulang sebagai `55.1`. Notasi ilmiah,
 * tanda, dan titik menggantung ditolak — `Number()` menerimanya dan akan menyimpan angka
 * yang tidak pernah diketik siapa pun.
 */
const priceUsdSchema = z
  .string()
  .trim()
  .regex(/^\d{1,6}(\.\d{1,2})?$/, 'priceUsd must be a plain amount with at most 2 decimals')
  .refine((v) => Number(v) <= 100_000, 'priceUsd must be from 0 to 100000');

/**
 * Keterangan program (spec 2026-12-07 §2): teks polos, maks 200 kata DAN 2.000 karakter.
 *
 * Dinormalisasi dulu, baru dihitung, supaya baris kosong beruntun atau spasi di ujung tidak
 * menghabiskan jatah. Batas karakter menutup celah 200 "kata" tanpa spasi. `null` dan `''`
 * sama-sama keluar sebagai `''`, yang berarti hapus; tidak dikirim = tidak disentuh.
 * Pesannya berbahasa Indonesia karena FE meneruskannya apa adanya ke psikolog.
 */
export const descriptionSchema = z
  .string()
  .nullable()
  .transform((v) => (v === null ? '' : normalizeDescription(v)))
  .superRefine((v, ctx) => {
    if (countWords(v) > DESCRIPTION_MAX_WORDS) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `Keterangan program maksimal ${DESCRIPTION_MAX_WORDS} kata`,
      });
    }
    if (charCount(v) > DESCRIPTION_MAX_CHARS) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `Keterangan program maksimal ${DESCRIPTION_MAX_CHARS} karakter`,
      });
    }
  });

/**
 * `price` rupiah dan `priceUsd` saling eksklusif. Menerima keduanya berarti menebak mana
 * yang menang, dan tebakan itu menjadi harga yang dibayar klien.
 */
function onePrice(required: boolean) {
  return (v: { price?: number; priceUsd?: string }, ctx: z.RefinementCtx) => {
    if (v.price !== undefined && v.priceUsd !== undefined) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['priceUsd'], message: 'Send price or priceUsd, not both' });
    }
    if (required && v.price === undefined && v.priceUsd === undefined) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['price'], message: 'price or priceUsd is required' });
    }
  };
}

/**
 * `categoryId` (pick from the list) and `categoryName` (type a new one) are alternatives.
 * Both at once would mean guessing which the user meant.
 */
function oneCategory(required: boolean) {
  return (v: { categoryId?: number; categoryName?: string }, ctx: z.RefinementCtx) => {
    if (v.categoryId !== undefined && v.categoryName !== undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['categoryName'],
        message: 'Send categoryId or categoryName, not both',
      });
    }
    if (required && v.categoryId === undefined && v.categoryName === undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['categoryId'],
        message: 'Pick a service type or type a new one',
      });
    }
  };
}

/**
 * One duration option in a PUT. Same bounds as the service's own duration and price.
 * `id` is the option's mapping id; absent means "create".
 */
export const durationOptionInputSchema = z
  .object({
    id: idSchema.optional(),
    duration: durationSchema,
    price: priceSchema.optional(),
    priceUsd: priceUsdSchema.optional(),
  })
  .superRefine(onePrice(true));

/**
 * `.strip()` is the default, and it is load-bearing here: `maxClients` has no column
 * anywhere, and silently accepting it would be the exact pattern this dashboard has
 * already had cleaned out twice. Unknown keys are dropped, never stored.
 */
export const createServiceSchema = z.object({
  name: nameSchema,
  categoryId: idSchema.optional(),
  categoryName: categoryNameSchema.optional(),
  price: priceSchema.optional(),
  /** Hanya untuk klinik internasional berkurs; lihat `priceWrite` di service.ts. */
  priceUsd: priceUsdSchema.optional(),
  duration: durationSchema,
  doctorIds: z.array(idSchema).min(1, 'At least one professional is required'),
  /**
   * Ignored for CLINIC_ADMIN, who is pinned to their own clinic. SUPER_ADMIN must send it.
   * A PROFESSIONAL may omit it only when they practise at exactly one active clinic.
   */
  clinicId: idSchema.optional(),
  telemedService: z.enum(['yes', 'no']).default('no'),
  status: flag.default(1),
  isPublic: flag.default(1),
  /** Keterangan program; kosong atau tidak dikirim = tanpa keterangan. */
  description: descriptionSchema.optional(),
})
  .superRefine(onePrice(true))
  .superRefine(oneCategory(true));

/**
 * `doctorIds` and `clinicId` are absent on purpose. Moving a service to another
 * psychologist means deleting this mapping and creating another; that keeps PUT to one
 * row and one meaning.
 */
export const updateServiceSchema = z
  .object({
    name: nameSchema.optional(),
    categoryId: idSchema.optional(),
    categoryName: categoryNameSchema.optional(),
    price: priceSchema.optional(),
    /**
     * Mengirim `price` rupiah ke layanan yang sudah ber-harga-dolar MEMBUANG harga
     * dolarnya — jalan sadar untuk membatalkan konversi.
     */
    priceUsd: priceUsdSchema.optional(),
    duration: durationSchema.optional(),
    telemedService: z.enum(['yes', 'no']).optional(),
    status: flag.optional(),
    isPublic: flag.optional(),
    /** `''`/`null` menghapus; tidak dikirim = tidak disentuh. */
    description: descriptionSchema.optional(),
    /**
     * The complete list of extra durations. Absent: options untouched. Present: rows
     * without `id` are created, rows with `id` updated, and options not listed removed.
     */
    durationOptions: z.array(durationOptionInputSchema).max(50).optional(),
  })
  .superRefine(onePrice(false))
  .superRefine(oneCategory(false))
  .refine((v) => Object.keys(v).length > 0, { message: 'At least one field is required' });

/**
 * `includeInactive` is parsed as a literal string rather than with `z.coerce.boolean()`,
 * which turns the string `'false'` into `true` — every non-empty string is truthy.
 */
export const listServicesQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  perPage: z.coerce.number().int().min(1).max(100).default(20),
  search: z.string().trim().min(1).optional(),
  clinicId: z.coerce.number().int().positive().optional(),
  professionalId: z.coerce.number().int().positive().optional(),
  includeInactive: z
    .enum(['true', 'false'])
    .transform((v) => v === 'true')
    .optional(),
});

export type CreateServiceInput = z.infer<typeof createServiceSchema>;
export type UpdateServiceInput = z.infer<typeof updateServiceSchema>;
export type ListServicesQuery = z.infer<typeof listServicesQuerySchema>;

/** RFC 7807 `fields`: one array of messages per offending path. */
export function toFieldErrors(err: z.ZodError): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const issue of err.issues) {
    const key = issue.path.join('.') || '_';
    (out[key] ??= []).push(issue.message);
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* Response shapes — consumed by scripts/generate-openapi.ts           */
/* ------------------------------------------------------------------ */

export const serviceCategorySchema = z.object({
  id: z.number().int(),
  label: z.string().nullable(),
  value: z.string().nullable(),
});

export const durationOptionSummarySchema = z.object({
  id: z.number().int().describe("The option's own mapping id"),
  serviceId: z.number().int().describe("The option's catalogue row id — what booking sends"),
  name: z.string(),
  durationMinutes: z.number().int().nullable(),
  price: z.number().nullable(),
  isActive: z.boolean(),
});

export const serviceSummarySchema = z.object({
  id: z.number().int().describe('The doctor-service mapping id'),
  serviceId: z.number().int().describe('The catalogue row id'),
  doctorId: z.number().int(),
  clinicId: z.number().int(),
  name: z.string(),
  category: serviceCategorySchema.nullable(),
  price: z.number().nullable().describe('The charge that applies, from the mapping'),
  durationMinutes: z.number().int().nullable(),
  telemedService: z.enum(['yes', 'no']),
  isPublic: z.boolean(),
  isActive: z.boolean(),
  description: z
    .string()
    .nullable()
    .describe('Keterangan program, teks polos. null kalau belum diisi; selalu null untuk baris opsi durasi'),
  durationOf: z
    .number()
    .int()
    .nullable()
    .describe('Parent mapping id when this row is a duration option (live or removed) of another service'),
  durationOptions: z
    .array(durationOptionSummarySchema)
    .describe("This service's live duration options, shortest first. Empty for an option row."),
});

export const serviceListResponseSchema = z.object({
  services: z.array(serviceSummarySchema),
  total: z.number().int(),
  page: z.number().int(),
  perPage: z.number().int(),
});

export const createdServiceSchema = z.object({
  serviceId: z.number().int(),
  name: z.string(),
  category: serviceCategorySchema,
  mappings: z.array(z.object({ id: z.number().int(), doctorId: z.number().int() })),
});

export const serviceCategoryListSchema = z.object({
  categories: z.array(
    serviceCategorySchema.extend({
      clinicId: z
        .number()
        .int()
        .nullable()
        .describe('null = built in, shown to every clinic; otherwise the only clinic that may use it'),
    }),
  ),
});

export const deleteServiceResponseSchema = z.object({ ok: z.literal(true) });
