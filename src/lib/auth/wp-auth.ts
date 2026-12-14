/**
 * WordPress authentication service.
 *
 * Wraps the `praktiqu-endpoint` WordPress plugin REST contract. WP is the
 * SOLE source of truth for credentials (FR-027). We never hold a password
 * column on the PraktiQU User.
 *
 * Endpoints (per spec):
 *   POST /wp-json/praktiqu/v1/authenticate           — login
 *   GET  /wp-json/praktiqu/v1/users/{id}             — fetch by WP user ID
 *   POST /wp-json/praktiqu/v1/users/lookup           — fetch by email
 *   POST /wp-json/praktiqu/v1/users/{id}/change-password
 *   GET  /wp-json/praktiqu/v1/health
 *
 * Self-registration is NOT here: it creates a KiviCare patient, so it goes through
 * `POST /praktiqu/v1/patients` in `repositories/wp/patients.write.ts`. The `/users`
 * route this module once posted to was only ever planned, never built.
 *
 * All requests carry the `X-PraktiQU-Service-Token` header.
 * Network errors and deadlines map to a 503 result so callers can surface
 * "service unavailable" cleanly; a deadline is reported as `timeout`, apart from
 * `network_error`, so the audit log can tell a slow host from an unreachable one. Auth failures are reported with explicit `invalid_credentials` /
 * `inactive` / `blocked` codes.
 */

import { z } from 'zod';
import { highestPraktiQURole, type WpRoleSlug } from './role-mapping';
import { UserRole } from '@prisma/client';

const WP_URL = process.env.WORDPRESS_URL ?? 'http://localhost:9001';
const WP_TOKEN = process.env.WORDPRESS_SERVICE_TOKEN ?? '';

// ─── Schemas ─────────────────────────────────────────────────────────────

export const WpAuthSuccessSchema = z.object({
  wpUserId: z.union([z.number(), z.string()]).transform((v) => BigInt(v)),
  email: z.string().email(),
  username: z.string(),
  displayName: z.string(),
  firstName: z.string().optional().default(''),
  lastName: z.string().optional().default(''),
  roles: z.array(z.string()).default([]),
  status: z.union([z.literal('active'), z.literal('inactive'), z.literal('blocked')]).default('active'),
  passwordChangedAt: z.string().optional(),
  registeredAt: z.string().optional(),
});

export type WpAuthSuccess = z.infer<typeof WpAuthSuccessSchema>;

export type WpAuthError =
  | { code: 'invalid_credentials' }
  | { code: 'inactive' }
  | { code: 'blocked' }
  /** The connection failed (refused, reset, DNS) — even after one retry. */
  | { code: 'network_error' }
  /** WordPress did not answer within {@link WP_LOGIN_DEADLINE_MS}. */
  | { code: 'timeout' }
  | { code: 'service_unavailable' };

export type WpAuthResult =
  | { ok: true; user: WpAuthSuccess }
  | { ok: false; error: WpAuthError };

// ─── Helpers ─────────────────────────────────────────────────────────────

function buildHeaders(): HeadersInit {
  return {
    'Content-Type': 'application/json',
    'X-PraktiQU-Service-Token': WP_TOKEN,
  };
}

function normaliseUrl(path: string): string {
  const base = WP_URL.replace(/\/$/, '');
  return `${base}/wp-json/praktiqu/v1${path}`;
}

/**
 * How long the account calls (login, lookup, password change) wait for WordPress.
 *
 * WordPress shares a Hostinger box with everything else. On 2026-12-14, at load
 * average ~52, `/authenticate` took longer than the old 5 s and every staff login
 * in that window failed with "Server sedang bermasalah"; it had also happened on
 * 2026-12-04 and 2026-12-07. A slow login is far better than a failed one.
 */
export const WP_LOGIN_DEADLINE_MS = 15_000;

/** The liveness probe stays short: a health check that waits 15 s is not one. */
const WP_HEALTH_DEADLINE_MS = 3_000;

/** Pause before the one retry after a connection-level failure. */
const RETRY_PAUSE_MS = 300;

