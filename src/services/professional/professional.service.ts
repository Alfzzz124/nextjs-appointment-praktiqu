/**
 * Professional service — backed by WordPress, not the `professionals` shadow table.
 *
 * A professional IS a `wp_users` row carrying the `kiviCare_doctor` capability. The
 * `professionals` and `doctors` shadow tables were mirrors kept in sync by an importer
 * that Phase 4 deletes. See docs/architecture/shadow-tables-audit.md.
 *
 *  - Reads  → `repositories/wp/doctors.repo.ts` (direct SQL, as `billing/*` does)
 *  - Writes → `repositories/wp/doctors.write.ts` → plugin REST, so `kc_doctor_save`
 *             fires the welcome email, KiviCare's bookkeeping and Pro's custom fields.
 *  - Type, registration number and status live in `praktiqu_*` usermeta: KiviCare has
 *    no field for them, and its own `wp_users.user_status` is self-contradictory.
 *
 * Ids are `number` (`wp_users.ID`) — the same D2 break applied to clients.
 */

import { z } from 'zod';
import {
  PROFESSIONAL_STATUS,
  findDoctorById,
  findDoctorSignature,
  listDoctorClinicIds,
  listDoctors,
  type ProfessionalStatus,
  type ProfessionalType,
  type QualificationItem,
  type SpecialtyItem,
  type WpDoctor,
} from '@/repositories/wp/doctors.repo';
import { listSpecializations } from '@/repositories/wp/static-data.repo';
import { findDoctorPhotoUrl } from '@/repositories/wp/doctor-photos.repo';
import { listClinicNames } from '@/repositories/wp/clinics.repo';
import { createDoctor, updateDoctor } from '@/repositories/wp/doctors.write';
import { WpEndpointError } from '@/lib/wp-endpoint';
import {
  createProfessionalInputSchema,
  professionalListQuerySchema,
  statusChangeInputSchema,
  checkUniqueEmail,
  checkUniqueRegistrationNumber,
  buildFieldErrors,
  optionalRegistrationNumberSchema,
  emailSchema,
  specialtyIdsSchema,
} from './validation';
import { parseProfileFields } from './profile-fields';
import { findClinicClashForRename } from './name-slug';
import { professionalAudit, statusChangeAudit } from '@/lib/audit';

export { PROFESSIONAL_STATUS };
export type { ProfessionalStatus, ProfessionalType };

/* ------------------------------------------------------------------ */
/* Types                                                               */
/* ------------------------------------------------------------------ */

export interface ProfessionalListParams {
  page?: number;
  pageSize?: number;
  search?: string;
  status?: ProfessionalStatus;
  /** WordPress clinic id (`wp_kc_clinics.id`). */
  clinicId?: number;
  sortBy?: 'fullName' | 'email' | 'createdAt' | 'status';
  sortOrder?: 'asc' | 'desc';
}

export interface PaginatedResult<T> {
  data: T[];
  pagination: { page: number; pageSize: number; totalItems: number; totalPages: number };
}

/** API-facing shape, assembled from `wp_users` + `wp_usermeta`. */
export interface Professional {
  id: number;
  fullName: string;
  email: string;
  professionalType: ProfessionalType | null;
  registrationNumber: string | null;
  status: ProfessionalStatus;
  biography: string | null;
  specialties: string[];
  qualifications: string[];
  yearsOfExperience: string | null;
  contactNumber: string | null;
  timezone: string | null;
  createdAt: Date;
}

/** The single-professional read: everything in `Professional`, plus clinic membership. */
export interface ProfessionalDetail extends Professional {
  /**
   * Clinics the professional is mapped to (`wp_kc_doctor_clinic_mappings`), lowest first.
   * POST /professionals answers only `{ id }`, so this is how a caller confirms which
   * clinic a newly created professional actually landed in.
   */
  clinicIds: number[];
  /** The same clinics with their names, for the profile form's chips. */
  clinics: Array<{ id: number; name: string }>;
  /** Public URL of the profile photo, or null. */
  photoUrl: string | null;
  /** Specialties with their KiviCare ids (null for a label-only legacy entry). */
  specialtyItems: SpecialtyItem[];
  // The rest of KiviCare's Edit Doctor form (spec 2026-12-16).
  firstName: string | null;
  lastName: string | null;
  gender: string | null;
  dateOfBirth: string | null;
  address: string | null;
  city: string | null;
  country: string | null;
  postalCode: string | null;
  googleMapUrl: string | null;
  qualificationItems: QualificationItem[];
  /**
   * `doctor_signature` (a PNG data URL, or null). Present only when the caller asked
   * for it: the route does so for a SUPER_ADMIN or the professional themselves.
   */
  signature?: string | null;
}

