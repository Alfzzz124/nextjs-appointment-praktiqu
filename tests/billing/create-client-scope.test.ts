/**
 * Creating a follow-up chain, a follow-up or an encounter names a client, and its author can
 * then read and mail what they made: a chain returns the client's name, a reminder and a
 * closed encounter email the client. `patientId` used to be stored as sent, so any staff
 * token could name any client on the install.
 *
 * The rule is the one that already decides which clients the caller sees: a psychologist
 * those they have seen (BR-10.01, at any clinic), a clinic admin those of their clinic, a
 * super admin everyone.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { SignJWT } from 'jose';
import { NextRequest } from 'next/server';

// The plugin hop needs a live WordPress, so it is replaced with the same write done
// directly, as in encounter.service.test.ts.
vi.mock('@/repositories/wp/encounters.write', async (importOriginal) => {
  const { prisma } = await import('@/lib/db');
  return {
    ...(await importOriginal<typeof import('@/repositories/wp/encounters.write')>()),
    createEncounter: vi.fn(async (input: Record<string, any>) => {
      const created = await prisma.kcPatientEncounter.create({
        data: {
          patientId: BigInt(input.patientId),
          clinicId: BigInt(input.clinicId),
          doctorId: BigInt(input.doctorId),
          appointmentId: input.appointmentId ? BigInt(input.appointmentId) : null,
          encounterDate: new Date(),
          status: 1,
          addedBy: BigInt(input.addedBy),
          createdAt: new Date(),
        },
        select: { id: true },
      });
      return { id: Number(created.id) };
    }),
  };
});

import { prisma } from '@/lib/db';
import { KcError } from '@/lib/kc-response';
import type { KcActor } from '@/services/billing/kc-actor';
import { createChain, createFollowup } from '@/services/billing/followup.service';
import { createEncounter } from '@/services/billing/encounter.service';
import { runImport } from '@/services/billing/import/engine';
import { POST as chainPOST } from '@/app/api/v1/followup-chains/route';
import { POST as followupPOST } from '@/app/api/v1/followups/route';
import { POST as encounterPOST } from '@/app/api/v1/encounters/route';
import {
  assertTestDb, cleanup, useIdBlock, seedAppointment, seedDoctorClinicMapping,
  seedEncounter, seedFollowup, seedFollowupChain, seedPatientClinicMapping,
} from './fixtures';

const { BASE } = useIdBlock('billing/create-client-scope.test.ts');

const CLINIC_1 = BASE + 1, CLINIC_2 = BASE + 2;
const DOC_A = BASE + 10; // works at both clinics
const DOC_B = BASE + 11; // clinic 1
const DOC_C = BASE + 12; // clinic 2
const ADMIN_1 = BASE + 15;

const PAT_A = BASE + 20; // A's client at clinic 1, who also sees B there
const PAT_B = BASE + 21; // B's client at clinic 1, never seen by A
const PAT_A2 = BASE + 22; // A's client at clinic 2 only
const PAT_CANCELLED = BASE + 23; // clinic 1; their only appointment with A was cancelled
const PAT_C = BASE + 24; // C's client at clinic 2, unknown to clinic 1
const NOBODY = BASE + 29; // no such client

// Every client has a chain of clinic 1 / psychologist A, including those the missing check
// would have let A plant. The follow-up tests then get past the chain check and show what
// the client check does on its own.
const CHAINED = [PAT_A, PAT_B, PAT_A2, PAT_CANCELLED, PAT_C, NOBODY];
const chainOf = (patientId: number) => BASE + 100 + CHAINED.indexOf(patientId);

const APPT_A = BASE + 200, APPT_A_COLLEAGUE = BASE + 201, APPT_A_CLINIC_2 = BASE + 202;
const APPT_A2 = BASE + 203;

const kc = (role: string, wpUserId: number, clinicId: number | null) =>
  ({ actor: { id: 'x', role, practiceId: null }, wpUserId: BigInt(wpUserId), clinicId: clinicId === null ? null : BigInt(clinicId) }) as KcActor;

const psychologistA = kc('PROFESSIONAL', DOC_A, CLINIC_1); // resolves to their first clinic only
const admin1 = kc('CLINIC_ADMIN', ADMIN_1, CLINIC_1);
const superAdmin = kc('SUPER_ADMIN', BASE + 16, null);

const FOLLOWUP = { reason: 'Kontrol', priority: 'routine', suggestedDate: '2026-07-10 09:00:00', suggestedDeadline: '2026-07-20 09:00:00' };
const PATIENT_REFUSED = { message: 'Patient not found', httpStatus: 404 };

type Extra = { doctorId?: number; clinicId?: number };
type Create = (patientId: number, actor: KcActor, extra?: Extra) => Promise<{ id: number }>;
const CREATE: Array<[string, Create]> = [
  ['createChain', (patientId, actor, extra) => createChain({ patientId, ...extra }, actor)],
  ['createFollowup', (patientId, actor, extra) => createFollowup({ chainId: chainOf(patientId), patientId, ...FOLLOWUP, ...extra }, actor)],
  ['createEncounter', (patientId, actor, extra) => createEncounter({ patientId, ...extra }, actor)],
];

/** Chains, follow-ups and encounters naming anyone in this suite's block. */
async function rowsWritten(): Promise<number> {
  let n = 0;
  for (const table of ['wp_kc_followup_chains', 'wp_kc_followups', 'wp_kc_patient_encounters']) {
    const rows = await prisma.$queryRawUnsafe<any[]>(
      `SELECT COUNT(*) AS n FROM ${table} WHERE patient_id >= ? AND patient_id < ?`, BASE, BASE + 1000,
    );
    n += Number(rows[0].n);
  }
  return n;
}