/** Thrown when a request ran past its deadline. */
class WpTimeoutError extends Error {
  constructor() {
    super('WordPress did not answer in time');
    this.name = 'WpTimeoutError';
  }
}

/**
 * Run `request` under a deadline.
 *
 * Takes a factory rather than a promise: the signal has to reach `fetch`, and a
 * promise handed in from the caller has already been started without one. An
 * earlier version aborted a controller it never passed on, so every deadline in
 * this module was inert and a hung WordPress held the request open indefinitely.
 *
 * The factory should read the body too, so a response that stalls after its
 * headers is still cut off. The race below enforces the deadline even if
 * something inside ignores the signal; when it fires the call rejects with
 * {@link WpTimeoutError}, whatever error the aborted fetch itself raised.
 */
async function withTimeout<T>(
  request: (signal: AbortSignal) => Promise<T>,
  ms: number,
): Promise<T> {
  const ctrl = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(new WpTimeoutError());
      ctrl.abort();
    }, ms);
  });
  const work = request(ctrl.signal);
  // If the deadline wins, the aborted request still rejects later: swallow that.
  work.catch(() => {});
  try {
    return await Promise.race([work, deadline]);
  } catch (err) {
    if (ctrl.signal.aborted) throw new WpTimeoutError();
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

const sleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    const t = setTimeout(resolve, ms);
    signal.addEventListener('abort', () => {
      clearTimeout(t);
      resolve();
    });
  });

/**
 * One request that is retried once if the connection itself failed.
 *
 * Only a rejected `fetch` (refused, reset, DNS) is retried: then WordPress never
 * answered, and asking again is safe. Once it has answered — any status — the
 * answer stands. A deadline is not retried either: WordPress may still be working
 * on the first request, and a second one only loads a box that is already slow.
 * Both attempts share one deadline, so the total stays bounded by `ms`.
 */
async function requestWithRetry<T>(
  request: (signal: AbortSignal) => Promise<T>,
  ms: number,
): Promise<T> {
  return withTimeout(async (signal) => {
    try {
      return await request(signal);
    } catch (err) {
      if (signal.aborted) throw err;
      await sleep(RETRY_PAUSE_MS, signal);
      if (signal.aborted) throw err;
      return request(signal);
    }
  }, ms);
}

/** Status plus parsed JSON body (`null` when the body is not JSON). */
interface WpReply {
  status: number;
  ok: boolean;
  json: unknown;
}

function wpFetch(path: string, init: RequestInit, ms = WP_LOGIN_DEADLINE_MS): Promise<WpReply> {
  return requestWithRetry(async (signal) => {
    const res = await fetch(normaliseUrl(path), {
      ...init,
      headers: buildHeaders(),
      cache: 'no-store',
      signal,
    });
    const text = await res.text();
    let json: unknown = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = null;
    }
    return { status: res.status, ok: res.ok, json };
  }, ms);
}

// ─── Public API ──────────────────────────────────────────────────────────

/** Authenticate a user against WordPress. */
export async function wpAuthenticate(email: string, password: string): Promise<WpAuthResult> {
  if (!WP_TOKEN) {
    return { ok: false, error: { code: 'service_unavailable' } };
  }
  let res: WpReply;
  try {
    res = await wpFetch('/authenticate', {
      method: 'POST',
      body: JSON.stringify({ email, password }),
    });
  } catch (err) {
    if (err instanceof WpTimeoutError) return { ok: false, error: { code: 'timeout' } };
    return { ok: false, error: { code: 'network_error' } };
  }

  if (res.status === 200) {
    const parsed = WpAuthSuccessSchema.safeParse(res.json);
    if (!parsed.success) {
      return { ok: false, error: { code: 'service_unavailable' } };
    }
    return { ok: true, user: parsed.data };
  }

  if (res.status === 401) return { ok: false, error: { code: 'invalid_credentials' } };
  if (res.status === 403) {
    const body = (res.json ?? {}) as { code?: string };
    if (body.code === 'blocked') return { ok: false, error: { code: 'blocked' } };
    return { ok: false, error: { code: 'inactive' } };
  }
  // 404 means the `praktiqu-endpoint` plugin route is not present (plugin not
  // installed/activated, or WORDPRESS_URL misconfigured) — a service problem,
  // NOT a bad password. Surfacing it as `invalid_credentials` masks a broken
  // deployment as "wrong credentials", so map it to service_unavailable.
  if (res.status === 404) return { ok: false, error: { code: 'service_unavailable' } };
  if (res.status >= 500) return { ok: false, error: { code: 'service_unavailable' } };
  return { ok: false, error: { code: 'invalid_credentials' } };
}

