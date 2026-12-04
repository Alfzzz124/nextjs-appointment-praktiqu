/**
 * GET/POST /api/v1/professionals/{id}/clinics and DELETE …/clinics/{clinicId}.
 *
 * Connecting an existing psychologist to another clinic needed WP Admin or SQL: the
 * schedule page creates no mapping, and the FE had no way to make one. These routes let
 * a SUPER_ADMIN add and remove clinics.
 *
 * Runs against the real test DB: the table has no unique constraint, KiviCare writes
 * zero-date `created_at`s, and the counts are raw SQL — a mocked Prisma would hide all
 * three. Auth and the audit log are stubbed.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { prisma } from '@/lib/db';
import { assertTestDb } from '../../billing/fixtures';

const auth = vi.hoisted(() => ({
  actor: { id: 'actor-1', role: 'SUPER_ADMIN', practiceId: null } as {
    id: string;
    role: string;
    practiceId: null;
  },
  clinicId: null as bigint | null,
}));

vi.mock('@/lib/auth', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/auth')>()),
  withAuth: (handler: any) => (req: any, ctx?: any) =>
    handler(req, { actor: auth.actor, params: ctx?.params ?? {} }),
}));
vi.mock('@/services/billing/kc-actor', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/billing/kc-actor')>()),
  resolveKcActor: vi.fn(async (actor: unknown) => ({ actor, wpUserId: 1n, clinicId: auth.clinicId })),
}));
const audit = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock('@/lib/audit', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/audit')>()),
  professionalAudit: audit,
}));

import { GET, POST } from '@/app/api/v1/professionals/[id]/clinics/route';
import { DELETE } from '@/app/api/v1/professionals/[id]/clinics/[clinicId]/route';
import { PATCH } from '@/app/api/v1/professionals/[id]/route';
import { idBlock } from '../../helpers/id-blocks';

const { BASE, END } = idBlock('integration/professional/professional-clinics.test.ts');

const DOCTOR = BASE + 1;
const PATIENT = BASE + 2;
const NOT_A_DOCTOR = BASE + 3;
const CLINIC_A = BASE + 501;
const CLINIC_B = BASE + 502;
const CLINIC_C = BASE + 503;
const MISSING_CLINIC = BASE + 599;

function capabilities(role: string): string {
  return `a:1:{s:${role.length}:"${role}";b:1;}`;
}

async function seedUser(id: number, role: string) {
  await prisma.kcUser.create({
    data: {
      id: BigInt(id),
      userLogin: `pc${id}`,
      userEmail: `pc${id}@test.local`,
      displayName: `Uji ${id}`,
      userRegistered: new Date('2026-01-01T00:00:00Z'),
    },
  });
  await prisma.kcUserMeta.createMany({
    data: [
      { userId: BigInt(id), metaKey: 'wp_capabilities', metaValue: capabilities(role) },
      { userId: BigInt(id), metaKey: 'first_name', metaValue: 'Uji' },
      { userId: BigInt(id), metaKey: 'last_name', metaValue: String(id) },
    ],
  });
}

async function seedClinic(id: number) {
  await prisma.$executeRawUnsafe(
    `INSERT INTO wp_kc_clinics (id, name, email, telephone_no, address, city, status, clinic_admin_id, clinic_logo, created_at)
     VALUES (?, ?, ?, '0221234567', 'Jl. Uji 1', 'Bandung', 1, 0, 0, NOW())`,
    id,
    `Klinik ${id}`,
    `k${id}@test.local`,
  );
}

async function map(doctorId: number, clinicId: number) {
  await prisma.$executeRawUnsafe(
    `INSERT INTO wp_kc_doctor_clinic_mappings (doctor_id, clinic_id, created_at) VALUES (?, ?, NOW())`,
    doctorId,
    clinicId,
  );
}

async function mappingRows(doctorId: number, clinicId: number): Promise<number> {
  const rows = await prisma.$queryRawUnsafe<{ n: bigint }[]>(
    `SELECT COUNT(*) AS n FROM wp_kc_doctor_clinic_mappings WHERE doctor_id = ? AND clinic_id = ?`,
    doctorId,
    clinicId,
  );
  return Number(rows[0].n);
}

async function wipeMappings() {
  await prisma.$executeRawUnsafe(
    `DELETE FROM wp_kc_doctor_clinic_mappings WHERE doctor_id >= ? AND doctor_id < ?`,
    BASE,
    END,
  );
  await prisma.clinicOwner.deleteMany({ where: { doctorWpUserId: { gte: BigInt(BASE), lt: BigInt(END) } } });
}

async function wipe() {
  await wipeMappings();
  for (const t of ['wp_kc_appointments', 'wp_kc_clinic_sessions', 'wp_kc_service_doctor_mapping']) {
    await prisma.$executeRawUnsafe(`DELETE FROM ${t} WHERE doctor_id >= ? AND doctor_id < ?`, BASE, END);
  }
  await prisma.$executeRawUnsafe(`DELETE FROM wp_kc_clinics WHERE id >= ? AND id < ?`, BASE, END);
  await prisma.kcUserMeta.deleteMany({ where: { userId: { gte: BigInt(BASE), lt: BigInt(END) } } });
  await prisma.kcUser.deleteMany({ where: { id: { gte: BigInt(BASE), lt: BigInt(END) } } });
}

beforeAll(async () => {
  assertTestDb();
  await wipe();
  await seedUser(DOCTOR, 'kiviCare_doctor');
  await seedUser(NOT_A_DOCTOR, 'kiviCare_patient');
  await seedClinic(CLINIC_A);
  await seedClinic(CLINIC_B);
  await seedClinic(CLINIC_C);

  // What still ties the doctor to CLINIC_A: two upcoming active appointments, one past
  // and one cancelled (neither counts); schedule rows on two weekdays, one split in two;
  // one active service offered in two durations, and an inactive one.
  const appt = (id: number, date: string, status: number) =>
    prisma.$executeRawUnsafe(
      `INSERT INTO wp_kc_appointments
       (id, clinic_id, doctor_id, patient_id, appointment_start_date, appointment_start_time, appointment_timezone, status, created_at)
       VALUES (?, ?, ?, ?, ?, '09:00:00', 'Asia/Jakarta', ?, NOW())`,
      id, CLINIC_A, DOCTOR, PATIENT, date, status,
    );
  await appt(BASE + 601, '2099-01-05', 1);
  await appt(BASE + 602, '2099-01-06', 2);
  await appt(BASE + 603, '2020-01-06', 1);
  await appt(BASE + 604, '2099-01-07', 0);

  const session = (id: number, day: string, start: string, end: string) =>
    prisma.$executeRawUnsafe(
      `INSERT INTO wp_kc_clinic_sessions (id, clinic_id, doctor_id, day, start_time, end_time, time_slot, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 60, NOW())`,
      id, CLINIC_A, DOCTOR, day, start, end,
    );
  await session(BASE + 701, 'mon', '09:00:00', '12:00:00');
  await session(BASE + 702, 'mon', '13:00:00', '17:00:00');
  await session(BASE + 703, 'wed', '09:00:00', '12:00:00');

  const offer = (id: number, serviceId: number, duration: number, status: number) =>
    prisma.$executeRawUnsafe(
      `INSERT INTO wp_kc_service_doctor_mapping
       (id, service_id, doctor_id, clinic_id, charges, duration, telemed_service, status, is_public, created_at)
       VALUES (?, ?, ?, ?, '100000', ?, 'no', ?, 1, NOW())`,
      id, serviceId, DOCTOR, CLINIC_A, duration, status,
    );
  await offer(BASE + 801, BASE + 901, 60, 1);
  await offer(BASE + 802, BASE + 901, 90, 1);
  await offer(BASE + 803, BASE + 902, 60, 0);
});

afterAll(async () => {
  await wipe();
  await prisma.$disconnect();
});

beforeEach(async () => {
  auth.actor = { id: 'actor-1', role: 'SUPER_ADMIN', practiceId: null };
  auth.clinicId = null;
  audit.mockClear();
  await wipeMappings();
});

const list = (id: number | string) =>
  GET(new NextRequest(`http://localhost/api/v1/professionals/${id}/clinics`), { params: { id: String(id) } });

const add = (id: number | string, body: unknown) =>
  POST(
    new NextRequest(`http://localhost/api/v1/professionals/${id}/clinics`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
    { params: { id: String(id) } },
  );

const remove = (id: number | string, clinicId: number | string) =>
  DELETE(new NextRequest(`http://localhost/api/v1/professionals/${id}/clinics/${clinicId}`, { method: 'DELETE' }), {
    params: { id: String(id), clinicId: String(clinicId) },
  });

describe('GET /professionals/{id}/clinics', () => {
  it('lists each clinic once with what still ties the professional there', async () => {
    await map(DOCTOR, CLINIC_B);
    await map(DOCTOR, CLINIC_A);
    await map(DOCTOR, CLINIC_A); // a twin: the table has no unique constraint

    const res = await list(DOCTOR);
    expect(res.status).toBe(200);
    expect((await res.json()).data).toEqual([
      { id: CLINIC_A, name: `Klinik ${CLINIC_A}`, upcomingAppointments: 2, scheduleDays: 2, services: 1 },
      { id: CLINIC_B, name: `Klinik ${CLINIC_B}`, upcomingAppointments: 0, scheduleDays: 0, services: 0 },
    ]);
  });

  it('answers an empty list for a professional with no clinic', async () => {
    expect((await (await list(DOCTOR)).json()).data).toEqual([]);
  });

  it('404s an id that is not a professional, and 400s one that is not a number', async () => {
    expect((await list(NOT_A_DOCTOR)).status).toBe(404);
    expect((await list('abc')).status).toBe(400);
  });
});

describe('POST /professionals/{id}/clinics', () => {
  it('connects the professional and answers the new list', async () => {
    await map(DOCTOR, CLINIC_A);

    const res = await add(DOCTOR, { clinicId: CLINIC_C });
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.added).toBe(true);
    expect(body.data.map((c: { id: number }) => c.id)).toEqual([CLINIC_A, CLINIC_C]);
    expect(await mappingRows(DOCTOR, CLINIC_C)).toBe(1);
    expect(audit).toHaveBeenCalledWith('professional.clinic_added', {
      professionalId: String(DOCTOR),
      actorId: 'actor-1',
      after: { clinicId: CLINIC_C },
    });
  });

  it('is idempotent: a second add inserts no twin and logs nothing', async () => {
    await map(DOCTOR, CLINIC_C);

    const res = await add(DOCTOR, { clinicId: CLINIC_C });
    expect(res.status).toBe(200);
    expect((await res.json()).added).toBe(false);
    expect(await mappingRows(DOCTOR, CLINIC_C)).toBe(1);
    expect(audit).not.toHaveBeenCalled();
  });

  it('404s a clinic that does not exist, and maps nothing', async () => {
    const res = await add(DOCTOR, { clinicId: MISSING_CLINIC });
    expect(res.status).toBe(404);
    expect((await res.json()).code).toBe('clinic_not_found');
    expect(await mappingRows(DOCTOR, MISSING_CLINIC)).toBe(0);
  });

  it.each([[{}], [{ clinicId: '5' }], [{ clinicId: 0 }], [{ clinicId: 1.5 }]])(
    '422s a body without a positive integer clinicId: %j',
    async (body) => {
      expect((await add(DOCTOR, body)).status).toBe(422);
    },
  );
});

describe('DELETE /professionals/{id}/clinics/{clinicId}', () => {
  it('removes every twin row, and leaves schedule, services and appointments in place', async () => {
    await map(DOCTOR, CLINIC_A);
    await map(DOCTOR, CLINIC_A);
    await map(DOCTOR, CLINIC_B);

    const res = await remove(DOCTOR, CLINIC_A);
    expect(res.status).toBe(200);
    expect((await res.json()).data.map((c: { id: number }) => c.id)).toEqual([CLINIC_B]);
    expect(await mappingRows(DOCTOR, CLINIC_A)).toBe(0);

    const left = await prisma.$queryRawUnsafe<{ a: bigint; s: bigint; m: bigint }[]>(
      `SELECT (SELECT COUNT(*) FROM wp_kc_appointments WHERE doctor_id = ?) AS a,
              (SELECT COUNT(*) FROM wp_kc_clinic_sessions WHERE doctor_id = ?) AS s,
              (SELECT COUNT(*) FROM wp_kc_service_doctor_mapping WHERE doctor_id = ?) AS m`,
      DOCTOR, DOCTOR, DOCTOR,
    );
    expect(left[0]).toEqual({ a: 4n, s: 3n, m: 3n });
    expect(audit).toHaveBeenCalledWith('professional.clinic_removed', {
      professionalId: String(DOCTOR),
      actorId: 'actor-1',
      before: { clinicId: CLINIC_A },
    });
  });

  it('drops a manual owner mark at that clinic, and only there', async () => {
    await map(DOCTOR, CLINIC_A);
    await map(DOCTOR, CLINIC_B);
    await prisma.clinicOwner.createMany({
      data: [
        { clinicId: BigInt(CLINIC_A), doctorWpUserId: BigInt(DOCTOR), createdBy: 'test' },
        { clinicId: BigInt(CLINIC_B), doctorWpUserId: BigInt(DOCTOR), createdBy: 'test' },
      ],
    });

    expect((await remove(DOCTOR, CLINIC_A)).status).toBe(200);
    const owners = await prisma.clinicOwner.findMany({
      where: { doctorWpUserId: BigInt(DOCTOR) },
      select: { clinicId: true },
    });
    expect(owners.map((o) => Number(o.clinicId))).toEqual([CLINIC_B]);
  });

  it('allows removing the last clinic', async () => {
    await map(DOCTOR, CLINIC_B);
    const res = await remove(DOCTOR, CLINIC_B);
    expect(res.status).toBe(200);
    expect((await res.json()).data).toEqual([]);
  });

  it('404s a clinic the professional is not connected to', async () => {
    await map(DOCTOR, CLINIC_B);
    const res = await remove(DOCTOR, CLINIC_C);
    expect(res.status).toBe(404);
    expect((await res.json()).code).toBe('clinic_not_mapped');
    expect(audit).not.toHaveBeenCalled();
  });

  it('400s a clinic id that is not a number', async () => {
    expect((await remove(DOCTOR, 'abc')).status).toBe(400);
  });
});

describe('only a SUPER_ADMIN', () => {
  it.each(['CLINIC_ADMIN', 'RECEPTIONIST', 'PROFESSIONAL'])('refuses %s on all three routes', async (role) => {
    await map(DOCTOR, CLINIC_A);
    auth.actor = { id: 'actor-2', role, practiceId: null };
    auth.clinicId = BigInt(CLINIC_A); // even staff of a clinic the doctor works at

    expect((await list(DOCTOR)).status).toBe(403);
    expect((await add(DOCTOR, { clinicId: CLINIC_C })).status).toBe(403);
    expect((await remove(DOCTOR, CLINIC_A)).status).toBe(403);
    expect(await mappingRows(DOCTOR, CLINIC_C)).toBe(0);
    expect(await mappingRows(DOCTOR, CLINIC_A)).toBe(1);
  });
});

describe('PATCH /professionals/{id} — clinicId', () => {
  it('is refused for a clinic admin, who could otherwise map their professional to any clinic', async () => {
    await map(DOCTOR, CLINIC_A);
    auth.actor = { id: 'actor-2', role: 'CLINIC_ADMIN', practiceId: null };
    auth.clinicId = BigInt(CLINIC_A);

    const res = await PATCH(
      new NextRequest(`http://localhost/api/v1/professionals/${DOCTOR}`, {
        method: 'PATCH',
        body: JSON.stringify({ clinicId: CLINIC_C }),
      }),
      { params: { id: String(DOCTOR) } },
    );
    expect(res.status).toBe(403);
    expect(await mappingRows(DOCTOR, CLINIC_C)).toBe(0);
  });
});
