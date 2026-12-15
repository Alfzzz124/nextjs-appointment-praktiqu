/**
 * A doctor's profile photo: `wp_usermeta.doctor_profile_image` holds an attachment id,
 * and the file path relative to the uploads folder is that attachment's
 * `_wp_attached_file`. The URL is built from the public uploads base rather than read
 * from `wp_posts.guid`, which keeps whatever domain the file was uploaded on.
 */
import { prisma } from '@/lib/db';

export const DOCTOR_PHOTO_META_KEY = 'doctor_profile_image';

/** `WORDPRESS_UPLOADS_URL` when set, else `${WORDPRESS_URL}/wp-content/uploads`. No trailing slash. */
export function wpUploadsBaseUrl(): string {
  const explicit = process.env.WORDPRESS_UPLOADS_URL?.trim();
  if (explicit) return explicit.replace(/\/+$/, '');
  const wp = (process.env.WORDPRESS_URL ?? 'http://localhost:9001').trim().replace(/\/+$/, '');
  return `${wp}/wp-content/uploads`;
}

export async function findDoctorPhotoUrls(doctorIds: bigint[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (doctorIds.length === 0) return out;

  const rows = await prisma.$queryRawUnsafe<Array<{ user_id: bigint | number; file: string | null }>>(
    `SELECT um.user_id, pm.meta_value AS file
       FROM wp_usermeta AS um
       JOIN wp_postmeta AS pm
         ON pm.post_id = CAST(um.meta_value AS UNSIGNED)
        AND pm.meta_key = '_wp_attached_file'
      WHERE um.meta_key = ?
        AND um.meta_value NOT IN ('', '0')
        AND um.user_id IN (${doctorIds.map(() => '?').join(',')})
      ORDER BY um.umeta_id, pm.meta_id`, // newest row last, so it wins in the loop below
    DOCTOR_PHOTO_META_KEY,
    ...doctorIds,
  );

  const base = wpUploadsBaseUrl();
  for (const row of rows) {
    const file = (row.file ?? '').trim().replace(/^\/+/, '');
    if (file === '') continue;
    out.set(String(row.user_id), `${base}/${file.split('/').map(encodeURIComponent).join('/')}`);
  }
  return out;
}

export async function findDoctorPhotoUrl(doctorId: bigint): Promise<string | null> {
  return (await findDoctorPhotoUrls([doctorId])).get(String(doctorId)) ?? null;
}
