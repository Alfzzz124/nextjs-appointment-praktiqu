/**
 * POST /api/v1/package-purchases/{id}/cancel { reason } — admin klinik dan super admin saja
 * (spec 2026-12-18 keputusan 2). Peran lain 403; di luar cakupan 404.
 */
import { NextRequest, NextResponse } from 'next/server';
import { withAuth } from '@/lib/auth';
import type { Actor } from '@/lib/auth';
import { badRequest, forbidden, validationError } from '@/lib/problem-details';
import { canWrite, scopeForRequest } from '@/services/service-catalog/scope';
import { toFieldErrors } from '@/services/service-catalog/validation';
import { cancelPurchaseByStaff } from '@/services/packages/staff-cancel.service';
import { cancelPurchaseBodySchema } from '@/services/packages/staff-validation';
import { packageIdSchema } from '@/services/packages/validation';
import { invalidPurchaseId, staffPurchaseErrorResponse } from '../../errors';

export const dynamic = 'force-dynamic';

type RouteParams = { params: { id: string } };

export const POST = withAuth(async (req: NextRequest, ctx) => {
  const { actor, params } = ctx as { actor: Actor } & RouteParams;
  if (!packageIdSchema.safeParse(params.id).success) return invalidPurchaseId();
  if (!canWrite(actor.role)) {
    return NextResponse.json(
      forbidden('forbidden', 'Hanya admin klinik dan super admin yang boleh membatalkan pembelian paket'),
      { status: 403 },
    );
  }
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json(badRequest('invalid_json', 'Badan permintaan harus JSON'), { status: 400 });
  }
  const parsed = cancelPurchaseBodySchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      validationError('validation_failed', 'Data tidak sah', undefined, toFieldErrors(parsed.error)),
      { status: 422 },
    );
  }
  const scoped = await scopeForRequest(actor);
  if ('response' in scoped) return scoped.response;
  try {
    const out = await cancelPurchaseByStaff(params.id, scoped.scope, actor, parsed.data.reason);
    return NextResponse.json({ data: out.purchase, meta: { failedAppointmentIds: out.failedAppointmentIds } });
  } catch (err) {
    return staffPurchaseErrorResponse(err);
  }
});
