/**
 * GET  /api/v1/professionals/specialties — the active specialization list (KiviCare's
 *      wp_kc_static_data), for the profile form. A static segment, so it wins over [id].
 * POST /api/v1/professionals/specialties — `{ label }`: SUPER_ADMIN adds one, or gets
 *      the existing active one with that label back (spec 2026-12-16 section 4).
 */
import { NextRequest, NextResponse } from 'next/server';
import { withAuth, type Actor } from '@/lib/auth';
import { forbidden, validationError } from '@/lib/problem-details';
import { listSpecializations } from '@/repositories/wp/static-data.repo';
import { createSpecialty, type SpecialtyError } from '@/services/professional/specialty.service';

export const GET = withAuth(async (_req: NextRequest, ctx) => {
  const { actor } = ctx as { actor: Actor };
  if (actor.role !== 'SUPER_ADMIN' && actor.role !== 'PROFESSIONAL') {
    return NextResponse.json(forbidden('forbidden', 'Not available for this role'), { status: 403 });
  }
  const rows = await listSpecializations();
  return NextResponse.json({
    data: rows
      .filter((r) => (r.label ?? '').trim() !== '')
      .map((r) => ({ id: Number(r.id), label: (r.label as string).trim() })),
  });
});

export const POST = withAuth(async (req: NextRequest, ctx) => {
  const { actor } = ctx as { actor: Actor };
  if (actor.role !== 'SUPER_ADMIN') {
    return NextResponse.json(forbidden('forbidden', 'Only a Super Admin can add a specialization'), { status: 403 });
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json(validationError('invalid_json', 'Request body must be valid JSON'), { status: 400 });
  }

  try {
    const label = body !== null && typeof body === 'object' ? (body as { label?: unknown }).label : undefined;
    const { created, specialty } = await createSpecialty(label, actor.id);
    return NextResponse.json(specialty, { status: created ? 201 : 200 });
  } catch (err) {
    if (typeof err === 'object' && err !== null && (err as SpecialtyError)._tag === 'validation') {
      return NextResponse.json(
        validationError('validation_failed', 'Specialization label is invalid', undefined, (err as SpecialtyError).errors),
        { status: 422 },
      );
    }
    throw err;
  }
});
