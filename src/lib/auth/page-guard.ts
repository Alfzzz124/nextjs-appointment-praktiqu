/**
 * Session + role check for Server Component pages that read the database.
 *
 * `src/middleware.ts` already asks for a session on these URLs, but it must not be the
 * only lock: CVE-2025-29927 skipped it with one request header. Call this first in the
 * page, before any query and outside any try/catch — `redirect()` and `notFound()` work
 * by throwing, and a catch would swallow them.
 *
 * It belongs in each page, not in `(dashboard)/layout.tsx`: a layout does not re-run on
 * client navigation and does not stop its page from rendering.
 */
import { cookies, headers } from 'next/headers';
import { notFound, redirect } from 'next/navigation';
import { JwtError, verifyAccessToken, type AccessTokenClaims } from '@/lib/auth/jwt';

/** Same token sources, in the same order, as the middleware: bearer header, then cookie. */
function readToken(): string | null {
  const auth = headers().get('authorization') ?? '';
  if (auth.toLowerCase().startsWith('bearer ')) return auth.slice(7);
  return cookies().get('access_token')?.value ?? null;
}

/**
 * Returns the caller's claims, or ends the render: no valid session goes to login, a role
 * outside `roles` gets a 404. `path` is where login sends the visitor back to.
 */
export async function requirePageRole(
  roles: readonly AccessTokenClaims['role'][],
  path: string,
): Promise<AccessTokenClaims> {
  const token = readToken();
  let claims: AccessTokenClaims | null = null;
  if (token) {
    try {
      claims = await verifyAccessToken(token);
    } catch (err) {
      if (!(err instanceof JwtError)) throw err;
    }
  }
  if (!claims) redirect(`/login?returnTo=${encodeURIComponent(path)}`);
  if (!roles.includes(claims.role)) notFound();
  return claims;
}
