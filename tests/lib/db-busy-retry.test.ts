/**
 * Hostinger caps new MySQL connections at 20 per second (~/.logs/mysql_connection_limit.log
 * shows refusals on 2026-12-13, -20 and -22). A refused connection is not the request's
 * fault, and on most routes it surfaced as a bare 500. Three layers now absorb it:
 *
 *   1. Prisma: every query replays itself when the failure proves the statement was
 *      never sent (`isRetrySafeFailure`), never inside an interactive transaction.
 *   2. wpRequestJson: WordPress calls replay when WordPress was never reached or died
 *      in bootstrap on its own database connection.
 *   3. withAuth: whatever still escapes as "busy" answers 503 + Retry-After, not 500.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { retryBusyDb } from '@/lib/db-retry';
import { wpRequestJson } from '@/lib/wp-endpoint';
import { withAuth } from '@/lib/auth';
import { SignJWT } from 'jose';

vi.mock('@/lib/auth/active-clinic', async (orig) => ({
  ...(await orig<typeof import('@/lib/auth/active-clinic')>()),
  resolveActiveClinic: vi.fn(async () => ({ ok: true })),
}));

async function authedRequest(): Promise<NextRequest> {
  const secret = new TextEncoder().encode(process.env.AUTH_SECRET ?? 'dev-secret-change-me');
  const token = await new SignJWT({ role: 'SUPER_ADMIN' })
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject('user-1')
    .setExpirationTime('5m')
    .sign(secret);
  return new NextRequest('https://api.test/api/v1/x', { headers: { authorization: `Bearer ${token}` } });
}

function prismaErr(name: string, message: string): Error {
  const err = new Error(message);
  err.name = name;
  return err;
}

const noSleep = { sleep: async () => {} };

describe('retryBusyDb — Prisma middleware', () => {
  it('replays a query whose connection was refused, then returns its result', async () => {
    const next = vi
      .fn()
      .mockRejectedValueOnce(prismaErr('PrismaClientInitializationError', "Can't reach database server at `localhost:3306`"))
      .mockResolvedValueOnce([{ id: 1 }]);
    const out = await retryBusyDb({ action: 'findMany', runInTransaction: false } as any, next, noSleep);
    expect(out).toEqual([{ id: 1 }]);
    expect(next).toHaveBeenCalledTimes(2);
  });

  it('replays max_user_connections and pool timeouts, at most three attempts', async () => {
    const err = prismaErr('PrismaClientKnownRequestError', 'User already has more than max_user_connections active connections');
    const next = vi.fn().mockRejectedValue(err);
    await expect(retryBusyDb({ action: 'queryRaw', runInTransaction: false } as any, next, noSleep)).rejects.toBe(err);
    expect(next).toHaveBeenCalledTimes(3);
  });

  it('never replays a connection that dropped mid-statement (the write may have landed)', async () => {
    const err = prismaErr('PrismaClientUnknownRequestError', 'Server has closed the connection.');
    const next = vi.fn().mockRejectedValue(err);
    await expect(retryBusyDb({ action: 'create', runInTransaction: false } as any, next, noSleep)).rejects.toBe(err);
    expect(next).toHaveBeenCalledTimes(1);
  });

  it('never replays an ordinary query error', async () => {
    const err = prismaErr('PrismaClientKnownRequestError', 'Unique constraint failed on the constraint: `PRIMARY`');
    const next = vi.fn().mockRejectedValue(err);
    await expect(retryBusyDb({ action: 'create', runInTransaction: false } as any, next, noSleep)).rejects.toBe(err);
    expect(next).toHaveBeenCalledTimes(1);
  });

  it('never replays inside an interactive transaction', async () => {
    const err = prismaErr('PrismaClientInitializationError', "Can't reach database server at `localhost:3306`");
    const next = vi.fn().mockRejectedValue(err);
    await expect(retryBusyDb({ action: 'update', runInTransaction: true } as any, next, noSleep)).rejects.toBe(err);
    expect(next).toHaveBeenCalledTimes(1);
  });
});

describe('wpRequestJson — WordPress busy', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  function stubFetch(...answers: Array<Response | Error>) {
    const fetchMock = vi.fn();
    for (const a of answers) {
      if (a instanceof Error) fetchMock.mockRejectedValueOnce(a);
      else fetchMock.mockResolvedValueOnce(a);
    }
    vi.stubGlobal('fetch', fetchMock);
    vi.stubEnv('WORDPRESS_SERVICE_TOKEN', 'token');
    return fetchMock;
  }

  it('replays when WordPress died on its own database connection, even for a POST', async () => {
    const fetchMock = stubFetch(
      new Response('<h1>Error establishing a database connection</h1>', { status: 503 }),
      new Response(JSON.stringify({ ok: true }), { status: 200 }),
    );
    await expect(wpRequestJson('/appointments', { method: 'POST', body: { a: 1 } })).resolves.toEqual({ ok: true });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('replays when the connection was refused before anything was sent', async () => {
    const refused = Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }) });
    const fetchMock = stubFetch(refused, new Response('[]', { status: 200 }));
    await expect(wpRequestJson('/clinics')).resolves.toEqual([]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('does not replay an answer WordPress actually decided', async () => {
    const fetchMock = stubFetch(new Response(JSON.stringify({ code: 'slot_taken', message: 'taken' }), { status: 409 }));
    await expect(wpRequestJson('/appointments', { method: 'POST', body: {} })).rejects.toMatchObject({ status: 409 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('does not replay a 500 that may have followed a write', async () => {
    const fetchMock = stubFetch(new Response('PHP Fatal error', { status: 500 }));
    await expect(wpRequestJson('/appointments', { method: 'POST', body: {} })).rejects.toMatchObject({ status: 500 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe('withAuth — busy answers 503, not 500', () => {
  it('turns a transient database failure into 503 + Retry-After', async () => {
    const handler = withAuth(async () => {
      throw prismaErr('PrismaClientInitializationError', "Can't reach database server at `localhost:3306`");
    });
    const res = await handler(await authedRequest(), { params: {} });
    expect(res.status).toBe(503);
    expect(res.headers.get('Retry-After')).toBe('5');
    expect(await res.json()).toMatchObject({ status: 503, code: 'service_unavailable' });
  });

  it('keeps 500 for a real bug', async () => {
    const handler = withAuth(async () => {
      throw new Error('boom');
    });
    const res = await handler(await authedRequest(), { params: {} });
    expect(res.status).toBe(500);
  });
});
