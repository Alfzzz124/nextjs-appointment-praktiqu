/**
 * Zod validation schemas for Professional Management API.
 *
 * T006, T023, T024, T025 — validation for all professional endpoints.
 * RFC 7807 field-level errors: `fields` map with array of error strings per field.
 */

import { z } from 'zod';

// ============================================
// Common / Shared Schemas
// ============================================

/** SIP/SIK format: 3 letters + dash + 5 digits + dash + 4 digits.
 * Example: PSI-12345-2024
 */
const REGISTRATION_NUMBER_REGEX = /^[A-Z]{2,3}-\d{5}-\d{4}$/;

export const registrationNumberSchema = z.string().regex(
  REGISTRATION_NUMBER_REGEX,
  'Registration number must match format: AAA-NNNNN-YYYY (e.g., PSI-12345-2024)',
);

/**
 * SIP/SIK is optional: not every professional has one when their account is made, and
 * it can be added later. A blank string or null means "none" and parses to undefined,
 * so a form that sends an empty field is treated the same as one that omits it. A
 * non-blank value must still match the format.
 */
export const optionalRegistrationNumberSchema = z.preprocess(
  (v) => (v === null || (typeof v === 'string' && v.trim() === '') ? undefined : v),
  registrationNumberSchema.optional(),
);

/** Indonesian phone number format */
const PHONE_REGEX = /^(\+62|62|0)[0-9]{8,13}$/;

export const phoneSchema = z.string().regex(
  PHONE_REGEX,
  'Phone must be a valid Indonesian phone number (e.g., 08123456789 or +628123456789)',
);

/**
 * KiviCare's own format: "+{country code} {number without the leading 0}", e.g.
 * "+62 8545345236". '' clears it. A number saved without a code ("0815…") shows in
 * KiviCare as a US number, which is why the profile form always sends a code.
 */
const CONTACT_NUMBER_REGEX = /^\+[1-9][0-9]{0,3} [1-9][0-9]{5,14}$/;

/**
 * The old profile page always resends the stored number in whatever shape KiviCare or
 * the registration form saved it ("0815…", "62812…", "+62 812-3456-7890"). Bring those
 * to "+CC NNN" before validating, so saving from the old page never 422s on an
 * untouched phone. Anything that stays unrecognisable still fails the regex.
 */
export function normalizeContactNumber(input: string): string {
  const s = input.trim().replace(/[-.()]/g, '');
  if (s === '') return '';
  const spaced = /^(\+\d{1,4})\s+(.+)$/.exec(s);
  if (spaced) return `${spaced[1]} ${spaced[2].replace(/\s+/g, '').replace(/^0+/, '')}`;
  const compact = s.replace(/\s+/g, '');
  const m = /^(?:\+62|62|0)(\d+)$/.exec(compact);
  return m ? `+62 ${m[1]}` : compact;
}

export const contactNumberSchema = z
  .string({ invalid_type_error: 'Nomor HP harus teks' })
  .transform(normalizeContactNumber)
  .refine(
    (v) => v === '' || CONTACT_NUMBER_REGEX.test(v),
    'Nomor HP harus kode negara lalu nomor tanpa 0 di depan, mis. +62 81234567890',
  );

/** Specialty ids from KiviCare's list. Duplicates collapse; order is kept. */
export const specialtyIdsSchema = z
  .array(z.number().int().positive())
  .max(20, 'Maksimal 20 spesialisasi')
  .transform((ids) => [...new Set(ids)]);

// ============================================
// Profile fields — KiviCare's Edit Doctor form (spec 2026-12-16)
// ============================================

const text = (max: number, label: string) =>
  z.string({ invalid_type_error: `${label} harus teks` }).trim().max(max, `${label} maksimal ${max} karakter`);

export const emailSchema = z
  .string({ invalid_type_error: 'Email harus teks' })
  .trim()
  .email('Email tidak valid')
  .max(100, 'Email maksimal 100 karakter');

export const firstNameSchema = z
  .string({ invalid_type_error: 'Nama depan harus teks' })
  .trim()
  .min(1, 'Nama depan wajib diisi')
  .max(60, 'Nama depan maksimal 60 karakter');

export const lastNameSchema = text(120, 'Nama belakang');

export const genderSchema = z.enum(['male', 'female', 'other'], {
  errorMap: () => ({ message: 'Pilih gender: laki-laki, perempuan, atau lainnya' }),
});

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

function isRealDate(v: string): boolean {
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
}

