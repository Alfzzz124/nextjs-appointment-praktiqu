/**
 * Bahasa email pasien, dari wp_usermeta `praktiqu_lang` (lihat lib/patient-language.ts).
 *
 * Dipakai pengirim email yang berjalan di latar (pengingat sesi, kabar approval).
 * Karena itu ia tidak pernah melempar: bacaan yang gagal — mis. batas koneksi MySQL
 * yang penuh — berarti email dalam bahasa Indonesia, bukan email yang tidak terkirim.
 */
import { prisma } from '@/lib/db';
import { PATIENT_LANGUAGE_META_KEY, toPatientLanguage, type PatientLanguage } from '@/lib/patient-language';

export async function findPatientLanguage(patientId: number): Promise<PatientLanguage> {
  if (!Number.isInteger(patientId) || patientId <= 0) return 'id';
  try {
    const rows = await prisma.$queryRawUnsafe<{ meta_value: string | null }[]>(
      'SELECT meta_value FROM wp_usermeta WHERE user_id = ? AND meta_key = ? ORDER BY umeta_id DESC LIMIT 1',
      patientId,
      PATIENT_LANGUAGE_META_KEY,
    );
    return toPatientLanguage(rows[0]?.meta_value);
  } catch (err) {
    console.error('[patient-language] read failed, falling back to Indonesian', { patientId, err });
    return 'id';
  }
}