/** Look up a WP user by ID. */
export async function wpGetUser(wpUserId: number | bigint): Promise<WpAuthSuccess | null> {
  if (!WP_TOKEN) return null;
  try {
    const res = await wpFetch(`/users/${wpUserId}`, { method: 'GET' });
    if (!res.ok) return null;
    const parsed = WpAuthSuccessSchema.safeParse(res.json);
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/** Look up a WP user by email. */
export async function wpLookupByEmail(email: string): Promise<WpAuthSuccess | null> {
  if (!WP_TOKEN) return null;
  try {
    const res = await wpFetch('/users/lookup', {
      method: 'POST',
      body: JSON.stringify({ email }),
    });
    if (!res.ok) return null;
    const parsed = WpAuthSuccessSchema.safeParse(res.json);
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/** Change a password in WordPress. Returns true on success. */
export async function wpChangePassword(
  wpUserId: number | bigint,
  newPassword: string,
): Promise<{ ok: true } | { ok: false; error: 'network_error' | 'timeout' | 'service_unavailable' | 'rejected' }> {
  if (!WP_TOKEN) return { ok: false, error: 'service_unavailable' };
  try {
    const res = await wpFetch(`/users/${wpUserId}/change-password`, {
      method: 'POST',
      body: JSON.stringify({ password: newPassword }),
    });
    if (res.ok) return { ok: true };
    if (res.status >= 500) return { ok: false, error: 'service_unavailable' };
    return { ok: false, error: 'rejected' };
  } catch (err) {
    if (err instanceof WpTimeoutError) return { ok: false, error: 'timeout' };
    return { ok: false, error: 'network_error' };
  }
}

/** Liveness probe. */
export async function wpHealth(): Promise<boolean> {
  if (!WP_TOKEN) return false;
  try {
    const res = await wpFetch('/health', { method: 'GET' }, WP_HEALTH_DEADLINE_MS);
    return res.ok;
  } catch {
    return false;
  }
}

/** Derive the PraktiQU canonical role from the WP roles array. */
export function derivePraktiQURole(wpRoles: readonly string[]): UserRole {
  return highestPraktiQURole(wpRoles);
}

/** Convert `WpAuthSuccess` to a partial Prisma `User` upsert shape. */
export function toUserUpsertData(wp: WpAuthSuccess, fallbackRole: UserRole = UserRole.CLIENT) {
  const role = derivePraktiQURole(wp.roles as readonly WpRoleSlug[]);
  return {
    where: { wpUserId: wp.wpUserId },
    update: {
      email: wp.email,
      username: wp.username,
      firstName: wp.firstName,
      lastName: wp.lastName,
      displayName: wp.displayName,
      role,
      wpRole: wp.roles[0] ?? null,
      status: wp.status === 'active' ? 1 : 0,
    },
    create: {
      wpUserId: wp.wpUserId,
      email: wp.email,
      username: wp.username,
      firstName: wp.firstName,
      lastName: wp.lastName,
      displayName: wp.displayName,
      role,
      wpRole: wp.roles[0] ?? null,
      status: wp.status === 'active' ? 1 : 0,
      // Use fallback role for new users (default CLIENT) so a freshly synced
      // user gets a safe default; explicit role assignment happens after.
      ...(role === UserRole.CLIENT ? {} : { role: fallbackRole }),
    },
  };
}
