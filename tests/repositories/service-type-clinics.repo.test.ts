/**
 * Clinic-owned service types against the real test DB. The SQL here is raw (a LEFT JOIN
 * onto a hand-made table), so only a real MySQL can say it is right.
 *
 * Needs prisma/manual/2026-11-30-service-type-clinics.sql applied to the test DB.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { prisma } from '@/lib/db';
import { assertTestDb } from '../billing/fixtures';
import { idBlock } from '../helpers/id-blocks';
import {
  createClinicServiceType,
  findServiceTypeByLabelForClinic,
  findServiceTypeForClinic,
  listServiceTypesForClinics,
  serviceTypeValueTaken,
} from '@/repositories/wp/static-data.repo';

const { BASE, END } = idBlock('repositories/service-type-clinics.repo.test.ts');
const BUILT_IN = BASE + 1;
const MINE = BASE + 2;
const THEIRS = BASE + 3;
const RETIRED = BASE + 4;
const CLINIC = BASE + 100;
const OTHER_CLINIC = BASE + 101;
const TAG = `uji${BASE}`;
const ours = (rows: { id: bigint }[]) => rows.map((r) => Number(r.id)).filter((id) => id >= BASE && id < END);

async function wipe() {
  await prisma.$executeRawUnsafe(
    `DELETE FROM wp_kc_static_data
      WHERE (id >= ? AND id < ?)
         OR id IN (SELECT staticDataId FROM service_type_clinics WHERE clinicId >= ? AND clinicId < ?)`,
    BASE, END, BASE, END,
  );
  await prisma.$executeRawUnsafe(`DELETE FROM service_type_clinics WHERE clinicId >= ? AND clinicId < ?`, BASE, END);
}

beforeAll(async () => {
  assertTestDb();
  await wipe();
  for (const [id, label, status] of [
    [BUILT_IN, `Bawaan ${TAG}`, 1],
    [MINE, `Milik Saya ${TAG}`, 1],
    [THEIRS, `Milik Lain ${TAG}`, 1],
    [RETIRED, `Pensiun ${TAG}`, 0],
  ] as const) {
    await prisma.$executeRawUnsafe(
      `INSERT INTO wp_kc_static_data (id, type, label, value, parent_id, status, created_at)
       VALUES (?, 'service_type', ?, ?, NULL, ?, NOW())`,
      id, label, `${label.toLowerCase().replace(/ /g, '_')}`, status,
    );
  }
  await prisma.$executeRawUnsafe(
    `INSERT INTO service_type_clinics (staticDataId, clinicId, createdBy) VALUES (?, ?, 'uji'), (?, ?, 'uji')`,
    MINE, CLINIC, THEIRS, OTHER_CLINIC,
  );
});

afterAll(async () => {
  await wipe();
});

describe('listServiceTypesForClinics', () => {
  it('shows built-in types and the clinic\'s own, never another clinic\'s or an inactive one', async () => {
    const rows = await listServiceTypesForClinics([BigInt(CLINIC)]);
    expect(ours(rows).sort()).toEqual([BUILT_IN, MINE]);
    expect(rows.find((r) => Number(r.id) === MINE)?.clinicId).toBe(BigInt(CLINIC));
    expect(rows.find((r) => Number(r.id) === BUILT_IN)?.clinicId).toBeNull();
  });

  it('an empty clinic list means built-in only', async () => {
    expect(ours(await listServiceTypesForClinics([]))).toEqual([BUILT_IN]);
  });

  it("'all' shows every active type", async () => {
    expect(ours(await listServiceTypesForClinics('all')).sort()).toEqual([BUILT_IN, MINE, THEIRS]);
  });
});

describe('findServiceTypeForClinic', () => {
  it('finds built-in and own types, not another clinic\'s', async () => {
    expect((await findServiceTypeForClinic(BigInt(BUILT_IN), BigInt(CLINIC)))?.label).toBe(`Bawaan ${TAG}`);
    expect((await findServiceTypeForClinic(BigInt(MINE), BigInt(CLINIC)))?.clinicId).toBe(BigInt(CLINIC));
    expect(await findServiceTypeForClinic(BigInt(THEIRS), BigInt(CLINIC))).toBeNull();
    expect(await findServiceTypeForClinic(BigInt(RETIRED), BigInt(CLINIC))).toBeNull();
  });
});

describe('findServiceTypeByLabelForClinic', () => {
  it('matches ignoring case and surrounding spaces, within what the clinic may see', async () => {
    expect(Number((await findServiceTypeByLabelForClinic(`milik saya ${TAG}`, BigInt(CLINIC)))?.id)).toBe(MINE);
    expect(Number((await findServiceTypeByLabelForClinic(`BAWAAN ${TAG}`, BigInt(CLINIC)))?.id)).toBe(BUILT_IN);
    expect(await findServiceTypeByLabelForClinic(`Milik Lain ${TAG}`, BigInt(CLINIC))).toBeNull();
  });
});

describe('createClinicServiceType', () => {
  it('writes the KiviCare row and its owner together, visible to that clinic only', async () => {
    const value = `baru_${TAG}`;
    expect(await serviceTypeValueTaken(value)).toBe(false);

    const created = await createClinicServiceType({
      label: `Baru ${TAG}`,
      value,
      clinicId: BigInt(CLINIC),
      createdBy: 'uji-actor',
    });

    expect(created.id).toBeGreaterThan(0n);
    expect(await serviceTypeValueTaken(value)).toBe(true);
    const stored = await prisma.kcStaticData.findUnique({ where: { id: created.id } });
    expect(stored).toMatchObject({ type: 'service_type', label: `Baru ${TAG}`, value, status: 1n, parentId: null });

    const mine = await listServiceTypesForClinics([BigInt(CLINIC)]);
    expect(mine.some((r) => r.id === created.id && r.clinicId === BigInt(CLINIC))).toBe(true);
    const theirs = await listServiceTypesForClinics([BigInt(OTHER_CLINIC)]);
    expect(theirs.some((r) => r.id === created.id)).toBe(false);
  });
});
