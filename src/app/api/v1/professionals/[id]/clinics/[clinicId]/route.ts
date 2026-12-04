/**
 * DELETE /api/v1/professionals/[id]/clinics/[clinicId] — stop working at that clinic
 *
 * SUPER_ADMIN only. Removes the mapping (every twin row) and a manual owner mark there;
 * the professional's schedule, services and appointments at the clinic stay. Removing
 * the last clinic is allowed — the UI warns first.
 */

import { NextRequest, NextResponse } from 'next/server';
import { withAuth, type Actor } from '@/lib/auth';
import { notFound } from '@/lib/problem-details';
import { superAdminProfessional } from '@/services/professional/route-scope';
import {
  isProfessionalClinicsError,
  listProfessionalClinics,
  removeProfessionalClinic,
} from '@/services/professional/professional-clinics.service';

type RouteParams = { params: { id: string; clinicId: string } };

export const DELETE = withAuth(async (_req: NextRequest, ctx: RouteParams) => {
  const { actor } = ctx as { actor: Actor; params: RouteParams['params'] };
  const gate = await superAdminProfessional(actor, ctx.params.id);
  if ('response' in gate) return gate.response;

  // Same rule as the professional id: NaN must never reach a SQL parameter.
  const clinicId = Number(ctx.params.clinicId);
  if (!Number.isInteger(clinicId) || clinicId <= 0) {
    return NextResponse.json(
      { type: '/errors/validation-error', title: 'Invalid clinic id', status: 400 },
      { status: 400 },
    );
  }

  try {
    await removeProfessionalClinic(gate.id, clinicId, actor.id);
  } catch (err) {
    if (isProfessionalClinicsError(err) && err._tag === 'clinic_not_mapped') {
      return NextResponse.json(
        notFound('clinic_not_mapped', 'This professional is not connected to that clinic'),
        { status: 404 },
      );
    }
    throw err;
  }
  return NextResponse.json({ data: await listProfessionalClinics(gate.id) });
});
