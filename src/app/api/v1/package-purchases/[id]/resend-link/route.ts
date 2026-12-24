/**
 * POST /api/v1/package-purchases/{id}/resend-link — kirim ulang email konfirmasi paket dengan tautan
 * yang sama. Hanya pembelian active; 3 kali per pembelian per jam. Spec 2026-12-18 §2.
 */
import { NextRequest, NextResponse } from 'next/server';
import { withAuth } from '@/lib/auth';
import type { Actor } from '@/lib/auth';
import { scopeForRequest } from '@/services/service-catalog/scope';
import { resendPurchaseLink } from '@/services/packages/staff.service';
import { packageIdSchema } from '@/services/packages/validation';
import { invalidPurchaseId, staffPurchaseErrorResponse } from '../../errors';

export const dynamic = 'force-dynamic';

type RouteParams = { params: { id: string } };

export const POST = withAuth(async (_req: NextRequest, ctx) => {
  const { actor, params } = ctx as { actor: Actor } & RouteParams;
  if (!packageIdSchema.safeParse(params.id).success) return invalidPurchaseId();
  const scoped = await scopeForRequest(actor);
  if ('response' in scoped) return scoped.response;
  try {
    return NextResponse.json({ data: await resendPurchaseLink(params.id, scoped.scope, actor) });
  } catch (err) {
    return staffPurchaseErrorResponse(err);
  }
});