/**
 * Today's calendar date in Asia/Jakarta (YYYY-MM-DD). The users are in Indonesia, so
 * "before today" must follow their calendar: the UTC date lags it by 7 hours and would
 * reject a birth date that is already "yesterday" in Jakarta.
 */
function todayJakarta(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jakarta' }).format(new Date());
}

/** '' clears it. Compared as text: both sides are YYYY-MM-DD. */
export const dateOfBirthSchema = z
  .string({ invalid_type_error: 'Tanggal lahir harus teks' })
  .trim()
  .refine(
    (v) => v === '' || (ISO_DATE.test(v) && isRealDate(v) && v >= '1900-01-01' && v < todayJakarta()),
    'Tanggal lahir harus tanggal sah antara 1900-01-01 dan kemarin',
  );

const EXPERIENCE_MESSAGE = 'Pengalaman harus bilangan bulat 0–70 tahun';
/** null clears it. */
export const yearsOfExperienceSchema = z
  .number({ invalid_type_error: EXPERIENCE_MESSAGE })
  .int(EXPERIENCE_MESSAGE)
  .min(0, EXPERIENCE_MESSAGE)
  .max(70, EXPERIENCE_MESSAGE)
  .nullable();

export const addressSchema = text(255, 'Alamat');
export const citySchema = text(100, 'Kota');
export const countrySchema = text(100, 'Negara');
export const postalCodeSchema = text(20, 'Kode pos');

function isHttpsUrl(v: string): boolean {
  try {
    return new URL(v).protocol === 'https:';
  } catch {
    return false;
  }
}

export const googleMapUrlSchema = text(500, 'Google Map URL').refine(
  (v) => v === '' || isHttpsUrl(v),
  'Google Map URL harus alamat https://',
);

/**
 * Any zone the runtime's ICU accepts. Intl.supportedValuesOf('timeZone') lists only
 * canonical names (no Asia/Kolkata, UTC, ...), so ask the formatter itself instead.
 */
function isKnownTimezone(v: string): boolean {
  try {
    new Intl.DateTimeFormat('en', { timeZone: v });
    return true;
  } catch {
    return false;
  }
}

export const timezoneSchema = z
  .string({ invalid_type_error: 'Zona waktu harus teks' })
  .trim()
  .refine((v) => v === '' || isKnownTimezone(v), 'Zona waktu tidak dikenal');

export const SIGNATURE_MAX_LENGTH = 200 * 1024;
const SIGNATURE_PREFIX = 'data:image/png;base64,';
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** A `data:image/png;base64,` URL with well-formed base64 that decodes to PNG bytes. */
export function isPngDataUrl(v: string): boolean {
  if (!v.startsWith(SIGNATURE_PREFIX)) return false;
  const b64 = v.slice(SIGNATURE_PREFIX.length);
  if (b64.length === 0 || b64.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(b64)) return false;
  const bytes = Buffer.from(b64, 'base64');
  return bytes.length >= PNG_MAGIC.length && bytes.subarray(0, PNG_MAGIC.length).equals(PNG_MAGIC);
}

/** '' clears it. The limit is on the whole data URL. */
export const signatureSchema = z
  .string({ invalid_type_error: 'Tanda tangan harus teks' })
  .refine((v) => v === '' || v.length <= SIGNATURE_MAX_LENGTH, 'Tanda tangan maksimal 200 KB')
  .refine((v) => v === '' || isPngDataUrl(v), 'Tanda tangan harus gambar PNG');

/** Current calendar year in Asia/Jakarta, like todayJakarta(). */
function yearJakarta(): number {
  return Number(todayJakarta().slice(0, 4));
}

/**
 * A row as KiviCare keeps it. The modal must never destroy stored data, so a row needs
 * only a degree OR a university, the year may be free text ("2010-2014") and the
 * certificate `file` is passed through untouched.
 */
const qualificationSchema = z
  .object({
    degree: z
      .string({ invalid_type_error: 'Gelar harus teks' })
      .trim()
      .max(120, 'Gelar maksimal 120 karakter')
      .optional()
      .transform((v) => v ?? ''),
    university: z
      .string({ invalid_type_error: 'Universitas harus teks' })
      .trim()
      .max(160, 'Universitas maksimal 160 karakter')
      .optional()
      .transform((v) => v ?? ''),
    year: z
      .string({ invalid_type_error: 'Tahun harus teks' })
      .trim()
      .max(20, 'Tahun maksimal 20 karakter')
      .refine(
        (y) => !/^\d{4}$/.test(y) || (Number(y) >= 1950 && Number(y) <= yearJakarta() + 1),
        'Tahun antara 1950 dan tahun depan',
      )
      .optional()
      .transform((v) => v ?? ''),
    file: z
      .string({ invalid_type_error: 'Berkas harus teks' })
      .max(500, 'Berkas maksimal 500 karakter')
      .optional()
      .transform((v) => v ?? ''),
  })
  .refine((q) => q.degree !== '' || q.university !== '', { message: 'Isi gelar atau universitas', path: ['degree'] });

