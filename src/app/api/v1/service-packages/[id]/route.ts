/**
 * GET    /api/v1/service-packages/{id}
 * PUT    /api/v1/service-packages/{id} — psikolog dan klinik tidak bisa diubah
 * DELETE /api/v1/service-packages/{id} — 409 package_has_purchases kalau sudah pernah dibeli
 *
 * Paket di luar cakupan peran dijawab 404, bukan 403.
 */
import { NextRequest, NextResponse } from 'next/server';
import { withAuth } from '@/lib/auth';
import type { Actor } from '@/lib/auth';
import { badRequest, forbidden, notFound, validationError } from '@/lib/problem-details';
import { canEdit, scopeForRequest } from '@/services/service-catalog/scope';
import { toFieldErrors } from '@/services/service-catalog/validation';
import { deletePackage, getPackage, updatePackage } from '@/services/packages/service';
import { packageIdSchema, updatePackageSchema } from '@/services/packages/validation';
import { packageErrorResponse } from '../errors';

type RouteParams = { params: { id: string } };

function invalidId(): NextResponse {
  return NextResponse.json(badRequest('invalid_package_id', 'Id paket tidak sah'), { status: 400 });
}

export const GET = withAuth(async (_req: NextRequest, ctx) => {
  const { actor, params } = ctx as { actor: Actor } & RouteParams;
  if (!packageIdSchema.safeParse(params.id).success) return invalidId();
  const scoped = await scopeForRequest(actor);
  if ('response' in scoped) return scoped.response;
  const view = await getPackage(params.id, scoped.scope);
  if (!view) return NextResponse.json(notFound('package_not_found', 'Paket tidak ditemukan'), { status: 404 });
  return NextResponse.json(view);
});

export const PUT = withAuth(async (req: NextRequest, ctx) => {
  const { actor, params } = ctx as { actor: Actor } & RouteParams;
  if (!packageIdSchema.safeParse(params.id).success) return invalidId();
  if (!canEdit(actor.role)) {
    return NextResponse.json(forbidden('forbidden', 'Peran Anda tidak boleh mengubah paket'), { status: 403 });
  }
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json(validationError('invalid_json', 'Request body must be valid JSON'), { status: 400 });
  }
  const parsed = updatePackageSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      validationError('validation_failed', 'Data paket tidak sah', undefined, toFieldErrors(parsed.error)),
      { status: 422 },
    );
  }
  const scoped = await scopeForRequest(actor);
  if ('response' in scoped) return scoped.response;
  try {
    return NextResponse.json(await updatePackage(params.id, parsed.data, scoped.scope, actor.id));
  } catch (err) {
    return packageErrorResponse(err);
  }
});

export const DELETE = withAuth(async (_req: NextRequest, ctx) => {
  const { actor, params } = ctx as { actor: Actor } & RouteParams;
  if (!packageIdSchema.safeParse(params.id).success) return invalidId();
  if (!canEdit(actor.role)) {
    return NextResponse.json(forbidden('forbidden', 'Peran Anda tidak boleh menghapus paket'), { status: 403 });
  }
  const scoped = await scopeForRequest(actor);
  if ('response' in scoped) return scoped.response;
  try {
    await deletePackage(params.id, scoped.scope, actor.id);
    return NextResponse.json({ ok: true });
  } catch (err) {
    return packageErrorResponse(err);
  }
});
