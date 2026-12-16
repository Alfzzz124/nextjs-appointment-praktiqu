/**
 * Specialization lookup and insert against the real test DB: the SQL filters on type
 * and status, and matches labels ignoring case and surrounding spaces.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { prisma } from '@/lib/db';
import { assertTestDb } from '../billing/fixtures';
import { idBlock } from '../helpers/id-blocks';
import {
  createSpecialization,
  findInactiveSpecializationByLabel,
  reactivateSpecialization,
  findActiveSpecializationByLabel,
  listSpecializations,
} from '@/repositories/wp/static-data.repo';

const { BASE, END } = idBlock('repositories/wp-specializations.repo.test.ts');
const ACTIVE = BASE + 1;
const RETIRED = BASE + 2;
const OTHER_TYPE = BASE + 3;
const TAG = `uji${BASE}`;

async function wipe() {
  // Seeded rows sit in the block; rows the code inserts get AUTO_INCREMENT ids above
  // every block, so they are found by the tag in their label.
  await prisma.$executeRawUnsafe(
    `DELETE FROM wp_kc_static_data WHERE (id >= ? AND id < ?) OR label LIKE ?`,
    BASE, END, `%${TAG}%`,
  );
}

beforeAll(async () => {
  assertTestDb();
  await wipe();
  for (const [id, type, label, status] of [
    [ACTIVE, 'specialization', `Psikolog Forensik ${TAG}`, 1],
    [RETIRED, 'specialization', `Psikolog Lama ${TAG}`, 0],
    [OTHER_TYPE, 'blood_group', `Golongan ${TAG}`, 1],
  ] as const) {
    await prisma.$executeRawUnsafe(
      `INSERT INTO wp_kc_static_data (id, type, label, value, parent_id, status, created_at) VALUES (?, ?, ?, ?, NULL, ?, NOW())`,
      id, type, label, label.toLowerCase().replace(/ /g, '_'), status,
    );
  }
});

afterAll(wipe);

describe('findActiveSpecializationByLabel', () => {
  it('matches ignoring case and surrounding spaces', async () => {
    const row = await findActiveSpecializationByLabel(`  psikolog FORENSIK ${TAG.toUpperCase()} `);
    expect(row).toEqual({ id: BigInt(ACTIVE), label: `Psikolog Forensik ${TAG}` });
  });

  it('ignores inactive rows and other types', async () => {
    expect(await findActiveSpecializationByLabel(`Psikolog Lama ${TAG}`)).toBeNull();
    expect(await findActiveSpecializationByLabel(`Golongan ${TAG}`)).toBeNull();
  });
});

describe('createSpecialization', () => {
  it('inserts an active specialization the list and the lookup then find', async () => {
    const created = await createSpecialization(`Psikolog Baru ${TAG}`, `psikolog_baru_${TAG}`);
    expect(created.label).toBe(`Psikolog Baru ${TAG}`);

    const rows = await prisma.$queryRawUnsafe<Array<{ type: string; value: string; status: bigint }>>(
      `SELECT type, value, status FROM wp_kc_static_data WHERE id = ?`, created.id,
    );
    expect(rows).toEqual([{ type: 'specialization', value: `psikolog_baru_${TAG}`, status: 1n }]);
    expect((await findActiveSpecializationByLabel(`psikolog baru ${TAG}`))?.id).toBe(created.id);
    expect((await listSpecializations()).some((s) => s.id === created.id)).toBe(true);
  });
});

describe('inactive rows', () => {
  it('finds a retired row by label and reactivates it', async () => {
    const row = await findInactiveSpecializationByLabel(` psikolog LAMA ${TAG.toUpperCase()}`);
    expect(row).toEqual({ id: BigInt(RETIRED), label: `Psikolog Lama ${TAG}` });
    await reactivateSpecialization(row!.id);
    expect((await findActiveSpecializationByLabel(`Psikolog Lama ${TAG}`))?.id).toBe(BigInt(RETIRED));
    expect(await findInactiveSpecializationByLabel(`Psikolog Lama ${TAG}`)).toBeNull();
  });
});

describe('createSpecialization value collisions', () => {
  it('gives distinct values to labels that slug the same, and to a repeated fallback', async () => {
    const valueOf = async (id: bigint) =>
      (await prisma.$queryRawUnsafe<Array<{ value: string }>>(`SELECT value FROM wp_kc_static_data WHERE id = ?`, id))[0].value;
    const base = `kembar_${TAG}`;
    const a = await createSpecialization(`Kembar & Satu ${TAG}`, base);
    const b = await createSpecialization(`Kembar Satu ${TAG}`, base);
    const c = await createSpecialization(`Kembar Tiga ${TAG}`, base);
    expect(await valueOf(a.id)).toBe(base);
    expect(await valueOf(b.id)).toBe(`${base}_2`);
    expect(await valueOf(c.id)).toBe(`${base}_3`);
  });

  it('a fallback value already in use does not collide', async () => {
    const a = await createSpecialization(`Ψψ satu ${TAG}`, 'spesialisasi');
    const b = await createSpecialization(`Ψψ dua ${TAG}`, 'spesialisasi');
    const rows = await prisma.$queryRawUnsafe<Array<{ value: string }>>(
      `SELECT value FROM wp_kc_static_data WHERE id IN (?, ?)`, a.id, b.id,
    );
    expect(rows[0].value).not.toBe(rows[1].value);
    expect(rows.every((r) => r.value.startsWith('spesialisasi'))).toBe(true);
  });
});
