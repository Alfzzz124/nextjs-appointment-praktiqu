/**
 * POST /api/v1/package-purchases/{id}/refund-done { note? } — admin klinik dan super admin saja
 * (spec 2026-12-18 keputusan 2). 409 refund_not_needed bila refundStatus bukan NEEDED.
 */
import { NextRequest, NextResponse } from 'next/server';
import { withAuth } from '@/lib/auth';
import type { Actor } from '@/lib/auth';
import { badRequest, forbidden, validationError } from '@/lib/problem-details';
import { canWrite, scopeForRequest } from '@/services/service-catalog/scope';
import { toFieldErrors } from '@/services/service-catalog/validation';
import { markPurchaseRefunded } from '@/services/packages/staff.service';
import { refundDoneBodySchema } from '@/services/packages/staff-validation';
import { packageIdSchema } from '@/services/packages/validation';
import { invalidPurchaseId, staffPurchaseErrorResponse } from '../../errors';

export const dynamic = 'force-dynamic';

type RouteParams = { params: { id: string } };

export const POST = withAuth(async (req: NextRequest, ctx) => {
  const { actor, params } = ctx as { actor: Actor } & RouteParams;
  if (!packageIdSchema.safeParse(params.id).success) return invalidPurchaseId();
  if (!canWrite(actor.role)) {
    return NextResponse.json(
      forbidden('forbidden', 'Hanya admin klinik dan super admin yang boleh menandai refund selesai'),
      { status: 403 },
    );
  }
  // Badan kosong boleh (tanpa catatan).
  let body: unknown = {};
  const raw = await req.text();
  if (raw.trim() !== '') {
    try {
      body = JSON.parse(raw);
    } catch {
      return NextResponse.json(badRequest('invalid_json', 'Badan permintaan harus JSON'), { status: 400 });
    }
  }
  const parsed = refundDoneBodySchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      validationError('validation_failed', 'Data tidak sah', undefined, toFieldErrors(parsed.error)),
      { status: 422 },
    );
  }
  const scoped = await scopeForRequest(actor);
  if ('response' in scoped) return scoped.response;
  try {
    return NextResponse.json({ data: await markPurchaseRefunded(params.id, scoped.scope, actor, parsed.data.note ?? null) });
  } catch (err) {
    return staffPurchaseErrorResponse(err);
  }
});
