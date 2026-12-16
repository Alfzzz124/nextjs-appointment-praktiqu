/**
 * A professional's personal booking link is /{slugifyName(name)}, built by the FE from
 * the name the directory returns (first + last). The FE resolves /{slug} to a clinic
 * before a professional, so a rename whose slug equals a clinic's would silently hand
 * the link to that clinic. Spec: docs/superpowers/specs/2026-12-16-modal-profil-psikolog-design.md §4.
 *
 * Only a CHANGED slug is checked: a professional whose name already matches a clinic
 * must still be able to save the rest of their profile. Clinics include inactive ones,
 * as in services/practice/clinic-names.ts, because they can be reactivated. Another
 * professional's identical slug is not refused (the lowest id keeps the link).
 */
import { slugifyName } from '@/lib/public/professional-slug';
import { listClinicNames } from '@/repositories/wp/clinics.repo';
import type { WpDoctor } from '@/repositories/wp/doctors.repo';

type NameFields = Pick<WpDoctor, 'firstName' | 'lastName' | 'displayName' | 'email'>;

/** The name the link is built from — the public directory's own fallback. */
function linkName(first: string | null, last: string | null, d: NameFields): string {
  return [first, last].filter(Boolean).join(' ').trim() || d.displayName || d.email;
}

export async function findClinicClashForRename(
  existing: NameFields,
  next: { firstName?: string; lastName?: string },
): Promise<{ id: number; name: string } | null> {
  const before = slugifyName(linkName(existing.firstName, existing.lastName, existing));
  const after = slugifyName(
    linkName(next.firstName ?? existing.firstName, next.lastName ?? existing.lastName, existing),
  );
  if (after === '' || after === before) return null;

  const clash = (await listClinicNames()).find((c) => slugifyName(c.name ?? '') === after);
  return clash ? { id: clash.id, name: clash.name ?? '' } : null;
}
