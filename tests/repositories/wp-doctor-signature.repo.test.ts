/**
 * findDoctorSignature against the real test DB. wp_usermeta has no unique key and a
 * re-save can leave two rows, so the newest wins; a blank value reads as null.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { prisma } from '@/lib/db';
import { assertTestDb } from '../billing/fixtures';
import { idBlock } from '../helpers/id-blocks';
import { findDoctorSignature } from '@/repositories/wp/doctors.repo';

const { BASE, END } = idBlock('repositories/wp-doctor-signature.repo.test.ts');
const SIGNED = BASE + 1;
const BLANK = BASE + 2;
const NONE = BASE + 3;

async function wipe() {
  await prisma.$executeRawUnsafe(`DELETE FROM wp_usermeta WHERE user_id >= ? AND user_id < ?`, BASE, END);
}

beforeAll(async () => {
  assertTestDb();
  await wipe();
  await prisma.$executeRawUnsafe(
    `INSERT INTO wp_usermeta (user_id, meta_key, meta_value) VALUES
       (?, 'doctor_signature', 'data:image/png;base64,TUFOQQ=='),
       (?, 'doctor_signature', 'data:image/png;base64,QkFSVQ=='),
       (?, 'doctor_signature', '')`,
    SIGNED, SIGNED, BLANK,
  );
});

afterAll(wipe);

describe('findDoctorSignature', () => {
  it('reads the newest row', async () => {
    expect(await findDoctorSignature(BigInt(SIGNED))).toBe('data:image/png;base64,QkFSVQ==');
  });

  it('blank or missing is null', async () => {
    expect(await findDoctorSignature(BigInt(BLANK))).toBeNull();
    expect(await findDoctorSignature(BigInt(NONE))).toBeNull();
  });
});