export type ServiceError =
  | { _tag: 'validation'; errors: Record<string, string[]> }
  | { _tag: 'not_found' }
  | { _tag: 'conflict'; code: string; message: string }
  | { _tag: 'forbidden'; message: string };

export function isServiceError(err: unknown): err is ServiceError {
  return typeof err === 'object' && err !== null && '_tag' in err;
}

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */

function composeName(d: WpDoctor): string {
  const composed = [d.firstName, d.lastName].filter(Boolean).join(' ').trim();
  return composed || d.displayName || d.email;
}

export function toProfessional(d: WpDoctor): Professional {
  return {
    id: Number(d.id),
    fullName: composeName(d),
    email: d.email,
    professionalType: d.professionalType,
    registrationNumber: d.registrationNumber,
    status: d.status,
    biography: d.description,
    specialties: d.specialties,
    qualifications: d.qualifications,
    yearsOfExperience: d.yearsOfExperience,
    contactNumber: d.mobileNumber,
    timezone: d.timezone,
    createdAt: d.registeredAt,
  };
}

/** Map a plugin transport failure onto this service's error shape. */
function rethrowWpError(err: unknown): never {
  if (err instanceof WpEndpointError) {
    throw {
      _tag: 'conflict' as const,
      code: err.status === 409 ? 'conflict' : 'wp_write_failed',
      message: err.message,
    };
  }
  throw err;
}

function asValidationError(err: unknown): never {
  if (err instanceof z.ZodError) {
    throw { _tag: 'validation' as const, errors: buildFieldErrors(err.issues) };
  }
  throw err;
}

/* ------------------------------------------------------------------ */
/* Create                                                              */
/* ------------------------------------------------------------------ */

export async function createProfessional(
  input: z.infer<typeof createProfessionalInputSchema>,
  actorId: string,
  clinicIdOverride?: number,
): Promise<{ id: number }> {
  const parsed = createProfessionalInputSchema.safeParse(input);
  if (!parsed.success) {
    throw { _tag: 'validation' as const, errors: buildFieldErrors(parsed.error.issues) };
  }
  const data = parsed.data;

  try {
    if (data.registrationNumber !== undefined) {
      await checkUniqueRegistrationNumber(data.registrationNumber);
    }
    await checkUniqueEmail(data.email);
  } catch (err) {
    asValidationError(err);
  }

  const [firstName, ...rest] = data.fullName.trim().split(/\s+/);

  let created;
  try {
    created = await createDoctor({
      email: data.email,
      firstName: firstName ?? data.fullName,
      lastName: rest.join(' '),
      professionalType: data.professionalType as ProfessionalType,
      registrationNumber: data.registrationNumber,
      description: data.biography ?? undefined,
      specialties: data.specialties as string[] | undefined,
      clinicId: clinicIdOverride ?? data.clinicId,
    });
  } catch (err) {
    rethrowWpError(err);
  }

  await professionalAudit('professional.created', {
    professionalId: String(created.id),
    actorId,
    after: {
      fullName: data.fullName,
      professionalType: created.professionalType,
      status: created.status,
    },
  });

  return { id: created.id };
}

/* ------------------------------------------------------------------ */
/* Read                                                                */
/* ------------------------------------------------------------------ */

