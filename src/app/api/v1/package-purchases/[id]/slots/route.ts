/**
 * GET /api/v1/package-purchases/{id}/slots?purchaseItemId=&from=&to= — slot dalam jadwal untuk Janji
 * Manual dari kuota. Layanan khusus paket boleh tidak publik, jadi pemilih slot publik tidak cukup.
 */
import { NextRequest, NextResponse } from 'next/server';
import { withAuth } from '@/lib/auth';
import type { Actor } from '@/lib/auth';
import { badRequest } from '@/lib/problem-details';
import { scopeForRequest } from '@/services/service-catalog/scope';
import { PACKAGE_ID_RE, slotRangeSchema } from '@/services/packages/public-validation';
import { staffSlots } from '@/services/packages/staff-sessions.service';
import { packageIdSchema } from '@/services/packages/validation';
import { invalidPurchaseId, staffPurchaseErrorResponse } from '../../errors';

export const dynamic = 'force-dynamic';

type RouteParams = { params: { id: string } };

export const GET = withAuth(async (req: NextRequest, ctx) => {
  const { actor, params } = ctx as { actor: Actor } & RouteParams;
  if (!packageIdSchema.safeParse(params.id).success) return invalidPurchaseId();
  const q = req.nextUrl.searchParams;
  const purchaseItemId = q.get('purchaseItemId') ?? '';
  if (!PACKAGE_ID_RE.test(purchaseItemId)) {
    return NextResponse.json(badRequest('invalid_item', 'purchaseItemId tidak sah'), { status: 400 });
  }
  const range = slotRangeSchema.safeParse({ from: q.get('from'), to: q.get('to') });
  if (!range.success) {
    return NextResponse.json(badRequest('invalid_range', range.error.issues[0]?.message ?? 'Rentang tanggal tidak sah'), { status: 400 });
  }
  const scoped = await scopeForRequest(actor);
  if ('response' in scoped) return scoped.response;
  try {
    return NextResponse.json({ data: await staffSlots(params.id, scoped.scope, purchaseItemId, range.data.from, range.data.to) });
  } catch (err) {
    return staffPurchaseErrorResponse(err);
  }
});
