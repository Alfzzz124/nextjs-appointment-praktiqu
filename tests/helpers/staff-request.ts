/**
 * Panggil rute staf ber-withAuth dengan JWT asli. Tanpa header X-Praktiqu-Clinic-Id, getActor hanya
 * memverifikasi tanda tangan dan tidak menyentuh DB. Pola dari tests/services/packages.routes-roles.test.ts.
 */
import { NextRequest } from 'next/server';
import { SignJWT } from 'jose';

export type Role = 'SUPER_ADMIN' | 'CLINIC_ADMIN' | 'PROFESSIONAL' | 'RECEPTIONIST' | 'CLIENT';

const KEY = new TextEncoder().encode(process.env.AUTH_SECRET ?? 'dev-secret-change-me');

export async function tokenFor(role: Role): Promise<string> {
  return new SignJWT({ role })
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(`uji-${role}`)
    .setIssuedAt()
    .setExpirationTime('10m')
    .sign(KEY);
}

type Handler = (req: NextRequest, ctx: never) => Promise<Response>;

export async function callRoute(
  handler: unknown,
  opts: {
    method: string;
    path: string;
    role: Role | null;
    body?: unknown;
    params?: Record<string, string>;
    headers?: Record<string, string>;
  },
): Promise<{ status: number; headers: Headers; json: Record<string, any> }> {
  const headers: Record<string, string> = { 'content-type': 'application/json', ...(opts.headers ?? {}) };
  if (opts.role) headers.authorization = `Bearer ${await tokenFor(opts.role)}`;
  const req = new NextRequest(`http://localhost${opts.path}`, {
    method: opts.method,
    headers,
    body: opts.body === undefined ? undefined : typeof opts.body === 'string' ? opts.body : JSON.stringify(opts.body),
  });
  const res = await (handler as Handler)(req, { params: opts.params ?? {} } as never);
  return { status: res.status, headers: res.headers, json: (await res.json()) as Record<string, any> };
}