export async function getProfessional(
  id: number,
  opts: { withSignature?: boolean } = {},
): Promise<ProfessionalDetail | null> {
  const doctor = await findDoctorById(BigInt(id));
  if (!doctor) return null;

  const [clinicIds, photoUrl, clinicNames, signature] = await Promise.all([
    listDoctorClinicIds(doctor.id),
    findDoctorPhotoUrl(doctor.id),
    listClinicNames(),
    opts.withSignature ? findDoctorSignature(doctor.id) : Promise.resolve(null),
  ]);
  const names = new Map(clinicNames.map((c) => [c.id, c.name]));
  const ids = clinicIds.map(Number);

  return {
    ...toProfessional(doctor),
    clinicIds: ids,
    clinics: ids.map((cid) => ({ id: cid, name: names.get(cid) || `Klinik ${cid}` })),
    photoUrl,
    specialtyItems: doctor.specialtyItems ?? [],
    firstName: doctor.firstName,
    lastName: doctor.lastName,
    gender: doctor.gender,
    dateOfBirth: doctor.dateOfBirth,
    address: doctor.address,
    city: doctor.city,
    country: doctor.country,
    postalCode: doctor.postalCode,
    googleMapUrl: doctor.googleMapUrl ?? null,
    qualificationItems: doctor.qualificationItems ?? [],
    // Printed on medical documents: only for callers that checked the actor.
    ...(opts.withSignature ? { signature } : {}),
  };
}

/**
 * Self-service lookup. The JWT subject is a cuid in the auth mirror, so callers must
 * resolve it to a WordPress id (via `resolveKcActor`) before calling this.
 */
export async function getProfessionalByWpUserId(wpUserId: number): Promise<ProfessionalDetail | null> {
  return getProfessional(wpUserId);
}

export async function listProfessionals(
  params: ProfessionalListParams,
  actorClinicId?: number | null,
): Promise<PaginatedResult<Professional>> {
  const parsed = professionalListQuerySchema.safeParse(params);
  if (!parsed.success) {
    throw { _tag: 'validation' as const, errors: buildFieldErrors(parsed.error.issues) };
  }
  const { page, pageSize, search, status, sortBy, sortOrder } = parsed.data;

  // A scoped actor never widens past their own clinic, even if the query names another.
  const clinicId = actorClinicId ?? parsed.data.clinicId;

  const { items, total } = await listDoctors({
    page,
    perPage: pageSize,
    search,
    clinicIds: clinicId !== undefined && clinicId !== null ? [BigInt(clinicId)] : undefined,
    statuses: status ? [status as ProfessionalStatus] : undefined,
  });

  const data = items.map(toProfessional);

  // Sorted here rather than in SQL: fullName and status are assembled from wp_usermeta
  // with fallbacks, and duplicating that logic in SQL would let the two drift. A page
  // is at most 100 rows.
  const dir = sortOrder === 'desc' ? -1 : 1;
  data.sort((a, b) => {
    if (sortBy === 'createdAt') return (a.createdAt.getTime() - b.createdAt.getTime()) * dir;
    const av = String(a[sortBy] ?? '');
    const bv = String(b[sortBy] ?? '');
    return av.localeCompare(bv) * dir;
  });

  return {
    data,
    pagination: {
      page,
      pageSize,
      totalItems: total,
      totalPages: Math.max(1, Math.ceil(total / pageSize)),
    },
  };
}

/* ------------------------------------------------------------------ */
/* Update                                                              */
/* ------------------------------------------------------------------ */

/**
 * Fields a professional may change on their own profile: everything in KiviCare's Edit
 * Doctor form except the login email, clinics and status, which only a SUPER_ADMIN
 * changes (spec 2026-12-16 §2). SIP/SIK and type stay read-only for them too.
 */
const SELF_EDITABLE = new Set([
  'biography', 'specialties', 'specialtyIds', 'contactNumber',
  'firstName', 'lastName', 'gender', 'dateOfBirth', 'yearsOfExperience',
  'address', 'city', 'country', 'postalCode', 'googleMapUrl',
  'timezone', 'signature', 'qualifications',
]);

