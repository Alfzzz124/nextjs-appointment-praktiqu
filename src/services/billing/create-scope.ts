import { prisma } from '@/lib/db';
import { KcError } from '@/lib/kc-response';
import { patientInClinic } from '@/repositories/wp/patients.repo';
import type { KcActor } from '@/services/billing/kc-actor';
import { AccessDeniedError, canProfessionalAccessClient } from '@/services/client/access-control';

/**
 * Refuse to write a record about a client, or under a psychologist, the caller cannot reach.
 *
 * Follow-up chains, follow-ups and encounters take both ids from the request body, and their
 * author can then read the client's name and have PraktiQu email them. So a psychologist may
 * only name clients they have seen (BR-10.01, at any clinic: their `kc.clinicId` is just the
 * first one), and clinic staff only clients and psychologists of their own clinic. A super
 * admin is not bound. Callers file a psychologist's records under the psychologist, whatever
 * `doctorId` they send, so theirs is not checked here.
 *
 * A client who does not exist and one who is out of reach get the same answer; otherwise this
 * would tell any staff account who is a client of someone else.
 */
export async function assertCreateInScope(
  input: { patientId: number; doctorId?: number },
  kc: KcActor,
): Promise<void> {
  if (kc.actor.role === 'SUPER_ADMIN') return;

  if (kc.actor.role === 'PROFESSIONAL') {
    try {
      await canProfessionalAccessClient(kc.wpUserId, input.patientId);
    } catch (err) {
      if (err instanceof AccessDeniedError) throw new KcError('Patient not found', 404);
      throw err;
    }
    return;
  }

  if (kc.clinicId === null || !(await patientInClinic(BigInt(input.patientId), kc.clinicId))) {
    throw new KcError('Patient not found', 404);
  }
  if (input.doctorId !== undefined) {
    const mapping = await prisma.kcDoctorClinicMapping.findFirst({
      where: { doctorId: BigInt(input.doctorId), clinicId: kc.clinicId },
      select: { id: true },
    });
    if (!mapping) throw new KcError('Doctor not found', 404);
  }
}
