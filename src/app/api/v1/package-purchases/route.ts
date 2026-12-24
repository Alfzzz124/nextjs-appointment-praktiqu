/**
 * GET /api/v1/package-purchases — Paket Klien: pembelian paket dalam cakupan peran.
 * Spec: docs/superpowers/specs/2026-12-18-paket-sesi-fase-3-design.md §2
 */
import { NextRequest, NextResponse } from 'next/server';
import { withAuth } from '@/lib/auth';
import type { Actor } from '@/lib/auth';
import { validationError } from '@/lib/problem-details';
import { scopeForRequest } from '@/services/service-catalog/scope';
import { toFieldErrors } from '@/services/service-catalog/validation';
import { listStaffPurchases } from '@/services/packages/staff.service';
import { staffPurchaseListQuerySchema } from '@/services/packages/staff-validation';

export const dynamic = 'force-dynamic';

export const GET = withAuth(async (req: NextRequest, ctx) => {
  const { actor } = ctx as { actor: Actor };
  const parsed = staffPurchaseListQuerySchema.safeParse(Object.fromEntries(req.nextUrl.searchParams));
  if (!parsed.success) {
    return NextResponse.json(
      validationError('invalid_query', 'Parameter query tidak sah', undefined, toFieldErrors(parsed.error)),
      { status: 422 },
    );
  }
  const scoped = await scopeForRequest(actor);
  if ('response' in scoped) return scoped.response;
  return NextResponse.json(await listStaffPurchases(parsed.data, scoped.scope));
});
