/**
 * GET /api/v1/service-categories — the `service_type` vocabulary.
 *
 * `categoryId` on POST/PUT /api/v1/services points at one of these rows. Every logged-in
 * role may read it.
 *
 * Built-in types (`clinicId: null`) are shown to everyone. A type a clinic typed itself
 * (`clinicId: N`, see prisma/manual/2026-11-30-service-type-clinics.sql) is shown only to
 * people who work at that clinic:
 *   - SUPER_ADMIN: every type, or one clinic's with `?clinicId=`;
 *   - CLINIC_ADMIN / RECEPTIONIST: their own clinic's;
 *   - PROFESSIONAL: those of every active clinic they practise at (`?clinicId=` narrows to
 *     one of them). The dashboard filters per form by each row's `clinicId`;
 *   - anyone else: built-in only.
 */
import { NextRequest, NextResponse } from 'next/server';
import { withAuth } from '@/lib/auth';
import type { Actor } from '@/lib/auth';
import { KcError } from '@/lib/kc-response';
import { validationError } from '@/lib/problem-details';
import { listServiceTypesForClinics } from '@/repositories/wp/static-data.repo';
import { listPracticeClinics, resolveKcActor } from '@/services/billing/kc-actor';

function parseClinicQuery(raw: string | null): number | null | 'invalid' {
  if (raw === null || raw === '') return null;
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 ? n : 'invalid';
}

async function visibleClinics(actor: Actor, asked: number | null): Promise<bigint[] | 'all'> {
  if (actor.role === 'SUPER_ADMIN') return asked === null ? 'all' : [BigInt(asked)];
  if (actor.role !== 'CLINIC_ADMIN' && actor.role !== 'RECEPTIONIST' && actor.role !== 'PROFESSIONAL') {
    return [];
  }

  let kc;
  try {
    kc = await resolveKcActor(actor);
  } catch (err) {
    // No wp_users link: they cannot create services anywhere, but the built-in list was
    // readable before this filter existed and stays so.
    if (err instanceof KcError) return [];
    throw err;
  }

  if (actor.role === 'PROFESSIONAL') {
    const mine = (await listPracticeClinics(kc.wpUserId)).map((c) => c.id);
    const picked = asked === null ? mine : mine.filter((id) => id === asked);
    return picked.map((id) => BigInt(id));
  }
  // A clinic admin is pinned to their clinic whatever `?clinicId=` says.
  return kc.clinicId === null ? [] : [kc.clinicId];
}

export const GET = withAuth(async (req: NextRequest, ctx) => {
  const { actor } = ctx as { actor: Actor };

  const asked = parseClinicQuery(req.nextUrl.searchParams.get('clinicId'));
  if (asked === 'invalid') {
    return NextResponse.json(
      validationError('invalid_query', 'Invalid query parameters', undefined, {
        clinicId: ['Must be a positive integer'],
      }),
      { status: 422 },
    );
  }

  const rows = await listServiceTypesForClinics(await visibleClinics(actor, asked));

  return NextResponse.json({
    categories: rows.map((r) => ({
      id: Number(r.id),
      label: r.label,
      value: r.value,
      clinicId: r.clinicId === null ? null : Number(r.clinicId),
    })),
  });
});
