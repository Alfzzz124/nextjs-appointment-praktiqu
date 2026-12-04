/**
 * Which clinics a psychologist works at — `wp_kc_doctor_clinic_mappings`.
 *
 * KiviCare edits this table with a plain DELETE + INSERT and fires no hook for it
 * (DoctorController.php:1627-1633), so writing it here directly is what KiviCare itself
 * does; no plugin round trip is needed.
 *
 * Removing a clinic removes the mapping and nothing else, by decision (2026-12-03): the
 * psychologist's schedule, services and upcoming appointments at that clinic stay. The
 * counts `listProfessionalClinics` reports are there so the UI can say so before the
 * admin confirms.
 *
 * The table has no unique constraint and KiviCare fills `created_at` with zero-dates,
 * so: adding is guarded by NOT EXISTS, removing deletes every twin, and no query here
 * ever selects `created_at`.
 */

import { prisma } from '@/lib/db';
import { professionalAudit } from '@/lib/audit';
import { listDoctorClinicIds } from '@/repositories/wp/doctors.repo';

export type ProfessionalClinic = {
  id: number;
  name: string;
  /** BOOKED, PENDING or CHECK_IN appointments from today on, at this clinic. */
  upcomingAppointments: number;
  /** Weekdays with at least one schedule row at this clinic. */
  scheduleDays: number;
  /** Distinct active services offered at this clinic. */
  services: number;
};

export type ProfessionalClinicsError =
  | { _tag: 'clinic_not_found' }
  | { _tag: 'clinic_not_mapped' };

export function isProfessionalClinicsError(err: unknown): err is ProfessionalClinicsError {
  return (
    typeof err === 'object' &&
    err !== null &&
    '_tag' in err &&
    ((err as { _tag: unknown })._tag === 'clinic_not_found' ||
      (err as { _tag: unknown })._tag === 'clinic_not_mapped')
  );
}

/** BOOKED, PENDING, CHECK_IN — the statuses that hold a slot (KCAppointment.php:493). */
const ACTIVE_APPOINTMENT_STATUSES = [1, 2, 4];

type CountRow = { clinicId: bigint | number; n: bigint | number };

async function countByClinic(sql: string, args: unknown[]): Promise<Map<number, number>> {
  const rows = await prisma.$queryRawUnsafe<CountRow[]>(sql, ...args);
  return new Map(rows.map((r) => [Number(r.clinicId), Number(r.n)]));
}

/** The psychologist's clinics, lowest id first, each with what still ties them there. */
export async function listProfessionalClinics(doctorId: number): Promise<ProfessionalClinic[]> {
  const clinicIds = await listDoctorClinicIds(BigInt(doctorId));
  if (clinicIds.length === 0) return [];

  const inList = clinicIds.map(() => '?').join(',');
  const [clinics, appointments, schedule, services] = await Promise.all([
    prisma.kcClinic.findMany({ where: { id: { in: clinicIds } }, select: { id: true, name: true } }),
    countByClinic(
      `SELECT clinic_id AS clinicId, COUNT(*) AS n
         FROM wp_kc_appointments
        WHERE doctor_id = ? AND clinic_id IN (${inList})
          AND status IN (${ACTIVE_APPOINTMENT_STATUSES.join(',')})
          AND appointment_start_date >= CURDATE()
        GROUP BY clinic_id`,
      [doctorId, ...clinicIds],
    ),
    countByClinic(
      `SELECT clinic_id AS clinicId, COUNT(DISTINCT day) AS n
         FROM wp_kc_clinic_sessions
        WHERE doctor_id = ? AND clinic_id IN (${inList})
        GROUP BY clinic_id`,
      [doctorId, ...clinicIds],
    ),
    countByClinic(
      `SELECT clinic_id AS clinicId, COUNT(DISTINCT service_id) AS n
         FROM wp_kc_service_doctor_mapping
        WHERE doctor_id = ? AND clinic_id IN (${inList}) AND status = 1
        GROUP BY clinic_id`,
      [doctorId, ...clinicIds],
    ),
  ]);

  const names = new Map(clinics.map((c) => [Number(c.id), c.name?.trim() || '']));
  return clinicIds.map((raw) => {
    const id = Number(raw);
    return {
      id,
      // A mapping can outlive its clinic row; say so rather than hide the mapping.
      name: names.get(id) || `Klinik #${id}`,
      upcomingAppointments: appointments.get(id) ?? 0,
      scheduleDays: schedule.get(id) ?? 0,
      services: services.get(id) ?? 0,
    };
  });
}

/**
 * Map the psychologist to the clinic. Idempotent: answers `added: false` when the
 * pairing already exists, and never inserts a twin.
 */
export async function addProfessionalClinic(
  doctorId: number,
  clinicId: number,
  actorId: string,
): Promise<{ added: boolean }> {
  const clinic = await prisma.kcClinic.findUnique({ where: { id: BigInt(clinicId) }, select: { id: true } });
  if (!clinic) throw { _tag: 'clinic_not_found' } satisfies ProfessionalClinicsError;

  const inserted = await prisma.$executeRawUnsafe(
    `INSERT INTO wp_kc_doctor_clinic_mappings (doctor_id, clinic_id, created_at)
     SELECT ?, ?, NOW() FROM DUAL
      WHERE NOT EXISTS (
        SELECT 1 FROM wp_kc_doctor_clinic_mappings WHERE doctor_id = ? AND clinic_id = ?)`,
    doctorId,
    clinicId,
    doctorId,
    clinicId,
  );
  const added = inserted > 0;

  if (added) {
    await professionalAudit('professional.clinic_added', {
      professionalId: String(doctorId),
      actorId,
      after: { clinicId },
    });
  }
  return { added };
}

/**
 * Unmap the psychologist from the clinic — every twin row of the pairing — and drop a
 * manual owner mark there with it: ownership is a property of working at the clinic,
 * and a mark left behind would silently make them owner again on re-adding.
 *
 * Schedule, services and appointments at the clinic are left as they are.
 */
export async function removeProfessionalClinic(
  doctorId: number,
  clinicId: number,
  actorId: string,
): Promise<void> {
  const removed = await prisma.$transaction(async (tx) => {
    const n = await tx.$executeRawUnsafe(
      `DELETE FROM wp_kc_doctor_clinic_mappings WHERE doctor_id = ? AND clinic_id = ?`,
      doctorId,
      clinicId,
    );
    if (n > 0) {
      await tx.clinicOwner.deleteMany({
        where: { clinicId: BigInt(clinicId), doctorWpUserId: BigInt(doctorId) },
      });
    }
    return n;
  });
  if (removed === 0) throw { _tag: 'clinic_not_mapped' } satisfies ProfessionalClinicsError;

  await professionalAudit('professional.clinic_removed', {
    professionalId: String(doctorId),
    actorId,
    before: { clinicId },
  });
}
