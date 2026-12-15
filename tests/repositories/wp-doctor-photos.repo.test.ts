/**
 * Photo URLs come from _wp_attached_file + the public uploads base, not wp_posts.guid:
 * the guid keeps the domain the file was uploaded on, and the site has moved since.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { prisma } from '@/lib/db';
import { assertTestDb } from '../billing/fixtures';
import { idBlock } from '../helpers/id-blocks';
import { findDoctorPhotoUrl, findDoctorPhotoUrls } from '@/repositories/wp/doctor-photos.repo';

const { BASE, END } = idBlock('repositories/wp-doctor-photos.repo.test.ts');
const WITH_PHOTO = BASE + 1;
const NO_PHOTO = BASE + 2;
const ZERO_PHOTO = BASE + 3;
const DANGLING = BASE + 4;
const TWO_ROWS = BASE + 5;
const ATTACHMENT = BASE + 100;
const OLD_ATTACHMENT = BASE + 101;
const NEW_ATTACHMENT = BASE + 102;

async function wipe() {
  await prisma.$executeRawUnsafe(`DELETE FROM wp_usermeta WHERE user_id >= ? AND user_id < ?`, BASE, END);
  await prisma.$executeRawUnsafe(`DELETE FROM wp_postmeta WHERE post_id >= ? AND post_id < ?`, BASE, END);
}

beforeAll(async () => {
  assertTestDb();
  vi.stubEnv('WORDPRESS_UPLOADS_URL', 'https://wp.test/wp-content/uploads/');
  await wipe();
  await prisma.$executeRawUnsafe(
    `INSERT INTO wp_usermeta (user_id, meta_key, meta_value) VALUES (?, 'doctor_profile_image', ?), (?, 'doctor_profile_image', '0'), (?, 'doctor_profile_image', ?)`,
    WITH_PHOTO, String(ATTACHMENT), ZERO_PHOTO, DANGLING, String(BASE + 999),
  );
  await prisma.$executeRawUnsafe(
    `INSERT INTO wp_postmeta (post_id, meta_key, meta_value) VALUES (?, '_wp_attached_file', 'kivicare-uploads/foto gisella.jpg')`,
    ATTACHMENT,
  );
  // Two meta rows for one user (older first): the newer one must win.
  await prisma.$executeRawUnsafe(
    `INSERT INTO wp_usermeta (user_id, meta_key, meta_value) VALUES (?, 'doctor_profile_image', ?)`,
    TWO_ROWS, String(OLD_ATTACHMENT),
  );
  await prisma.$executeRawUnsafe(
    `INSERT INTO wp_usermeta (user_id, meta_key, meta_value) VALUES (?, 'doctor_profile_image', ?)`,
    TWO_ROWS, String(NEW_ATTACHMENT),
  );
  await prisma.$executeRawUnsafe(
    `INSERT INTO wp_postmeta (post_id, meta_key, meta_value) VALUES (?, '_wp_attached_file', 'kivicare-uploads/old.jpg'), (?, '_wp_attached_file', 'kivicare-uploads/new.jpg')`,
    OLD_ATTACHMENT, NEW_ATTACHMENT,
  );
});

afterAll(async () => {
  await wipe();
  vi.unstubAllEnvs();
});

describe('findDoctorPhotoUrls', () => {
  it('builds the public URL from the attached file, encoding each path segment', async () => {
    const urls = await findDoctorPhotoUrls([BigInt(WITH_PHOTO), BigInt(NO_PHOTO), BigInt(ZERO_PHOTO), BigInt(DANGLING)]);
    expect(Object.fromEntries(urls)).toEqual({
      [String(WITH_PHOTO)]: 'https://wp.test/wp-content/uploads/kivicare-uploads/foto%20gisella.jpg',
    });
  });

  it('answers an empty map for no ids without querying', async () => {
    expect((await findDoctorPhotoUrls([])).size).toBe(0);
  });

  it('the newest meta row wins when a user has several', async () => {
    expect(await findDoctorPhotoUrl(BigInt(TWO_ROWS))).toBe('https://wp.test/wp-content/uploads/kivicare-uploads/new.jpg');
  });

  it('single lookup', async () => {
    expect(await findDoctorPhotoUrl(BigInt(NO_PHOTO))).toBeNull();
    expect(await findDoctorPhotoUrl(BigInt(WITH_PHOTO))).toMatch(/foto%20gisella\.jpg$/);
  });
});