export async function updateProfessional(
  id: number,
  input: Record<string, unknown>,
  actorId: string,
  isSelfEdit = false,
): Promise<Professional> {
  const existing = await findDoctorById(BigInt(id));
  if (!existing) throw { _tag: 'not_found' as const };

  if (isSelfEdit) {
    const rejected = Object.keys(input).filter((k) => !SELF_EDITABLE.has(k));
    if (rejected.length > 0) {
      // Rejected rather than silently stripped: the email, clinics, status, SIP/SIK and
      // type are read-only for the professional themselves.
      throw {
        _tag: 'forbidden' as const,
        message: `Not editable on your own profile: ${rejected.join(', ')}`,
      };
    }
  }

  // SIP/SIK: a non-blank value must match the format and be unique; blank or null
  // clears it (it is optional). Absent leaves it alone.
  let registrationNumber: string | undefined;
  if ('registrationNumber' in input && input.registrationNumber !== undefined) {
    const parsedReg = optionalRegistrationNumberSchema.safeParse(input.registrationNumber);
    if (!parsedReg.success) {
      throw {
        _tag: 'validation' as const,
        errors: buildFieldErrors(
          parsedReg.error.issues.map((i) => ({ ...i, path: ['registrationNumber', ...i.path] })),
        ),
      };
    }
    registrationNumber = parsedReg.data ?? '';
    if (registrationNumber !== '') {
      try {
        await checkUniqueRegistrationNumber(registrationNumber, id);
      } catch (err) {
        asValidationError(err);
      }
    }
  }

  // Every other field is checked before anything is written, and all errors are
  // reported together so the profile form can mark each field at once.
  const errors: Record<string, string[]> = {};

  if (typeof input.biography === 'string' && input.biography.length > 2000) {
    errors.biography = ['Bio maksimal 2000 karakter'];
  }

  let email: string | undefined;
  if (input.email !== undefined) {
    const parsedEmail = emailSchema.safeParse(input.email);
    if (parsedEmail.success) email = parsedEmail.data;
    else errors.email = parsedEmail.error.issues.map((i) => i.message);
  }

  const profile = parseProfileFields(input, { timezone: existing.timezone });
  Object.assign(errors, profile.errors);

  let specialtyIds: number[] | undefined;
  if (input.specialtyIds !== undefined) {
    const parsedIds = specialtyIdsSchema.safeParse(input.specialtyIds);
    if (!parsedIds.success) {
      Object.assign(
        errors,
        buildFieldErrors(parsedIds.error.issues.map((i) => ({ ...i, path: ['specialtyIds', ...i.path] }))),
      );
    } else {
      const active = new Set((await listSpecializations()).map((s) => Number(s.id)));
      const unknown = parsedIds.data.filter((sid) => !active.has(sid));
      if (unknown.length > 0) {
        errors.specialtyIds = [`Spesialisasi tidak dikenal atau nonaktif: ${unknown.join(', ')}`];
      } else {
        specialtyIds = parsedIds.data;
      }
    }
  }

  // fullName (super admin) is split into first/last and ends up as the written name, so
  // it gets the same length rules and the same clinic-link check as firstName/lastName.
  let fullNameParts: { first: string; last: string } | undefined;
  if (typeof input.fullName === 'string') {
    const [first = '', ...rest] = input.fullName.trim().split(/\s+/);
    const last = rest.join(' ');
    if (first === '') errors.fullName = ['Nama lengkap wajib diisi'];
    else if (first.length > 60) errors.fullName = ['Nama depan maksimal 60 karakter'];
    else if (last.length > 120) errors.fullName = ['Nama belakang maksimal 120 karakter'];
    else fullNameParts = { first, last };
  }

  if (Object.keys(errors).length > 0) throw { _tag: 'validation' as const, errors };

  if (email !== undefined) {
    try {
      await checkUniqueEmail(email, id);
    } catch (err) {
      asValidationError(err);
    }
  }

  // The personal booking link is /{slug of the name}, and the FE resolves /{slug} to a
  // clinic first: a rename onto a clinic's slug would hand the link to the clinic.
  const finalFirst = fullNameParts?.first ?? profile.payload.firstName;
  const finalLast = fullNameParts?.last ?? profile.payload.lastName;
  if (finalFirst !== undefined || finalLast !== undefined) {
    const clash = await findClinicClashForRename(existing, { firstName: finalFirst, lastName: finalLast });
    if (clash) {
      throw {
        _tag: 'validation' as const,
        errors: {
          firstName: [`Nama ini sama dengan link klinik "${clash.name}". Pakai nama lain, misalnya dengan gelar.`],
        },
      };
    }
  }

  const payload: Parameters<typeof updateDoctor>[1] = { ...profile.payload };
  if (fullNameParts) {
    payload.firstName = fullNameParts.first;
    payload.lastName = fullNameParts.last;
  }
  if (email !== undefined) payload.email = email;
  // '' reaches the plugin, which deletes the number.
  if (registrationNumber !== undefined) payload.registrationNumber = registrationNumber;
  if (typeof input.professionalType === 'string') {
    payload.professionalType = input.professionalType as ProfessionalType;
  }
  // null clears the field, so `=== null` must reach the plugin as ''.
  if (typeof input.biography === 'string' || input.biography === null) {
    payload.description = (input.biography as string | null) ?? '';
  }
  if (Array.isArray(input.specialties)) payload.specialties = input.specialties as string[];
  if (specialtyIds !== undefined) payload.specialtyIds = specialtyIds;
  if (typeof input.clinicId === 'number') payload.clinicId = input.clinicId;

  if (Object.keys(payload).length > 0) {
    try {
      await updateDoctor(id, payload);
    } catch (err) {
      rethrowWpError(err);
    }
  }

  await professionalAudit('professional.updated', {
    professionalId: String(id),
    actorId,
    after: { fields: Object.keys(payload) },
  });

  const updated = await findDoctorById(BigInt(id));
  if (!updated) throw { _tag: 'not_found' as const };
  return toProfessional(updated);
}