/** What the caller is told when `run` is refused, having checked that nothing was written. */
async function refusal(run: () => Promise<unknown>): Promise<{ message: string; httpStatus: number }> {
  const before = await rowsWritten();
  const err = await run().then(() => null, (e: unknown) => e);
  expect(err, 'the request was accepted').toBeInstanceOf(KcError);
  expect(await rowsWritten(), 'refused, but a row was written').toBe(before);
  const { message, httpStatus } = err as KcError;
  return { message, httpStatus };
}

beforeAll(async () => {
  assertTestDb();
  await cleanup();

  // A's clinic 1 mapping comes first, so that is the clinic resolveKcActor gives them.
  await seedDoctorClinicMapping({ id: BASE + 50, doctorId: DOC_A, clinicId: CLINIC_1 });
  await seedDoctorClinicMapping({ id: BASE + 51, doctorId: DOC_A, clinicId: CLINIC_2 });
  await seedDoctorClinicMapping({ id: BASE + 52, doctorId: DOC_B, clinicId: CLINIC_1 });
  await seedDoctorClinicMapping({ id: BASE + 53, doctorId: DOC_C, clinicId: CLINIC_2 });

  await seedPatientClinicMapping({ id: BASE + 60, patientId: PAT_A, clinicId: CLINIC_1 });
  await seedPatientClinicMapping({ id: BASE + 61, patientId: PAT_B, clinicId: CLINIC_1 });
  await seedPatientClinicMapping({ id: BASE + 62, patientId: PAT_A2, clinicId: CLINIC_2 });
  await seedPatientClinicMapping({ id: BASE + 63, patientId: PAT_CANCELLED, clinicId: CLINIC_1 });
  await seedPatientClinicMapping({ id: BASE + 64, patientId: PAT_C, clinicId: CLINIC_2 });

  await seedAppointment({ id: APPT_A, clinicId: CLINIC_1, doctorId: DOC_A, patientId: PAT_A, status: 1 });
  await seedAppointment({ id: APPT_A_COLLEAGUE, clinicId: CLINIC_1, doctorId: DOC_B, patientId: PAT_A, status: 1 });
  await seedAppointment({ id: APPT_A_CLINIC_2, clinicId: CLINIC_2, doctorId: DOC_A, patientId: PAT_A, status: 1 });
  await seedAppointment({ id: APPT_A2, clinicId: CLINIC_2, doctorId: DOC_A, patientId: PAT_A2, status: 3 });
  await seedAppointment({ id: BASE + 204, clinicId: CLINIC_1, doctorId: DOC_B, patientId: PAT_B, status: 3 });
  await seedAppointment({ id: BASE + 205, clinicId: CLINIC_1, doctorId: DOC_A, patientId: PAT_CANCELLED, status: 0 });
  await seedAppointment({ id: BASE + 206, clinicId: CLINIC_2, doctorId: DOC_C, patientId: PAT_C, status: 1 });

  for (const patientId of CHAINED) {
    await seedFollowupChain({ id: chainOf(patientId), clinicId: CLINIC_1, doctorId: DOC_A, patientId });
  }
});
afterAll(cleanup);

