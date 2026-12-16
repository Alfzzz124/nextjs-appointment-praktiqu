/**
 * A super admin types a specialty that is not in KiviCare's list and presses Enter
 * (spec 2026-12-16 section 4). An active one with the same label (any case) is reused;
 * otherwise a new `wp_kc_static_data` row is inserted.
 */
import { audit } from '@/lib/logging';
import {
  createSpecialization,
  findActiveSpecializationByLabel,
  findInactiveSpecializationByLabel,
  reactivateSpecialization,
} from '@/repositories/wp/static-data.repo';

const LABEL_MIN = 2;
const LABEL_MAX = 60;

export type SpecialtyError = { _tag: 'validation'; errors: { label: string[] } };

/** Whitespace collapsed and trimmed; null when it is not a usable label. */
export function normaliseSpecialtyLabel(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const label = raw.replace(/\s+/g, ' ').trim();
  if (label.length < LABEL_MIN || label.length > LABEL_MAX || /[<>]/.test(label)) return null;
  return label;
}

/** KiviCare-style `value`: snake_case of the label, accents dropped. */
export function specialtyValueOf(label: string): string {
  const slug = label
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return slug || 'spesialisasi';
}

export async function createSpecialty(
  rawLabel: unknown,
  actorId: string,
): Promise<{ created: boolean; specialty: { id: number; label: string } }> {
  const label = normaliseSpecialtyLabel(rawLabel);
  if (label === null) {
    throw {
      _tag: 'validation',
      errors: { label: [`Nama spesialisasi ${LABEL_MIN}–${LABEL_MAX} karakter, tanpa < atau >`] },
    } satisfies SpecialtyError;
  }

  const found = await findActiveSpecializationByLabel(label);
  if (found) return { created: false, specialty: { id: Number(found.id), label: found.label } };

  // A retired row with this label is switched back on rather than duplicated.
  const retired = await findInactiveSpecializationByLabel(label);
  if (retired) {
    await reactivateSpecialization(retired.id);
    await audit('specialization.reactivated', {
      userId: actorId,
      resource: 'specialization',
      resourceId: String(retired.id),
      metadata: { label: retired.label },
    });
    return { created: false, specialty: { id: Number(retired.id), label: retired.label } };
  }

  const row = await createSpecialization(label, specialtyValueOf(label));
  await audit('specialization.created', {
    userId: actorId,
    resource: 'specialization',
    resourceId: String(row.id),
    metadata: { label },
  });
  return { created: true, specialty: { id: Number(row.id), label } };
}
