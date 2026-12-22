/**
 * Auth context helper for API routes.
 *
 * Reads the JWT session from the `Authorization: Bearer <token>` header
 * and resolves the PraktiQU User + actor context. Throws 401 if
 * unauthenticated or 403 if the role is not permitted.
 *
 * In production this would delegate to NextAuth v5's `auth()` function.
 * Here we decode the JWT directly (no DB round-trip on every request).
 *
 * The JWT payload shape:
 *   { sub: userId, role: UserRole, practiceId: string | null, iat, exp }
 */

import { NextRequest, NextResponse } from 'next/server';
import { clientIpOrNull } from '@/lib/client-ip';
import { jwtVerify, createRemoteJWKSet } from 'jose';
import { ACTIVE_CLINIC_HEADER, resolveActiveClinic } from '@/lib/auth/active-clinic';
import { asClinicManager, isOwnerRoute } from '@/lib/auth/owner-routes';
import { isTransientBackendFailure, TRANSIENT_RETRY_AFTER_SECONDS } from '@/lib/transient-failure';
import { serviceUnavailable } from '@/lib/problem-details';

const JWT_SECRET = new TextEncoder().encode(
  process.env.AUTH_SECRET ?? 'dev-secret-change-me',
);

export interface Actor {
  id: string;
  role: 'SUPER_ADMIN' | 'CLINIC_ADMIN' | 'PROFESSIONAL' | 'RECEPTIONIST' | 'CLIENT';
  practiceId: string | null;
  /**
   * The clinic a CLINIC_ADMIN picked for this request with X-Praktiqu-Clinic-Id, already
   * checked to be one of their own. Set ONLY by getActor(); resolveKcActor() trusts it
   * without checking again. Undefined means "use the default clinic".
   */
  activeClinicId?: bigint;
  /**
   * The clinic a PROFESSIONAL owns and picked with X-Praktiqu-Clinic-Id (owner mode),
   * already checked by getActor(). On an allowlisted route (owner-routes.ts) getActor()
   * also turns the actor into that clinic's CLINIC_ADMIN; elsewhere it stays a
   * PROFESSIONAL and this field is informational only.
   */
  ownerClinicId?: bigint;
}

export interface AuthContext {
  actor: Actor;
  ip: string | null;
  userAgent: string | null;
}

export async function getActor(req: NextRequest): Promise<Actor> {
  const header = req.headers.get('authorization');
  if (!header?.startsWith('Bearer ')) {
    throw new AuthError('Missing or invalid Authorization header', 401);
  }
  const token = header.slice('Bearer '.length);
  let actor: Actor;
  try {
    const { payload } = await jwtVerify(token, JWT_SECRET);
    if (!payload.sub) throw new AuthError('Invalid token: missing sub', 401);
    actor = {
      id: payload.sub as string,
      role: (payload.role as Actor['role']) ?? 'CLIENT',
      practiceId: (payload.practiceId as string | null) ?? null,
    };
  } catch (err) {
    if (err instanceof AuthError) throw err;
    throw new AuthError('Invalid or expired token', 401);
  }

  // Outside the try above on purpose: a database error here must surface as a 500, not be
  // reported as a bad token. The AuthError message IS the code (clinic_not_in_scope /
  // invalid_clinic_header), so it reaches the client whatever wrapper renders it.
  const active = await resolveActiveClinic(actor.id, actor.role, req.headers.get(ACTIVE_CLINIC_HEADER));
  if ('code' in active) throw new AuthError(active.code, active.status); // 'in' narrows even with strictNullChecks off, unlike `!active.ok`
  if (active.clinicId !== undefined) actor.activeClinicId = active.clinicId;
  if (active.ownerClinicId !== undefined) {
    actor.ownerClinicId = active.ownerClinicId;
    if (isOwnerRoute(req.method, req.nextUrl.pathname)) actor = asClinicManager(actor, active.ownerClinicId);
  }
  return actor;
}

/**
 * The actor behind a request on a route that does NOT require one, or null.
 *
 * For public routes that treat a signed-in caller differently without turning a guest
 * away. It never throws: a missing, malformed or forged bearer is simply "nobody",
 * which is how the route already treats every guest.
 *
 * `expiredGraceSeconds` accepts a token whose `exp` passed up to that long ago. The
 * signature is still verified in full, so the identity is one we issued; only its
 * freshness is relaxed. Use it only where the answer grants nothing (deciding what NOT
 * to do to a booking, say) and never to authorise anything.
 */
export async function optionalActor(
  req: NextRequest,
  opts: { expiredGraceSeconds?: number } = {},
): Promise<Actor | null> {
  const header = req.headers.get('authorization');
  if (!header?.startsWith('Bearer ')) return null;
  try {
    const { payload } = await jwtVerify(header.slice('Bearer '.length), JWT_SECRET, {
      clockTolerance: opts.expiredGraceSeconds ?? 0,
    });
    if (!payload.sub) return null;
    return {
      id: payload.sub as string,
      role: (payload.role as Actor['role']) ?? 'CLIENT',
      practiceId: (payload.practiceId as string | null) ?? null,
    };
  } catch {
    return null;
  }
}

/** Convenience wrapper for Next.js route handlers. */
export function withAuth<T>(
  handler: (req: NextRequest, ctx: AuthContext & { params: T }) => Promise<NextResponse>,
) {
  // Next.js invokes route handlers as `handler(req, { params })`, so the second
  // argument here is `{ params: T }`, not `T` itself — and it is omitted entirely
  // for non-dynamic routes. Unwrap `.params` (falling back to `{}` when ctx is
  // absent) so handlers read `ctx.params.id` directly instead of the doubly-nested
  // `ctx.params.params.id`. Do not assign `ctx` straight to `params` again.
  return async (req: NextRequest, ctx?: { params: T }): Promise<NextResponse> => {
    try {
      const actor = await getActor(req);
      return await handler(req, {
        actor,
        ip: clientIpOrNull(req.headers),
        userAgent: req.headers.get('user-agent') ?? null,
        params: (((ctx as any)?.params) ?? {}) as T,
      });
    } catch (err) {
      if (err instanceof AuthError) {
        return NextResponse.json({ error: err.message }, { status: err.status });
      }
      // Busy, not broken: the database or WordPress refused a connection even after the
      // replays in db-retry / wpRequestJson. Tell the client to come back shortly.
      if (isTransientBackendFailure(err)) {
        console.error('[withAuth] transient backend failure — 503:', err);
        const p = serviceUnavailable('service_unavailable', 'The service is busy — please try again in a moment');
        return NextResponse.json(p, {
          status: p.status,
          headers: { 'Retry-After': String(TRANSIENT_RETRY_AFTER_SECONDS) },
        });
      }
      return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
    }
  };
}

export class AuthError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = 'AuthError';
    this.status = status;
  }
}