describe.each(CREATE)('%s: the client named in the request', (_name, create) => {
  it('refuses a psychologist naming a colleague\'s client', async () => {
    expect(await refusal(() => create(PAT_B, psychologistA))).toEqual(PATIENT_REFUSED);
  });

  it('gives the same answer for a client who does not exist', async () => {
    expect(await refusal(() => create(NOBODY, psychologistA))).toEqual(PATIENT_REFUSED);
    expect(await refusal(() => create(NOBODY, admin1))).toEqual(PATIENT_REFUSED);
  });

  it('does not count a cancelled appointment as having seen the client', async () => {
    expect(await refusal(() => create(PAT_CANCELLED, psychologistA))).toEqual(PATIENT_REFUSED);
  });

  it('lets a psychologist name their own client', async () => {
    expect((await create(PAT_A, psychologistA)).id).toBeGreaterThan(0);
  });

  it('lets a psychologist name their client of a second clinic', async () => {
    expect((await create(PAT_A2, psychologistA)).id).toBeGreaterThan(0);
  });

  it('refuses a clinic admin naming a client of another clinic', async () => {
    expect(await refusal(() => create(PAT_C, admin1, { doctorId: DOC_A }))).toEqual(PATIENT_REFUSED);
  });

  it('refuses an admin who has no clinic, whichever clinic they send', async () => {
    const nowhere = kc('CLINIC_ADMIN', ADMIN_1, null);
    expect(await refusal(() => create(PAT_A, nowhere, { clinicId: CLINIC_1, doctorId: DOC_A }))).toEqual(PATIENT_REFUSED);
  });

  it('lets a clinic admin name any client of their clinic', async () => {
    expect((await create(PAT_B, admin1, { doctorId: DOC_B })).id).toBeGreaterThan(0);
  });

  it('refuses a clinic admin filing it under a psychologist of another clinic', async () => {
    const outside = await refusal(() => create(PAT_A, admin1, { doctorId: DOC_C }));
    expect(outside).toEqual({ message: 'Doctor not found', httpStatus: 404 });
    expect(await refusal(() => create(PAT_A, admin1, { doctorId: NOBODY }))).toEqual(outside);
  });

  it('does not bind a super admin', async () => {
    expect((await create(PAT_C, superAdmin, { clinicId: CLINIC_1, doctorId: DOC_A })).id).toBeGreaterThan(0);
  });
});

describe('createFollowup: the client is the one the chain is about', () => {
  // Both clients are within the caller's reach each time; only the chain tells them apart.
  it.each([
    ['a psychologist', psychologistA, PAT_A2],
    ['a clinic admin', admin1, PAT_B],
    ['a super admin', superAdmin, PAT_B],
  ])('refuses %s adding another client to it', async (_who, actor, patientId) => {
    const run = () => createFollowup({ chainId: chainOf(PAT_A), patientId, clinicId: CLINIC_1, ...FOLLOWUP }, actor);
    expect(await refusal(run)).toEqual(PATIENT_REFUSED);
  });
});

