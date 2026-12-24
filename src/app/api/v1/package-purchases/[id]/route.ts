/**
 * GET /api/v1/package-purchases/{id} — rincian pembelian (sesi, refund, refundPreview). Di luar cakupan 404.
 */
import { NextRequest, NextResponse } from 'next/server';
import { withAuth } from '@/lib/auth';
import type { Actor } from '@/lib/auth';
import { scopeForRequest } from '@/services/service-catalog/scope';
import { getStaffPurchase } from '@/services/packages/staff.service';
import { packageIdSchema } from '@/services/packages/validation';
import { invalidPurchaseId, staffPurchaseErrorResponse } from '../errors';

export const dynamic = 'force-dynamic';

type RouteParams = { params: { id: string } };

export const GET = withAuth(async (_req: NextRequest, ctx) => {
  const { actor, params } = ctx as { actor: Actor } & RouteParams;
  if (!packageIdSchema.safeParse(params.id).success) return invalidPurchaseId();
  const scoped = await scopeForRequest(actor);
  if ('response' in scoped) return scoped.response;
  try {
    return NextResponse.json({ data: await getStaffPurchase(params.id, scoped.scope) });
  } catch (err) {
    return staffPurchaseErrorResponse(err);
  }
});
