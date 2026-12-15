/**
 * POST   /api/v1/professionals/[id]/photo — upload a profile photo (multipart `file`)
 * DELETE /api/v1/professionals/[id]/photo — remove it
 *
 * SUPER_ADMIN for anyone, a professional for themselves (canEditOwnProfile).
 */
import { NextRequest, NextResponse } from 'next/server';
import { withAuth, type Actor } from '@/lib/auth';
import { badGateway, forbidden, notFound, validationError } from '@/lib/problem-details';
import { WpEndpointError } from '@/lib/wp-endpoint';
import {
  canEditOwnProfile,
  invalidIdResponse,
  parseProfessionalId,
  scopeFor,
} from '@/services/professional/route-scope';
import {
  PHOTO_MAX_BYTES,
  removeProfessionalPhoto,
  setProfessionalPhoto,
} from '@/services/professional/photo.service';

type RouteParams = { params: { id: string } };

async function authorise(actor: Actor, rawId: string): Promise<number | NextResponse> {
  const id = parseProfessionalId(rawId);
  if (id === null) return invalidIdResponse();
  const scope = await scopeFor(actor, id);
  if (!scope) return NextResponse.json(notFound('professional_not_found', 'Professional not found'), { status: 404 });
  if (!canEditOwnProfile(scope, actor.role)) {
    return NextResponse.json(forbidden('forbidden', 'Cannot change this professional\'s photo'), { status: 403 });
  }
  return id;
}

function fileError(message: string): NextResponse {
  return NextResponse.json(validationError('validation_failed', message, undefined, { file: [message] }), { status: 422 });
}

function failure(err: unknown): NextResponse {
  if (typeof err === 'object' && err !== null && (err as { _tag?: string })._tag === 'validation') {
    const msg = (err as { errors: { file: string[] } }).errors.file[0] ?? 'Foto tidak valid.';
    return fileError(msg);
  }
  if (err instanceof WpEndpointError) {
    if (err.status === 400) return fileError('Foto ditolak server. Pakai JPG, PNG, atau WebP.');
    return NextResponse.json(badGateway('wordpress_unavailable', 'Foto belum bisa disimpan. Coba lagi.'), { status: 502 });
  }
  throw err;
}

export const POST = withAuth(async (req: NextRequest, ctx: RouteParams) => {
  const { actor } = ctx as { actor: Actor; params: RouteParams['params'] };
  const id = await authorise(actor, ctx.params.id);
  if (id instanceof NextResponse) return id;

  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    return fileError('Pilih foto.');
  }
  const file = form.get('file');
  if (!(file instanceof File) || file.size === 0) return fileError('Pilih foto.');
  if (file.size > PHOTO_MAX_BYTES) return fileError('Ukuran foto maksimal 2 MB.');

  try {
    const result = await setProfessionalPhoto(id, { name: file.name, bytes: new Uint8Array(await file.arrayBuffer()) }, actor.id);
    return NextResponse.json(result);
  } catch (err) {
    return failure(err);
  }
});

export const DELETE = withAuth(async (_req: NextRequest, ctx: RouteParams) => {
  const { actor } = ctx as { actor: Actor; params: RouteParams['params'] };
  const id = await authorise(actor, ctx.params.id);
  if (id instanceof NextResponse) return id;

  try {
    await removeProfessionalPhoto(id, actor.id);
    return new NextResponse(null, { status: 204 });
  } catch (err) {
    return failure(err);
  }
});