describe('createFollowup: the encounter and the parent it refers to', () => {
  // The same rows in each table, so both references are held to the same rule.
  const MINE = 0, OTHER_CLIENT = 1, COLLEAGUE = 2, CLINIC_2_ROW = 3, MISSING = 9;
  const ROWS = [
    { n: MINE, clinicId: CLINIC_1, doctorId: DOC_A, patientId: PAT_A },
    { n: OTHER_CLIENT, clinicId: CLINIC_1, doctorId: DOC_A, patientId: PAT_A2 },
    { n: COLLEAGUE, clinicId: CLINIC_1, doctorId: DOC_B, patientId: PAT_A },
    { n: CLINIC_2_ROW, clinicId: CLINIC_2, doctorId: DOC_A, patientId: PAT_A },
  ];
  beforeAll(async () => {
    for (const { n, ...row } of ROWS) {
      await seedEncounter({ id: BASE + 300 + n, ...row });
      await seedFollowup({ id: BASE + 400 + n, chainId: chainOf(PAT_A), ...row });
    }
  });

  describe.each([
    ['encounterId', BASE + 300, 'encounter_id', { message: 'Encounter not found', httpStatus: 404 }],
    ['parentFollowupId', BASE + 400, 'parent_followup_id', { message: 'Followup not found', httpStatus: 404 }],
  ] as const)('%s', (field, first, column, refused) => {
    const refer = (id: number, actor: KcActor) =>
      createFollowup({ chainId: chainOf(PAT_A), patientId: PAT_A, clinicId: CLINIC_1, ...FOLLOWUP, [field]: id }, actor);
    const add = (n: number, actor: KcActor) => refer(first + n, actor);

    it('is refused when it is about another client, even one of the psychologist\'s own', async () => {
      expect(await refusal(() => add(OTHER_CLIENT, psychologistA))).toEqual(refused);
      expect(await refusal(() => add(OTHER_CLIENT, superAdmin))).toEqual(refused);
    });

    it('is refused when a colleague wrote it, though the client is the same', async () => {
      expect(await refusal(() => add(COLLEAGUE, psychologistA))).toEqual(refused);
    });

    it('is refused to a clinic admin when it belongs to another clinic', async () => {
      expect(await refusal(() => add(CLINIC_2_ROW, admin1))).toEqual(refused);
    });

    it('gives the same answer when it does not exist', async () => {
      expect(await refusal(() => add(MISSING, psychologistA))).toEqual(refused);
    });

    it('is stored when it is the same client\'s and within reach', async () => {
      const { id } = await add(MINE, psychologistA);
      const rows = await prisma.$queryRawUnsafe<any[]>(`SELECT ${column} AS ref FROM wp_kc_followups WHERE id = ?`, id);
      expect(Number(rows[0].ref)).toBe(first + MINE);
    });

    // A JSON null reaches the service as 0 (z.coerce).
    it('takes 0 as nothing referred to', async () => {
      expect((await refer(0, psychologistA)).id).toBeGreaterThan(0);
    });
  });
});

