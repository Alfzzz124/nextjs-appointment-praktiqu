/**
 * Dashboard pages that read the database must check the caller themselves.
 *
 * They used to rely on `src/middleware.ts` alone. CVE-2025-29927 let anyone skip the
 * middleware with one request header, and those pages then served client data to a
 * visitor with no session. Next.js is patched; this is the second lock, so the next
 * middleware bypass finds the page closed as well.
 *
 * Every page here is rendered WITHOUT the middleware, which is exactly that situation.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as React from 'react';
import { SignJWT } from 'jose';

const { db, request } = vi.hoisted(() => ({
  db: {
    interventionPlan: { findMany: vi.fn(), findUnique: vi.fn() },
    clinic: { findMany: vi.fn() },
  },
  request: { cookie: undefined as string | undefined, authorization: undefined as string | undefined },
}));

vi.mock('@prisma/client', async (original) => ({
  ...(await original<typeof import('@prisma/client')>()),
  PrismaClient: class {
    interventionPlan = db.interventionPlan;
  },
}));
vi.mock('@/lib/db', () => ({ prisma: db }));
vi.mock('next/headers', () => ({
  cookies: () => ({
    get: (name: string) =>
      name === 'access_token' && request.cookie ? { name, value: request.cookie } : undefined,
  }),
  headers: () => new Headers(request.authorization ? { authorization: request.authorization } : {}),
}));

import PlansPage from '@/app/(dashboard)/intervention-plans/page';
import PlanDetailPage from '@/app/(dashboard)/intervention-plans/[id]/page';
import PlanPrintPage from '@/app/(dashboard)/intervention-plans/[id]/print/page';
import HolidaysPage from '@/app/(dashboard)/practice/holidays/page';
import SettingsPage from '@/app/(dashboard)/practice/settings/page';
import ClientProgressPage from '@/app/(dashboard)/client/progress/page';

// Next compiles these pages with the automatic JSX runtime; vitest uses the classic one,
// which looks `React` up as a global.
vi.stubGlobal('React', React);

const SECRET = process.env.JWT_SECRET ?? process.env.AUTH_SECRET ?? 'dev-secret-change-me';

function token(role: string, { type = 'access', secret = SECRET, exp = '5m' } = {}) {
  return new SignJWT({ type, role, email: 'a@b.c', username: 'a' })
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject('wpu_119')
    .setIssuedAt()
    .setExpirationTime(exp)
    .sign(new TextEncoder().encode(secret));
}

/** Where rendering ended: 'rendered', 'not-found', or the URL it redirected to. */
async function outcome(render: () => Promise<unknown>): Promise<string> {
  try {
    await render();
    return 'rendered';
  } catch (err) {
    const digest = String((err as { digest?: string }).digest ?? '');
    if (digest.startsWith('NEXT_REDIRECT')) return digest.split(';')[2]!;
    if (digest.startsWith('NEXT_NOT_FOUND')) return 'not-found';
    throw err;
  }
}

const params = { id: 'plan1' };
const PAGES = [
  { url: '/intervention-plans', render: () => PlansPage(), allowed: ['SUPER_ADMIN'] },
  { url: '/intervention-plans/plan1', render: () => PlanDetailPage({ params }), allowed: ['SUPER_ADMIN'] },
  { url: '/intervention-plans/plan1/print', render: () => PlanPrintPage({ params }), allowed: ['SUPER_ADMIN'] },
  { url: '/practice/holidays', render: () => HolidaysPage(), allowed: ['SUPER_ADMIN', 'CLINIC_ADMIN'] },
  { url: '/practice/settings', render: () => SettingsPage(), allowed: ['SUPER_ADMIN', 'CLINIC_ADMIN'] },
  { url: '/client/progress', render: () => ClientProgressPage({ params: {} }), allowed: ['CLIENT'] },
];
const ROLES = ['SUPER_ADMIN', 'CLINIC_ADMIN', 'PROFESSIONAL', 'RECEPTIONIST', 'CLIENT'];

const queries = () =>
  [db.interventionPlan.findMany, db.interventionPlan.findUnique, db.clinic.findMany]
    .reduce((n, fn) => n + fn.mock.calls.length, 0);

beforeEach(() => {
  vi.clearAllMocks();
  request.cookie = undefined;
  request.authorization = undefined;
  db.interventionPlan.findMany.mockResolvedValue([]);
  db.interventionPlan.findUnique.mockResolvedValue(null);
  db.clinic.findMany.mockResolvedValue([]);
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

describe.each(PAGES)('$url without the middleware', ({ url, render, allowed }) => {
  it('sends a visitor with no session to login and reads nothing', async () => {
    expect(await outcome(render)).toBe(`/login?returnTo=${encodeURIComponent(url)}`);
    expect(queries()).toBe(0);
  });

  it.each(ROLES)('role %s', async (role) => {
    request.cookie = await token(role);
    const expected = allowed.includes(role) ? 'rendered' : 'not-found';
    expect(await outcome(render)).toBe(expected);
    if (expected === 'not-found') expect(queries()).toBe(0);
  });
});

describe('which tokens count as a session', () => {
  const login = '/login?returnTo=%2Fintervention-plans';

  it('accepts a bearer header, as the middleware does', async () => {
    request.authorization = `Bearer ${await token('SUPER_ADMIN')}`;
    expect(await outcome(() => PlansPage())).toBe('rendered');
  });

  it('refuses a token signed with another secret', async () => {
    request.cookie = await token('SUPER_ADMIN', { secret: 'bukan-rahasia-kita' });
    expect(await outcome(() => PlansPage())).toBe(login);
  });

  it('refuses a token that is not an access token', async () => {
    request.cookie = await token('SUPER_ADMIN', { type: 'refresh' });
    expect(await outcome(() => PlansPage())).toBe(login);
  });

  it('refuses an expired token', async () => {
    request.cookie = await token('SUPER_ADMIN', { exp: '-1m' });
    expect(await outcome(() => PlansPage())).toBe(login);
  });
});

/** A new page that queries the database and forgets the guard fails here. */
describe('every server page under (dashboard) that reads data', () => {
  const root = join(process.cwd(), 'src/app/(dashboard)');
  const pages = (readdirSync(root, { recursive: true }) as string[])
    .filter((f) => /(^|[\\/])page\.tsx$/.test(f))
    .map((f) => ({ f, src: readFileSync(join(root, f), 'utf8') }))
    .filter(({ src }) => !/^\s*['"]use client['"]/m.test(src))
    .filter(({ src }) => /PrismaClient|@\/lib\/db|from ['"]@\/services\//.test(src));

  it('is a non-empty set', () => expect(pages.length).toBeGreaterThan(0));
  it.each(pages)('$f calls requirePageRole', ({ src }) => {
    expect(src).toMatch(/await requirePageRole\(/);
  });
});
