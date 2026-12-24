/**
 * GET /api/v1/clients/{id}/package-quota — kuota paket klien untuk Janji Manual (spec 2026-12-18 §2).
 * Semua peran staf; hasil dibatasi cakupan (readScopeFor). Klien sendiri tidak melihat apa pun.
 */
import { NextRequest, NextResponse } from 'next/server';
import { withAuth } from '@/lib/auth';
import type { Actor } from '@/lib/auth';
import { badRequest } from '@/lib/problem-details';
import { scopeForRequest } from '@/services/service-catalog/scope';
import { packageQuotaForClient } from '@/services/packages/staff.service';

export const dynamic = 'force-dynamic';

type RouteParams = { params: { id: string } };

export const GET = withAuth(async (_req: NextRequest, ctx) => {
  const { actor, params } = ctx as { actor: Actor } & RouteParams;
  const id = Number(params.id);
  if (!/^\d+$/.test(params.id) || !Number.isSafeInteger(id) || id <= 0) {
    return NextResponse.json(badRequest('invalid_client_id', 'Id klien tidak sah'), { status: 400 });
  }
  const scoped = await scopeForRequest(actor);
  if ('response' in scoped) return scoped.response;
  return NextResponse.json({ data: await packageQuotaForClient(id, scoped.scope) });
});
