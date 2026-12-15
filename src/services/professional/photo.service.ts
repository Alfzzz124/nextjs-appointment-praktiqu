/**
 * Profile photo: stored as a WordPress attachment (plugin /media, context
 * `profile-photo`, images only), referenced by `doctor_profile_image`.
 */
import { uploadMedia } from '@/lib/wp-endpoint';
import { sniffMime, type AllowedMime } from '@/services/uploads/validate-upload';
import { updateDoctor } from '@/repositories/wp/doctors.write';
import { findDoctorPhotoUrl } from '@/repositories/wp/doctor-photos.repo';
import { professionalAudit } from '@/lib/audit';

export const PHOTO_MAX_BYTES = 2 * 1024 * 1024;
const PHOTO_MIMES: ReadonlySet<AllowedMime> = new Set<AllowedMime>(['image/jpeg', 'image/png', 'image/webp']);

const PHOTO_EXT: Partial<Record<AllowedMime, string>> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };

export type PhotoValidationError = { _tag: 'validation'; errors: { file: string[] } };

function invalid(message: string): PhotoValidationError {
  return { _tag: 'validation', errors: { file: [message] } };
}

export async function setProfessionalPhoto(
  id: number,
  file: { name: string; bytes: Uint8Array },
  actorId: string,
): Promise<{ photoUrl: string }> {
  if (file.bytes.length > PHOTO_MAX_BYTES) throw invalid('Ukuran foto maksimal 2 MB.');
  // Validate by magic bytes only: the client's filename and extension are untrusted.
  const mime = file.bytes.length > 0 ? sniffMime(file.bytes) : null;
  if (!mime || !PHOTO_MIMES.has(mime)) throw invalid('Foto harus JPG, PNG, atau WebP.');

  // Server-generated name: the filename becomes part of a public URL, so never forward the client's.
  const uploaded = await uploadMedia({
    filename: `profile-${id}-${Date.now()}.${PHOTO_EXT[mime]}`,
    contentType: mime,
    bytes: file.bytes,
    context: 'profile-photo',
  });
  await updateDoctor(id, { profileImageId: uploaded.mediaId });
  await professionalAudit('professional.updated', {
    professionalId: String(id),
    actorId,
    after: { fields: ['profileImageId'] },
  });

  return { photoUrl: (await findDoctorPhotoUrl(BigInt(id))) ?? uploaded.url };
}

export async function removeProfessionalPhoto(id: number, actorId: string): Promise<void> {
  await updateDoctor(id, { profileImageId: 0 });
  await professionalAudit('professional.updated', {
    professionalId: String(id),
    actorId,
    after: { fields: ['profileImageId'] },
  });
}
