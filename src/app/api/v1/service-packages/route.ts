/**
 * GET  /api/v1/service-packages — paket sesi dalam cakupan peran
 * POST /api/v1/service-packages — buat paket (psikolog untuk dirinya, admin untuk kliniknya,
 *                                 super admin untuk klinik mana pun)
 *
 * Spec: docs/superpowers/specs/2026-12-08-paket-sesi-design.md §2
 */
import { NextRequest, NextResponse } from 'next/server';
import { withAuth } from '@/lib/auth';
import type { Actor } from '@/lib/auth';
import { validationError } from '@/lib/problem-details';
import { scopeForRequest } from '@/services/service-catalog/scope';
import { toFieldErrors } from '@/services/service-catalog/validation';
import { createPackage, listPackages, resolveCreateTarget } from '@/services/packages/service';
import { createPackageSchema, listPackagesQuerySchema } from '@/services/packages/validation';
import { packageErrorResponse } from './errors';

export const GET = withAuth(async (req: NextRequest, ctx) => {
  const { actor } = ctx as { actor: Actor };
  const parsed = listPackagesQuerySchema.safeParse(Object.fromEntries(req.nextUrl.searchParams));
  if (!parsed.success) {
    return NextResponse.json(
      validationError('invalid_query', 'Invalid query parameters', undefined, toFieldErrors(parsed.error)),
      { status: 422 },
    );
  }
  const scoped = await scopeForRequest(actor);
  if ('response' in scoped) return scoped.response;
  return NextResponse.json(await listPackages(parsed.data, scoped.scope));
});

export const POST = withAuth(async (req: NextRequest, ctx) => {
  const { actor } = ctx as { actor: Actor };
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json(validationError('invalid_json', 'Request body must be valid JSON'), { status: 400 });
  }
  const parsed = createPackageSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      validationError('validation_failed', 'Data paket tidak sah', undefined, toFieldErrors(parsed.error)),
      { status: 422 },
    );
  }

  const scoped = await scopeForRequest(actor);
  if ('response' in scoped) return scoped.response;

  const resolved = await resolveCreateTarget(actor.role, scoped.scope, parsed.data);
  if ('error' in resolved) return packageErrorResponse(resolved.error);

  try {
    return NextResponse.json(await createPackage(parsed.data, resolved.target, actor.id), { status: 201 });
  } catch (err) {
    return packageErrorResponse(err);
  }
});
