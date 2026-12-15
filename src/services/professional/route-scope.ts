/**
 * Shared route plumbing for `/api/v1/professionals/*`.
 *
 * Every one of these routes needs the same three things, and repeating them fifteen
 * times is how the RBAC checks drifted apart in the first place:
 *
 *   1. Parse a numeric professional id (a `wp_users.ID`) from the path.
 *   2. Resolve the JWT actor to their WordPress id and clinic — the JWT subject is a
 *      cuid in the auth mirror, NOT the professional's id, so self-access must compare
 *      resolved WordPress ids.
 *   3. Decide whether the actor may see or edit that professional.
 */

import { NextResponse } from 'next/server';
import type { Actor } from '@/lib/auth';
import { resolveKcActor, type KcActor } from '@/services/billing/kc-actor';
import { findDoctorById } from '@/repositories/wp/doctors.repo';
import { prisma } from '@/lib/db';

/**
 * Professional ids are numeric now. A non-numeric segment must fail as 400 here —
 * unchecked it becomes NaN, and NaN reaching a SQL parameter has crashed this codebase
 * before.
 */
export function parseProfessionalId(raw: string): number | null {
  const id = Number(raw);
  return Number.isInteger(id) && id > 0 ? id : null;
}

export function invalidIdResponse(): NextResponse {
  return NextResponse.json(
    { type: '/errors/validation-error', title: 'Invalid professional id', status: 400 },
    { status: 400 },
  );
}

export type ProfessionalScope = {
  kc: KcActor;
  isSelf: boolean;
  /** True when the actor's clinic also maps this doctor. */
  sharesClinic: boolean;
};

/**
 * Resolve the actor and work out their relationship to this professional.
 *
 * Returns `null` when the professional does not exist, so callers 404 rather than
 * leaking existence through a 403.
 */
export async function scopeFor(actor: Actor, professionalId: number): Promise<ProfessionalScope | null> {
  const kc = await resolveKcActor(actor);
  const doctor = await findDoctorById(BigInt(professionalId));
  if (!doctor) return null;

  // Clinic scoping comes from wp_kc_doctor_clinic_mappings, not the JWT's practiceId —
  // that field is a cuid from the retired shadow schema and cannot be compared to a
  // KiviCare clinic id.
  let sharesClinic = false;
  if (kc.clinicId !== null) {
    const mapping = await prisma.kcDoctorClinicMapping.findFirst({
      where: { doctorId: doctor.id, clinicId: kc.clinicId },
      select: { id: true },
    });
    sharesClinic = mapping !== null;
  }

  return { kc, isSelf: kc.wpUserId === doctor.id, sharesClinic };
}

/** May the actor read this professional? */
export function canView(scope: ProfessionalScope, actorRole: Actor['role']): boolean {
  if (actorRole === 'SUPER_ADMIN') return true;
  // Clinic staff see only their own clinic's professionals.
  if (actorRole === 'CLINIC_ADMIN' || actorRole === 'RECEPTIONIST') return scope.sharesClinic;
  // A professional sees only themselves; anyone else is refused.
  return actorRole === 'PROFESSIONAL' && scope.isSelf;
}

/**
 * Profile-only writes (photo; the FE profile page): SUPER_ADMIN for anyone, a
 * professional for themselves. Narrower than `canEdit` on purpose — clinic staff do
 * not manage a professional's public profile (spec 2026-12-15).
 */
export function canEditOwnProfile(scope: ProfessionalScope, actorRole: Actor['role']): boolean {
  if (actorRole === 'SUPER_ADMIN') return true;
  return actorRole === 'PROFESSIONAL' && scope.isSelf;
}

/**
 * May the actor edit this professional?
 *
 * A professional may edit their own profile, but only a restricted field set — the
 * service enforces that separately via `isSelfEdit`.
 */
export function canEdit(scope: ProfessionalScope, actorRole: Actor['role']): boolean {
  if (actorRole === 'SUPER_ADMIN') return true;
  if (actorRole === 'CLINIC_ADMIN') return scope.sharesClinic;
  return actorRole === 'PROFESSIONAL' && scope.isSelf;
}

/**
 * May the actor read or write this professional's schedule AT `clinicId`?
 *
 * Call after `canView`/`canEdit`, which only say the actor may touch the professional at
 * all. A schedule belongs to a doctor at one clinic, so the clinic is a second question:
 * clinic staff are confined to their own clinic even for a professional they share with
 * another, and a professional to the clinics they are actually mapped to.
 */
export async function canUseClinic(
  scope: ProfessionalScope,
  actorRole: Actor['role'],
  professionalId: number,
  clinicId: number,
): Promise<boolean> {
  if (actorRole === 'SUPER_ADMIN') return true;
  if (actorRole === 'CLINIC_ADMIN' || actorRole === 'RECEPTIONIST') {
    return scope.kc.clinicId !== null && BigInt(clinicId) === scope.kc.clinicId;
  }
  const mapping = await prisma.kcDoctorClinicMapping.findFirst({
    where: { doctorId: BigInt(professionalId), clinicId: BigInt(clinicId) },
    select: { id: true },
  });
  return mapping !== null;
}

/**
 * Of `ids`, the ones a bulk action by this actor may NOT touch.
 *
 * SUPER_ADMIN touches anyone. A CLINIC_ADMIN only professionals mapped to their (active)
 * clinic — the same rule `canEdit` applies to a single id, so a bulk call cannot reach
 * what the single-id route refuses. An admin with no clinic may touch no one.
 */
export async function professionalIdsOutsideScope(actor: Actor, ids: number[]): Promise<number[]> {
  if (actor.role === 'SUPER_ADMIN') return [];
  const kc = await resolveKcActor(actor);
  if (actor.role !== 'CLINIC_ADMIN' || kc.clinicId === null) return ids;

  const rows = await prisma.kcDoctorClinicMapping.findMany({
    where: { doctorId: { in: ids.map((id) => BigInt(id)) }, clinicId: kc.clinicId },
    select: { doctorId: true },
  });
  const inClinic = new Set(rows.map((r) => Number(r.doctorId)));
  return ids.filter((id) => !inClinic.has(id));
}

/** The 403 a bulk route answers when `professionalIdsOutsideScope` found any. */
export function outsideScopeResponse(count: number): NextResponse {
  return NextResponse.json(
    {
      type: '/errors/forbidden',
      title: 'Forbidden',
      status: 403,
      detail: `${count} of the selected professionals are outside your clinic`,
    },
    { status: 403 },
  );
}

/**
 * Gate for the routes only a SUPER_ADMIN may use on a professional: parse the id, refuse
 * anyone else (before the lookup, since the answer does not depend on the target), then
 * 404 an id that is not a professional.
 *
 * Answers either the professional id or the response to return as is.
 */
export async function superAdminProfessional(
  actor: Actor,
  rawId: string,
): Promise<{ id: number } | { response: NextResponse }> {
  const id = parseProfessionalId(rawId);
  if (id === null) return { response: invalidIdResponse() };
  if (actor.role !== 'SUPER_ADMIN') {
    return {
      response: NextResponse.json(
        { type: '/errors/forbidden', title: 'Forbidden', status: 403, detail: 'Only a Super Admin can change which clinics a professional works at' },
        { status: 403 },
      ),
    };
  }
  if (!(await findDoctorById(BigInt(id)))) {
    return {
      response: NextResponse.json(
        { type: '/errors/not-found', title: 'Professional not found', status: 404, code: 'professional_not_found' },
        { status: 404 },
      ),
    };
  }
  return { id };
}