/* ------------------------------------------------------------------ */
/* Status                                                              */
/* ------------------------------------------------------------------ */

export async function setProfessionalStatus(
  id: number,
  newStatus: ProfessionalStatus,
  actorId: string,
): Promise<void> {
  const parsed = statusChangeInputSchema.safeParse({ status: newStatus });
  if (!parsed.success) {
    throw { _tag: 'validation' as const, errors: buildFieldErrors(parsed.error.issues) };
  }

  const existing = await findDoctorById(BigInt(id));
  if (!existing) throw { _tag: 'not_found' as const };
  if (existing.status === newStatus) return;

  try {
    await updateDoctor(id, { status: newStatus });
  } catch (err) {
    rethrowWpError(err);
  }

  await statusChangeAudit(String(id), actorId, existing.status, newStatus);
}

export async function deactivateProfessional(id: number, actorId: string): Promise<void> {
  await setProfessionalStatus(id, PROFESSIONAL_STATUS.INACTIVE, actorId);
}

export async function activateProfessional(id: number, actorId: string): Promise<void> {
  await setProfessionalStatus(id, PROFESSIONAL_STATUS.ACTIVE, actorId);
}

/* ------------------------------------------------------------------ */
/* Bulk                                                                */
/* ------------------------------------------------------------------ */

/**
 * Sequential, not parallel: each call is an HTTP round trip that fires KiviCare hooks.
 * Individual failures are counted rather than thrown, so one bad id cannot abandon the
 * batch with no report of how far it got.
 */
async function bulkApplyStatus(ids: number[], status: ProfessionalStatus): Promise<number> {
  let applied = 0;
  for (const id of ids) {
    try {
      await updateDoctor(id, { status });
      applied += 1;
    } catch {
      // Swallowed deliberately — the returned count is the caller's signal.
    }
  }
  return applied;
}

/** Soft-delete: sets INACTIVE. Named to match KiviCare's /doctors/bulk/delete. */
export async function bulkDeleteProfessionals(ids: number[]): Promise<number> {
  if (ids.length === 0) return 0;
  return bulkApplyStatus(ids, PROFESSIONAL_STATUS.INACTIVE);
}

export async function bulkSetProfessionalStatus(
  ids: number[],
  status: ProfessionalStatus,
): Promise<number> {
  if (ids.length === 0) return 0;
  return bulkApplyStatus(ids, status);
}

/* ------------------------------------------------------------------ */
/* Export                                                              */
/* ------------------------------------------------------------------ */

export interface ProfessionalExportParams {
  /** The route confines a clinic admin to their own clinic; only a SUPER_ADMIN names one. */
  clinicId?: number;
  status?: ProfessionalStatus;
}

const EXPORT_PAGE = 100;

export async function exportProfessionals(
  params: ProfessionalExportParams,
): Promise<Professional[]> {
  const out: Professional[] = [];
  for (let page = 1; ; page += 1) {
    const { items, total } = await listDoctors({
      page,
      perPage: EXPORT_PAGE,
      clinicIds: params.clinicId ? [BigInt(params.clinicId)] : undefined,
      statuses: params.status ? [params.status] : undefined,
    });
    out.push(...items.map(toProfessional));
    // items.length === 0 also guards against a total that shrinks mid-sweep.
    if (items.length === 0 || out.length >= total) break;
  }
  return out.sort((a, b) => a.fullName.localeCompare(b.fullName));
}
