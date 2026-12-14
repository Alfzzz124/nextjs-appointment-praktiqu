/**
 * Deadlines on the WordPress calls in src/lib/auth/wp-auth.ts.
 *
 * History:
 *  - 2026-09-12: `withTimeout` aborted a controller it never handed to `fetch`, so
 *    a hung WordPress held the login open indefinitely.
 *  - 2026-12-14 (production): the fixed 5 s deadline was too tight for the shared
 *    Hostinger box. Under load (load average ~52) `/praktiqu/v1/authenticate`
 *    took longer than 5 s, the fetch aborted, and staff saw "Server sedang
 *    bermasalah" — audited as `network_error`, indistinguishable from a refused
 *    connection. Also seen 2026-12-04 and 2026-12-07.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const WP_USER = {
  wpUserId: 34,
  email: 'psikolog@example.com',
  username: 'psikolog',
  displayName: 'Psikolog',
  roles: ['kiviCare_doctor'],
  status: 'active',
};

/** A fetch that answers after `ms`, unless the caller aborts first. */
function answersAfter(ms: number, make: () => Response) {
  return (_url: string, init?: RequestInit) =>
    new Promise<Response>((resolve, reject) => {
      const t = setTimeout(() => resolve(make()), ms);
      init?.signal?.addEventListener('abort', () => {
        clearTimeout(t);
        reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
      });
    });
}

/** A WordPress that hangs forever, and only settles if the caller aborts it. */
function neverAnswers() {
  return (_url: string, init?: RequestInit) =>
    new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () =>
        reject(Object.assign(new Error('aborted'), { name: 'AbortError' })),
      );
    });
}

/** What undici throws when the TCP connection is refused or reset. */
function connectionFailure() {
  return Object.assign(new TypeError('fetch failed'), {
    cause: Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }),
  });
}

const ok = () => new Response(JSON.stringify(WP_USER), { status: 200 });