describe('createEncounter: the appointment it documents', () => {
  const REFUSED = { message: 'Appointment not found', httpStatus: 404 };

  it('refuses an appointment of another client, even one of the psychologist\'s own', async () => {
    expect(await refusal(() => createEncounter({ patientId: PAT_A, appointmentId: APPT_A2 }, psychologistA))).toEqual(REFUSED);
  });

  it.each([
    ['a psychologist', psychologistA],
    ['a clinic admin', admin1],
    ['a super admin', superAdmin],
  ])('refuses %s the client\'s appointment with another psychologist', async (_who, actor) => {
    const run = () => createEncounter({ patientId: PAT_A, clinicId: CLINIC_1, doctorId: DOC_A, appointmentId: APPT_A_COLLEAGUE }, actor);
    expect(await refusal(run)).toEqual(REFUSED);
  });

  it('gives the same answer when the appointment does not exist', async () => {
    expect(await refusal(() => createEncounter({ patientId: PAT_A, appointmentId: BASE + 299 }, psychologistA))).toEqual(REFUSED);
  });

  it('refuses a mismatch from a super admin too', async () => {
    const run = () => createEncounter({ patientId: PAT_A, clinicId: CLINIC_1, doctorId: DOC_A, appointmentId: APPT_A2 }, superAdmin);
    expect(await refusal(run)).toEqual(REFUSED);
  });

  // Otherwise the admin of clinic 1 owns the record of a session held at clinic 2.
  it('refuses a clinic admin when the session was held at another clinic', async () => {
    const run = () => createEncounter({ patientId: PAT_A, doctorId: DOC_A, appointmentId: APPT_A_CLINIC_2 }, admin1);
    expect(await refusal(run)).toEqual(REFUSED);
  });

  it.each([
    ['a psychologist', psychologistA, { patientId: PAT_A, appointmentId: APPT_A }],
    ['a psychologist, for a session at their second clinic', psychologistA, { patientId: PAT_A2, appointmentId: APPT_A2 }],
    ['a clinic admin', admin1, { patientId: PAT_A, doctorId: DOC_A, appointmentId: APPT_A }],
  ])('accepts the client\'s own appointment from %s', async (_who, actor, input) => {
    const { id } = await createEncounter(input, actor);
    const row = await prisma.kcPatientEncounter.findUnique({ where: { id: BigInt(id) }, select: { appointmentId: true } });
    expect(Number(row?.appointmentId)).toBe(input.appointmentId);
  });

  // `"appointmentId": null` reaches the service as 0 (z.coerce), which KiviCare also stores
  // for "no appointment".
  it('takes 0 as no appointment', async () => {
    expect((await createEncounter({ patientId: PAT_A, appointmentId: 0 }, psychologistA)).id).toBeGreaterThan(0);
  });
});

describe('importing encounters', () => {
  it('fails the row naming another clinic\'s client and imports the rest', async () => {
    const row = { clinic_id: CLINIC_1, doctor_id: DOC_A, patient_id: PAT_A };
    const res = await runImport('encounters', [row, { ...row, patient_id: PAT_C }], { conflictStrategy: 'error', dryRun: false }, admin1);
    expect(res).toMatchObject({ imported: 1, failed: 1, errors: [{ row: 2, message: 'Patient not found' }] });
  });
});

describe('through the routes', () => {
  const SECRET = new TextEncoder().encode(process.env.AUTH_SECRET ?? 'dev-secret-change-me');
  const SUB = `test-prof-${DOC_A}`;
  const ROUTES = [
    ['followup-chains', chainPOST, (patientId: number) => ({ patientId })],
    ['followups', followupPOST, (patientId: number) => ({ chainId: chainOf(patientId), patientId, ...FOLLOWUP })],
    ['encounters', encounterPOST, (patientId: number) => ({ patientId })],
  ] as const;

  beforeAll(async () => {
    await prisma.user.create({
      data: {
        id: SUB, email: `${SUB}@test.local`, username: SUB, firstName: 'P', lastName: 'A',
        displayName: 'Psychologist A', role: 'PROFESSIONAL', wpUserId: BigInt(DOC_A), status: 1,
      },
    });
  });

  it.each(ROUTES)('POST /%s: a psychologist cannot tell a colleague\'s client from nobody', async (path, post, bodyFor) => {
    const jwt = await new SignJWT({ role: 'PROFESSIONAL' })
      .setProtectedHeader({ alg: 'HS256' }).setSubject(SUB).setExpirationTime('1h').sign(SECRET);
    const send = async (patientId: number) => {
      const res = await post(new NextRequest(`http://localhost/api/v1/${path}`, {
        method: 'POST',
        headers: { authorization: `Bearer ${jwt}`, 'content-type': 'application/json' },
        body: JSON.stringify(bodyFor(patientId)),
      }), { params: {} } as any);
      return { status: res.status, body: await res.json() };
    };

    const refused = { status: 404, body: { status: false, message: 'Patient not found', data: null } };
    expect(await send(PAT_B)).toEqual(refused);
    expect(await send(NOBODY)).toEqual(refused);
    expect(await send(PAT_A)).toMatchObject({ status: 200, body: { status: true, data: { id: expect.any(Number) } } });
  });
});