export const qualificationsSchema = z
  .array(qualificationSchema, { invalid_type_error: 'Kualifikasi harus daftar' })
  .max(10, 'Maksimal 10 kualifikasi');

// ============================================
// Contact Info
// ============================================

export const contactInfoSchema = z.object({
  phone: phoneSchema.optional(),
  address: z.string().max(500).optional(),
  city: z.string().max(100).optional(),
}).passthrough(); // allow extra fields

// ============================================
// ProfessionalType enum values
// ============================================

export const professionalTypeEnum = z.enum([
  'PSIKOLOG_KLINIS',
  'PSIKOLOG_ANAK',
  'PSIKIATER',
  'KONSELOR',
]);

// ============================================
// ProfessionalStatus enum values
// ============================================

export const professionalStatusEnum = z.enum([
  'PENDING_ACTIVATION',
  'ACTIVE',
  'INACTIVE',
]);

// ============================================
// Availability Window
// ============================================

/**
 * One stretch of a day the professional works.
 *
 * The shape mirrors what `GET` returns and what `setWeeklySchedule` consumes: a KiviCare
 * day slug and wall-clock times, not a numeric weekday and minute offsets. The two used
 * to disagree — the route validated `{dayOfWeek, startMinute, endMinute}` and then handed
 * it to a service reading `{day, startTime, endTime}`, so every request 422'd whichever
 * shape it sent.
 */
const AVAILABILITY_TIME_RE = /^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/;

export const availabilityWindowSchema = z.object({
  day: z.enum(['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun']),
  startTime: z.string().regex(AVAILABILITY_TIME_RE, 'startTime must be HH:MM or HH:MM:SS'),
  endTime: z.string().regex(AVAILABILITY_TIME_RE, 'endTime must be HH:MM or HH:MM:SS'),
  slotDurationMinutes: z.coerce.number().int().min(1).max(240).default(30),
})
  // The `TIME` column and the service both speak HH:MM:SS; a form sends HH:MM.
  .transform((w) => ({ ...w, startTime: withSeconds(w.startTime), endTime: withSeconds(w.endTime) }))
  .refine(
    (data) => toMinutesOfDay(data.endTime) > toMinutesOfDay(data.startTime),
    { message: 'endTime must be after startTime' },
  );

function withSeconds(t: string): string { return t.length === 5 ? `${t}:00` : t; }

function toMinutesOfDay(t: string): number {
  const [h, m] = t.split(':');
  return Number(h) * 60 + Number(m);
}

export const setAvailabilityInputSchema = z.object({
  schedule: z.array(availabilityWindowSchema).min(1, 'At least one availability window is required'),
});

// ============================================
// Off Day
// ============================================

const DATE_STRING_REGEX = /^\d{4}-\d{2}-\d{2}$/;

export const createOffDayInputSchema = z.object({
  startDate: z.string().regex(DATE_STRING_REGEX, 'startDate must be YYYY-MM-DD'),
  endDate: z.string().regex(DATE_STRING_REGEX, 'endDate must be YYYY-MM-DD'),
  reason: z.string().max(255).optional(),
}).refine(
  (data) => {
    const start = new Date(data.startDate);
    const end = new Date(data.endDate);
    return end >= start;
  },
  { message: 'endDate must be greater than or equal to startDate' },
);

// ============================================
// Create Professional (US1)
// ============================================

export const createProfessionalInputSchema = z.object({
  // No userId: the WordPress user IS the professional, and the plugin creates it.
  // clinicId is a numeric wp_kc_clinics id, not a cuid (decision D2).
  clinicId: z.coerce.number().int().positive().optional(),
  fullName: z.string().min(2, 'Full name must be at least 2 characters').max(200),
  email: z.string().email('Invalid email address'),
  professionalType: professionalTypeEnum,
  registrationNumber: optionalRegistrationNumberSchema,
  biography: z.string().max(2000).optional(),
  specialties: z.array(z.string().max(100)).max(20).optional(),
  contactInfo: contactInfoSchema.optional(),
});

