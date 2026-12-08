/**
 * Peran dan auth di rute /api/v1/service-packages, tanpa database.
 *
 * Rute asli dan JWT asli (withAuth hanya memverifikasi tanda tangan; tanpa header
 * X-Praktiqu-Clinic-Id ia tidak menyentuh DB). Yang dipalsukan: cakupan (scopeForRequest),
 * repo paket, dan pembacaan mapping WP. canEdit tetap yang asli.
 *
 * Aturan: psikolog hanya paket miliknya, admin klinik hanya kliniknya, super admin semua,
 * resepsionis dan klien tidak boleh menulis, dan paket di luar cakupan dijawab 404 (bukan 403).
 * Spec: docs/superpowers/specs/2026-12-08-paket-sesi-design.md §2
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { SignJWT } from 'jose';
import type { ServiceScope } from '@/services/service-catalog/scope';

vi.mock('@/services/service-catalog/scope', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/services/service-catalog/scope')>();
  return { ...actual, scopeForRequest: vi.fn() };
});
vi.mock('@/repositories/packages.repo', () => ({
  listPackageRows: vi.fn(),
  findPackageRow: vi.fn(),
  insertPackage: vi.fn(),
  savePackage: vi.fn(),
  removePackage: vi.fn(),
}));
vi.mock('@/repositories/wp/services.repo', () => ({ findMappingsByIds: vi.fn() }));
vi.mock('@/repositories/wp/services.write', () => ({ doctorsMappedToClinic: vi.fn() }));
vi.mock('@/services/service-catalog/own-create', () => ({ resolveOwnCreateTarget: vi.fn() }));
vi.mock('@/services/payments/clinic-payment.service', () => ({ resolveClinicPayment: vi.fn() }));
vi.mock('@/lib/logging', () => ({ audit: vi.fn(), logging: { warn: vi.fn(), error: vi.fn() } }));

import { scopeForRequest } from '@/services/service-catalog/scope';
import * as repo from '@/repositories/packages.repo';
import { findMappingsByIds } from '@/repositories/wp/services.repo';
import * as collection from '@/app/api/v1/service-packages/route';
import * as item from '@/app/api/v1/service-packages/[id]/route';

type Role = 'SUPER_ADMIN' | 'CLINIC_ADMIN' | 'PROFESSIONAL' | 'RECEPTIONIST' | 'CLIENT';

const PKG_ID = 'ckpaketuji0000001';
const KEY = new TextEncoder().encode(process.env.AUTH_SECRET ?? 'dev-secret-change-me');

async function tokenFor(role: Role): Promise<string> {
  return new SignJWT({ role })
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(`uji-${role}`)
    .setIssuedAt()
    .setExpirationTime('10m')
    .sign(KEY);
}

const scope = (clinicId: number | null, doctorId: number | null, empty = false): { scope: ServiceScope } => ({
  scope: { clinicId: clinicId === null ? null : BigInt(clinicId), doctorId: doctorId === null ? null : BigInt(doctorId), empty },
});

function row(clinicId: number, doctorId: number) {
  return {
    id: PKG_ID,
    doctorId: BigInt(doctorId),
    clinicId: BigInt(clinicId),
    name: 'Paket Uji',
    description: null,
    price: 500000,
    priceUsd: null,
    validityDays: null,
    isActive: true,
    isPublic: true,
    createdBy: 'x',
    createdAt: new Date('2026-12-01T00:00:00Z'),
    updatedAt: new Date('2026-12-01T00:00:00Z'),
    items: [],
    _count: { purchases: 0 },
  } as never;
}

async function call(
  handler: (req: NextRequest, ctx: never) => Promise<Response>,
  method: string,
  role: Role | null,
  opts: { body?: unknown; qs?: string; id?: string } = {},
) {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (role) headers.authorization = `Bearer ${await tokenFor(role)}`;
  const url = `http://localhost/api/v1/service-packages${opts.id ? `/${opts.id}` : ''}${opts.qs ? `?${opts.qs}` : ''}`;
  const req = new NextRequest(url, {
    method,
    headers,
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
  });
  const res = await handler(req, { params: opts.id ? { id: opts.id } : {} } as never);
  return { status: res.status, json: (await res.json()) as Record<string, any> };
}

const validBody = { name: 'Paket Uji', price: 500000, items: [{ mappingId: 1, quantity: 2 }] };
const noWrites = () => {
  expect(repo.insertPackage).not.toHaveBeenCalled();
  expect(repo.savePackage).not.toHaveBeenCalled();
  expect(repo.removePackage).not.toHaveBeenCalled();
};

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(findMappingsByIds).mockResolvedValue([]);
});

describe('tanpa Authorization', () => {
  it.each([
    ['GET daftar', () => call(collection.GET as never, 'GET', null)],
    ['POST', () => call(collection.POST as never, 'POST', null, { body: validBody })],
    ['GET satu', () => call(item.GET as never, 'GET', null, { id: PKG_ID })],
    ['PUT', () => call(item.PUT as never, 'PUT', null, { id: PKG_ID, body: { name: 'Baru' } })],
    ['DELETE', () => call(item.DELETE as never, 'DELETE', null, { id: PKG_ID })],
  ])('%s dijawab 401 dan tidak menyentuh cakupan maupun repo', async (_n, run) => {
    const res = await run();
    expect(res.status).toBe(401);
    expect(scopeForRequest).not.toHaveBeenCalled();
    expect(repo.listPackageRows).not.toHaveBeenCalled();
    expect(repo.findPackageRow).not.toHaveBeenCalled();
    noWrites();
  });

  it('token dengan tanda tangan salah dijawab 401', async () => {
    const forged = await new SignJWT({ role: 'SUPER_ADMIN' })
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject('x')
      .setExpirationTime('10m')
      .sign(new TextEncoder().encode('kunci-lain-yang-salah'));
    const req = new NextRequest('http://localhost/api/v1/service-packages', { headers: { authorization: `Bearer ${forged}` } });
    const res = await collection.GET(req, { params: {} } as never);
    expect(res.status).toBe(401);
  });
});

describe('RECEPTIONIST', () => {
  beforeEach(() => vi.mocked(scopeForRequest).mockResolvedValue(scope(4, null)));

  it('PUT dijawab 403 dan repo tidak disentuh', async () => {
    const res = await call(item.PUT as never, 'PUT', 'RECEPTIONIST', { id: PKG_ID, body: { name: 'Baru' } });
    expect(res.status).toBe(403);
    expect(repo.findPackageRow).not.toHaveBeenCalled();
    noWrites();
  });

  it('DELETE dijawab 403 dan repo tidak disentuh', async () => {
    const res = await call(item.DELETE as never, 'DELETE', 'RECEPTIONIST', { id: PKG_ID });
    expect(res.status).toBe(403);
    expect(repo.findPackageRow).not.toHaveBeenCalled();
    noWrites();
  });

  it('POST dijawab 403 lewat resolveCreateTarget walau cakupannya klinik 4', async () => {
    const res = await call(collection.POST as never, 'POST', 'RECEPTIONIST', { body: { ...validBody, doctorId: 34 } });
    expect(res.status).toBe(403);
    expect(res.json.code).toBe('forbidden');
    noWrites();
  });
});

describe('CLIENT', () => {
  beforeEach(() => vi.mocked(scopeForRequest).mockResolvedValue(scope(null, null, true)));

  it('POST dijawab 403 (cakupan kosong)', async () => {
    const res = await call(collection.POST as never, 'POST', 'CLIENT', { body: validBody });
    expect(res.status).toBe(403);
    noWrites();
  });

  it('PUT dijawab 403 dan repo tidak disentuh', async () => {
    const res = await call(item.PUT as never, 'PUT', 'CLIENT', { id: PKG_ID, body: { name: 'Baru' } });
    expect(res.status).toBe(403);
    expect(repo.findPackageRow).not.toHaveBeenCalled();
    noWrites();
  });

  it('DELETE dijawab 403', async () => {
    const res = await call(item.DELETE as never, 'DELETE', 'CLIENT', { id: PKG_ID });
    expect(res.status).toBe(403);
    noWrites();
  });
});

describe('CLINIC_ADMIN klinik 4', () => {
  beforeEach(() => {
    vi.mocked(scopeForRequest).mockResolvedValue(scope(4, null));
    vi.mocked(repo.findPackageRow).mockResolvedValue(row(9, 35));
  });

  it('GET paket klinik 9 dijawab 404 package_not_found, bukan 403', async () => {
    const res = await call(item.GET as never, 'GET', 'CLINIC_ADMIN', { id: PKG_ID });
    expect(res.status).toBe(404);
    expect(res.json.code).toBe('package_not_found');
  });

  it('PUT paket klinik 9 dijawab 404 dan tidak menulis', async () => {
    const res = await call(item.PUT as never, 'PUT', 'CLINIC_ADMIN', { id: PKG_ID, body: { name: 'Baru' } });
    expect(res.status).toBe(404);
    expect(res.json.code).toBe('package_not_found');
    noWrites();
  });

  it('DELETE paket klinik 9 dijawab 404 dan tidak menghapus', async () => {
    const res = await call(item.DELETE as never, 'DELETE', 'CLINIC_ADMIN', { id: PKG_ID });
    expect(res.status).toBe(404);
    expect(res.json.code).toBe('package_not_found');
    noWrites();
  });

  it('paket kliniknya sendiri bisa dibaca (kontrol: 404 di atas karena cakupan, bukan rute)', async () => {
    vi.mocked(repo.findPackageRow).mockResolvedValue(row(4, 35));
    const res = await call(item.GET as never, 'GET', 'CLINIC_ADMIN', { id: PKG_ID });
    expect(res.status).toBe(200);
    expect(res.json.clinicId).toBe(4);
  });

  it('GET daftar memakai klinik 4 walau query meminta clinicId=9', async () => {
    vi.mocked(repo.listPackageRows).mockResolvedValue([]);
    const res = await call(collection.GET as never, 'GET', 'CLINIC_ADMIN', { qs: 'clinicId=9' });
    expect(res.status).toBe(200);
    expect(repo.listPackageRows).toHaveBeenCalledTimes(1);
    expect(vi.mocked(repo.listPackageRows).mock.calls[0][0].clinicId).toBe(4n);
  });
});

describe('PROFESSIONAL psikolog 34', () => {
  beforeEach(() => {
    vi.mocked(scopeForRequest).mockResolvedValue(scope(null, 34));
    vi.mocked(repo.findPackageRow).mockResolvedValue(row(4, 35));
  });

  it('GET paket psikolog 35 dijawab 404', async () => {
    const res = await call(item.GET as never, 'GET', 'PROFESSIONAL', { id: PKG_ID });
    expect(res.status).toBe(404);
    expect(res.json.code).toBe('package_not_found');
  });

  it('PUT paket psikolog 35 dijawab 404 dan tidak menulis', async () => {
    const res = await call(item.PUT as never, 'PUT', 'PROFESSIONAL', { id: PKG_ID, body: { name: 'Baru' } });
    expect(res.status).toBe(404);
    noWrites();
  });

  it('DELETE paket psikolog 35 dijawab 404 dan tidak menghapus', async () => {
    const res = await call(item.DELETE as never, 'DELETE', 'PROFESSIONAL', { id: PKG_ID });
    expect(res.status).toBe(404);
    noWrites();
  });

  it('POST untuk doctorId 35 dijawab 403 not_self, sebelum own-create', async () => {
    const res = await call(collection.POST as never, 'POST', 'PROFESSIONAL', { body: { ...validBody, doctorId: 35 } });
    expect(res.status).toBe(403);
    expect(res.json.code).toBe('not_self');
    noWrites();
  });
});
