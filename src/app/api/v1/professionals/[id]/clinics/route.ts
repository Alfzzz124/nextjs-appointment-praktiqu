/**
 * GET  /api/v1/professionals/[id]/clinics — the clinics this professional works at
 * POST /api/v1/professionals/[id]/clinics — connect them to one more clinic
 *
 * SUPER_ADMIN only. A clinic admin sees only their own clinic's professionals, so they
 * have nothing to choose from; and connecting a professional to a clinic is what puts
 * them on that clinic's roster.
 *
 * GET reports, per clinic, the upcoming appointments, schedule days and active services
 * there — removing a clinic leaves all three in place, and the UI warns with these.
 */

import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { withAuth, type Actor } from '@/lib/auth';
import { notFound, validationError } from '@/lib/problem-details';
import { superAdminProfessional } from '@/services/professional/route-scope';
import {
  addProfessionalClinic,
  isProfessionalClinicsError,
  listProfessionalClinics,
} from '@/services/professional/professional-clinics.service';

type RouteParams = { params: { id: string } };

const addSchema = z.object({ clinicId: z.number().int().positive() });

export const GET = withAuth(async (_req: NextRequest, ctx: RouteParams) => {
  const { actor } = ctx as { actor: Actor; params: RouteParams['params'] };
  const gate = await superAdminProfessional(actor, ctx.params.id);
  if ('response' in gate) return gate.response;

  return NextResponse.json({ data: await listProfessionalClinics(gate.id) });
});

export const POST = withAuth(async (req: NextRequest, ctx: RouteParams) => {
  const { actor } = ctx as { actor: Actor; params: RouteParams['params'] };
  const gate = await superAdminProfessional(actor, ctx.params.id);
  if ('response' in gate) return gate.response;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json(validationError('invalid_json', 'Request body must be valid JSON'), { status: 400 });
  }
  const parsed = addSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      validationError('validation_failed', 'clinicId must be a positive integer', undefined, {
        clinicId: ['clinicId must be a positive integer'],
      }),
      { status: 422 },
    );
  }

  try {
    const { added } = await addProfessionalClinic(gate.id, parsed.data.clinicId, actor.id);
    return NextResponse.json(
      { added, data: await listProfessionalClinics(gate.id) },
      { status: added ? 201 : 200 },
    );
  } catch (err) {
    if (isProfessionalClinicsError(err) && err._tag === 'clinic_not_found') {
      return NextResponse.json(notFound('clinic_not_found', 'Clinic not found'), { status: 404 });
    }
    throw err;
  }
});