describe('wpAuthenticate deadline', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.useFakeTimers();
    process.env.WORDPRESS_SERVICE_TOKEN = 'test-token';
    process.env.WORDPRESS_URL = 'http://wp.test';
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('survives a WordPress that takes 10 s to answer', async () => {
    vi.stubGlobal('fetch', vi.fn(answersAfter(10_000, ok)));
    const { wpAuthenticate } = await import('@/lib/auth/wp-auth');

    const pending = wpAuthenticate('psikolog@example.com', 'secret');
    await vi.advanceTimersByTimeAsync(10_000);

    await expect(pending).resolves.toMatchObject({ ok: true, user: { email: 'psikolog@example.com' } });
  });

  it('reports a WordPress that never answers as a timeout, not a network error', async () => {
    const fetchMock = vi.fn(neverAnswers());
    vi.stubGlobal('fetch', fetchMock);
    const { wpAuthenticate, WP_LOGIN_DEADLINE_MS } = await import('@/lib/auth/wp-auth');

    const pending = wpAuthenticate('psikolog@example.com', 'secret');
    await vi.advanceTimersByTimeAsync(WP_LOGIN_DEADLINE_MS);

    await expect(pending).resolves.toEqual({ ok: false, error: { code: 'timeout' } });
    // WordPress may still be working on the first request: asking again would
    // only add load to a box that is already too slow.
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('gives up within the deadline even when the body never finishes', async () => {
    // Headers arrive, then the body stalls. The deadline has to cover reading it.
    const stalled = () => new Response(new ReadableStream({ start() {} }), { status: 200 });
    vi.stubGlobal('fetch', vi.fn(async () => stalled()));
    const { wpAuthenticate, WP_LOGIN_DEADLINE_MS } = await import('@/lib/auth/wp-auth');

    const pending = wpAuthenticate('psikolog@example.com', 'secret');
    await vi.advanceTimersByTimeAsync(WP_LOGIN_DEADLINE_MS);

    await expect(pending).resolves.toEqual({ ok: false, error: { code: 'timeout' } });
  });

  it('retries once after a connection-level failure', async () => {
    const fetchMock = vi
      .fn()
      .mockRejectedValueOnce(connectionFailure())
      .mockImplementationOnce(answersAfter(100, ok));
    vi.stubGlobal('fetch', fetchMock);
    const { wpAuthenticate } = await import('@/lib/auth/wp-auth');

    const pending = wpAuthenticate('psikolog@example.com', 'secret');
    await vi.advanceTimersByTimeAsync(2_000);

    await expect(pending).resolves.toMatchObject({ ok: true });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('retries only once, then reports network_error', async () => {
    const fetchMock = vi.fn().mockRejectedValue(connectionFailure());
    vi.stubGlobal('fetch', fetchMock);
    const { wpAuthenticate } = await import('@/lib/auth/wp-auth');

    const pending = wpAuthenticate('psikolog@example.com', 'secret');
    await vi.advanceTimersByTimeAsync(5_000);

    await expect(pending).resolves.toEqual({ ok: false, error: { code: 'network_error' } });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('does not retry once WordPress has answered', async () => {
    const fetchMock = vi.fn(async () => new Response('oops', { status: 500 }));
    vi.stubGlobal('fetch', fetchMock);
    const { wpAuthenticate } = await import('@/lib/auth/wp-auth');

    const pending = wpAuthenticate('psikolog@example.com', 'secret');
    await vi.advanceTimersByTimeAsync(5_000);

    await expect(pending).resolves.toEqual({ ok: false, error: { code: 'service_unavailable' } });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('keeps the retry inside the same overall deadline', async () => {
    // The connection drops late, and the retry then hangs: the whole login must
    // still end at the deadline, not at twice the deadline.
    const lateDrop = (_url: string, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        const t = setTimeout(() => reject(connectionFailure()), 14_000);
        init?.signal?.addEventListener('abort', () => clearTimeout(t));
      });
    const fetchMock = vi.fn().mockImplementationOnce(lateDrop).mockImplementation(neverAnswers());
    vi.stubGlobal('fetch', fetchMock);
    const { wpAuthenticate, WP_LOGIN_DEADLINE_MS } = await import('@/lib/auth/wp-auth');

    let settled = false;
    const pending = wpAuthenticate('psikolog@example.com', 'secret').finally(() => {
      settled = true;
    });
    await vi.advanceTimersByTimeAsync(WP_LOGIN_DEADLINE_MS);

    expect(settled).toBe(true);
    await expect(pending).resolves.toEqual({ ok: false, error: { code: 'timeout' } });
  });

  it('allows a realistic deadline for shared hosting', async () => {
    const { WP_LOGIN_DEADLINE_MS } = await import('@/lib/auth/wp-auth');
    expect(WP_LOGIN_DEADLINE_MS).toBeGreaterThanOrEqual(15_000);
  });
});

describe('other WordPress account calls', () => {
  beforeEach(() => {
    vi.resetModules();
    vi.useFakeTimers();
    process.env.WORDPRESS_SERVICE_TOKEN = 'test-token';
    process.env.WORDPRESS_URL = 'http://wp.test';
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('wpLookupByEmail (forgot password, OTP) survives a 10 s answer', async () => {
    vi.stubGlobal('fetch', vi.fn(answersAfter(10_000, ok)));
    const { wpLookupByEmail } = await import('@/lib/auth/wp-auth');

    const pending = wpLookupByEmail('psikolog@example.com');
    await vi.advanceTimersByTimeAsync(10_000);

    await expect(pending).resolves.toMatchObject({ email: 'psikolog@example.com' });
  });

  it('wpGetUser survives a 10 s answer', async () => {
    vi.stubGlobal('fetch', vi.fn(answersAfter(10_000, ok)));
    const { wpGetUser } = await import('@/lib/auth/wp-auth');

    const pending = wpGetUser(34);
    await vi.advanceTimersByTimeAsync(10_000);

    await expect(pending).resolves.toMatchObject({ email: 'psikolog@example.com' });
  });

  it('wpChangePassword survives a 10 s answer', async () => {
    // Giving up here is worse than slow: WordPress may well have changed the
    // password while we told the user it failed.
    vi.stubGlobal('fetch', vi.fn(answersAfter(10_000, () => new Response('{}', { status: 200 }))));
    const { wpChangePassword } = await import('@/lib/auth/wp-auth');

    const pending = wpChangePassword(34, 'N3w-Password!');
    await vi.advanceTimersByTimeAsync(10_000);

    await expect(pending).resolves.toEqual({ ok: true });
  });

  it('wpChangePassword reports a deadline as timeout', async () => {
    vi.stubGlobal('fetch', vi.fn(neverAnswers()));
    const { wpChangePassword, WP_LOGIN_DEADLINE_MS } = await import('@/lib/auth/wp-auth');

    const pending = wpChangePassword(34, 'N3w-Password!');
    await vi.advanceTimersByTimeAsync(WP_LOGIN_DEADLINE_MS);

    await expect(pending).resolves.toEqual({ ok: false, error: 'timeout' });
  });
});