// ============================================
// Update Professional (Full — Super Admin / Clinic Admin)
// ============================================

export const updateProfessionalInputSchema = z.object({
  fullName: z.string().min(2).max(200).optional(),
  clinicId: z.coerce.number().int().positive().optional(),
  biography: z.string().max(2000).nullable().optional(),
  specialties: z.array(z.string().max(100)).max(20).nullable().optional(),
  contactInfo: contactInfoSchema.nullable().optional(),
});

// ============================================
// Self-Update (US2 — Professional edits own profile)
// ============================================
// Only biography, specialties, contactInfo can be updated.
// SIP/SIK and professionalType are read-only.

export const selfUpdateProfessionalInputSchema = z
  .object({
    biography: z.string().max(2000).nullable().optional(),
    specialties: z.array(z.string().max(100)).max(20).nullable().optional(),
    contactInfo: contactInfoSchema.nullable().optional(),
  })
  // Reject read-only fields (registrationNumber/SIP-SIK, professionalType, …)
  // rather than silently stripping them.
  .strict();

// ============================================
// Status Change
// ============================================

export const statusChangeInputSchema = z.object({
  status: professionalStatusEnum,
});

// ============================================
// Service Assignment
// ============================================

export const assignServiceInputSchema = z.object({
  serviceId: z.string().cuid('Invalid serviceId format'),
});

// ============================================
// Slot Query
// ============================================

export const slotQuerySchema = z.object({
  date: z.string().regex(DATE_STRING_REGEX, 'date must be YYYY-MM-DD'),
  serviceId: z.string().cuid('Invalid serviceId format'),
});

// ============================================
// List / Search Query Params
// ============================================

export const professionalListQuerySchema = z.object({
  page: z.coerce.number().int().positive().default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
  search: z.string().max(200).optional(),
  status: professionalStatusEnum.optional(),
  clinicId: z.coerce.number().int().positive().optional(),
  sortBy: z.enum(['fullName', 'email', 'createdAt', 'status']).default('createdAt'),
  sortOrder: z.enum(['asc', 'desc']).default('desc'),
});

// ============================================
// Field-level error builder (T025)
// ============================================

export interface FieldErrors {
  [field: string]: string[];
}

/**
 * Build a RFC 7807 problem response with field-level errors.
 * Used when Zod validation fails on a request body.
 */
export function buildFieldErrors(
  issues: z.ZodIssue[],
): FieldErrors {
  const errors: FieldErrors = {};
  for (const issue of issues) {
    const path = issue.path.join('.') || 'root';
    if (!errors[path]) errors[path] = [];
    errors[path].push(issue.message);
  }
  return errors;
}

// ============================================
// Unique validation helpers (T023, T024)
// ============================================

import { prisma } from '@/lib/db';
import { findDoctorByRegistrationNumber } from '@/repositories/wp/doctors.repo';

/**
 * Check that registrationNumber (SIP/SIK) is unique.
 *
 * Reads `wp_usermeta`, which has no unique index on (meta_key, meta_value) — so this is
 * check-then-write and inherently racy. The plugin re-checks immediately before the
 * insert, which is where the authoritative check lives; this one exists to give the
 * caller a field-level error instead of a bare 409.
 */
export async function checkUniqueRegistrationNumber(
  registrationNumber: string,
  excludeWpUserId?: number,
): Promise<void> {
  const existing = await findDoctorByRegistrationNumber(registrationNumber);
  if (existing && Number(existing.id) !== excludeWpUserId) {
    throw new z.ZodError([
      {
        code: 'custom',
        message: `Registration number "${registrationNumber}" is already in use`,
        path: ['registrationNumber'],
      },
    ]);
  }
}

/**
 * Check that the email is unused.
 *
 * Scoped to WordPress users generally, not just doctors: `wp_users.user_email` is
 * unique across every role, so a patient already holding the address would block the
 * insert just the same.
 */
export async function checkUniqueEmail(
  email: string,
  excludeWpUserId?: number,
): Promise<void> {
  const rows = await prisma.$queryRawUnsafe<Array<{ ID: bigint | number }>>(
    `SELECT ID FROM wp_users WHERE user_email = ? LIMIT 1`,
    email,
  );
  const owner = rows[0] ? Number(rows[0].ID) : null;
  if (owner !== null && owner !== excludeWpUserId) {
    throw new z.ZodError([
      {
        code: 'custom',
        message: `Email "${email}" is already registered`,
        path: ['email'],
      },
    ]);
  }
}
