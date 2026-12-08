/**
 * /api/v1/service-packages ujung ke ujung: rute asli, JWT asli, baris wp_kc_* dan
 * service_packages asli di DB uji. Langkahnya berurutan, seperti admin memakai formnya.
 *
 * Spec: docs/superpowers/specs/2026-12-08-paket-sesi-design.md §2
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { NextRequest } from 'next/server';
import { prisma } from '@/lib/db';
import { issueAccessToken } from '@/lib/auth/jwt';
import { assertTestDb } from '../../billing/fixtures';
import { idBlock } from '../../helpers/id-blocks';

const collection = await import('@/app/api/v1/service-packages/route');
const item = await import('@/app/api/v1/service-packages/[id]/route');

const { BASE, END } = idBlock('integration/packages/routes.test.ts');
const D = BASE + 500;
const C = BASE + 600;
const DCM = BASE + 700;
const S1 = BASE + 1;
const S2 = BASE + 2;
const M1 = BASE + 101;
const M2 = BASE + 102;
const M_OTHER = BASE + 103; // milik psikolog lain
const SUPER = 'paket-test-super';
const PREFIX = `Uji Paket ${BASE}`;

let token = '';

async function wipe() {
  assertTestDb();
  await prisma.packagePurchase.deleteMany({ where: { doctorId: { gte: BigInt(BASE), lt: BigInt(END) } } });
  await prisma.servicePackage.deleteMany({ where: { doctorId: { gte: BigInt(BASE), lt: BigInt(END) } } });
  await prisma.$executeRawUnsafe(`DELETE FROM wp_kc_service_doctor_mapping WHERE id >= ? AND id < ?`, BASE, END);
  await prisma.$executeRawUnsafe(`DELETE FROM wp_kc_doctor_clinic_mappings WHERE id >= ? AND id < ?`, BASE, END);
  await prisma.$executeRawUnsafe(`DELETE FROM wp_kc_services WHERE name LIKE ? OR (id >= ? AND id < ?)`, `${PREFIX}%`, BASE, END);
  await prisma.logEntry.deleteMany({ where: { userId: { startsWith: 'paket-test-' } } });
  await prisma.user.deleteMany({ where: { id: { startsWith: 'paket-test-' } } });
}

beforeAll(async () => {
  await wipe();
  await prisma.kcService.createMany({
    data: [
      { id: BigInt(S1), name: `${PREFIX} Tes Psikologi`, type: 'uji_paket', price: '300000', category: null, status: 1, createdAt: new Date() },
      { id: BigInt(S2), name: `${PREFIX} Konseling`, type: 'uji_paket', price: '425000', category: null, status: 1, createdAt: new Date() },
    ] as never,
  });
  const map = (id: number, serviceId: number, doctorId: number, charges: string) => ({
    id: BigInt(id), serviceId: BigInt(serviceId), doctorId: BigInt(doctorId), clinicId: BigInt(C), charges,
    duration: 60, status: 1, isPublic: 1, telemedService: 'no', extra: null, createdAt: new Date(),
  });
  await prisma.kcServiceDoctorMapping.createMany({
    data: [map(M1, S1, D, '300000'), map(M2, S2, D, '425000'), map(M_OTHER, S2, D + 1, '425000')] as never,
  });
  await prisma.kcDoctorClinicMapping.create({
    data: { id: BigInt(DCM), doctorId: BigInt(D), clinicId: BigInt(C), owner: 0, createdAt: new Date() } as never,
  });
  await prisma.user.create({
    data: {
      id: SUPER, email: `${SUPER}@test.local`, username: SUPER, firstName: 'S', lastName: 'A',
      displayName: 'S A', role: 'SUPER_ADMIN' as never, wpUserId: BigInt(BASE + 900), status: 1,
    },
  });
  ({ token } = await issueAccessToken({ userId: SUPER, role: 'SUPER_ADMIN', email: `${SUPER}@test.local`, username: SUPER }));
});

afterAll(wipe);

const headers = () => ({ authorization: `Bearer ${token}`, 'content-type': 'application/json' });

async function post(body: unknown) {
  const req = new NextRequest('http://localhost/api/v1/service-packages', { method: 'POST', headers: headers(), body: JSON.stringify(body) });
  const res = await collection.POST(req, { params: {} } as never);
  return { status: res.status, json: (await res.json()) as Record<string, any> };
}

async function list(qs: string) {
  const req = new NextRequest(`http://localhost/api/v1/service-packages?${qs}`, { headers: headers() });
  const res = await collection.GET(req, { params: {} } as never);
  return { status: res.status, json: (await res.json()) as Record<string, any> };
}

async function one(method: 'GET' | 'PUT' | 'DELETE', id: string, body?: unknown) {
  const req = new NextRequest(`http://localhost/api/v1/service-packages/${id}`, {
    method, headers: headers(), body: body === undefined ? undefined : JSON.stringify(body),
  });
  const res = await item[method](req, { params: { id } });
  return { status: res.status, json: (await res.json()) as Record<string, any> };
}

let id = '';

describe('/api/v1/service-packages', () => {
  it('POST membuat paket dengan isi dan harga normal', async () => {
    const { status, json } = await post({
      name: 'Paket Terapi 4 Sesi', doctorId: D, clinicId: C,
      items: [{ mappingId: M1, quantity: 1 }, { mappingId: M2, quantity: 3 }],
      price: 1500000, validityDays: 90, description: 'Empat pertemuan.',
    });
    expect(status).toBe(201);
    expect(json).toMatchObject({
      name: 'Paket Terapi 4 Sesi', doctorId: D, clinicId: C, price: 1500000, normalPrice: 1575000, savings: 75000,
      totalSessions: 4, validityDays: 90, description: 'Empat pertemuan.', isActive: true, isPublic: true, hasPurchases: false,
    });
    expect(json.items.map((i: any) => [i.mappingId, i.quantity, i.available])).toEqual([[M1, 1, true], [M2, 3, true]]);
    id = json.id;
  });

  it('POST dengan layanan psikolog lain → 422 per baris', async () => {
    const { status, json } = await post({
      name: 'Paket Salah', doctorId: D, clinicId: C, items: [{ mappingId: M_OTHER, quantity: 1 }], price: 1,
    });
    expect(status).toBe(422);
    expect(json.fields).toEqual({ 'items.0.mappingId': ['Layanan ini bukan milik psikolog dan klinik paket ini'] });
  });

  it('POST tanpa clinicId sebagai super admin → 422 clinic_required', async () => {
    const { status, json } = await post({ name: 'Paket X', doctorId: D, items: [{ mappingId: M1, quantity: 1 }], price: 1 });
    expect(status).toBe(422);
    expect(json.code).toBe('clinic_required');
  });

  it('GET daftar per klinik membawa paketnya', async () => {
    const { status, json } = await list(`clinicId=${C}`);
    expect(status).toBe(200);
    expect(json.packages.map((p: any) => p.id)).toEqual([id]);
  });

  it('PUT mengubah isi dan menonaktifkan; daftar bawaan menyembunyikan yang nonaktif', async () => {
    const { status, json } = await one('PUT', id, { items: [{ mappingId: M2, quantity: 4 }], isActive: false });
    expect(status).toBe(200);
    expect(json).toMatchObject({ totalSessions: 4, isActive: false, normalPrice: 1700000 });
    expect((await list(`clinicId=${C}`)).json.packages).toEqual([]);
    expect((await list(`clinicId=${C}&includeInactive=true`)).json.packages).toHaveLength(1);
  });

  it('PUT yang hanya mengubah harga dengan isi sama tidak mengganti id item', async () => {
    const before = (await one('GET', id)).json;
    const { status, json } = await one('PUT', id, { price: 1600000, items: [{ mappingId: M2, quantity: 4 }] });
    expect(status).toBe(200);
    expect(json.price).toBe(1600000);
    expect(json.items.map((i: any) => i.id)).toEqual(before.items.map((i: any) => i.id));
  });

  it('GET id tak sah → 400, tak dikenal → 404', async () => {
    expect((await one('GET', 'X/../y')).status).toBe(400);
    expect((await one('GET', 'abcdefghijklmnopqrstuvwxy')).status).toBe(404);
  });

  it('DELETE paket yang sudah dibeli → 409, yang belum → dihapus', async () => {
    const purchase = await prisma.packagePurchase.create({
      data: {
        packageId: id, patientId: BigInt(BASE + 800), doctorId: BigInt(D), clinicId: BigInt(C), status: 'cancelled',
        packageName: 'x', price: 1, currency: 'IDR', scheduleTokenHash: 'b'.repeat(64),
      },
    });
    const blocked = await one('DELETE', id);
    expect(blocked.status).toBe(409);
    expect(blocked.json.code).toBe('package_has_purchases');

    await prisma.packagePurchase.delete({ where: { id: purchase.id } });
    const ok = await one('DELETE', id);
    expect(ok).toEqual({ status: 200, json: { ok: true } });
    expect(await prisma.servicePackage.findUnique({ where: { id } })).toBeNull();
  });
});
