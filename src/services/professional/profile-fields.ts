/**
 * The KiviCare "Edit Doctor" fields a PATCH /professionals/{id} may carry, validated
 * one by one, so that the profile form gets every field's error in one answer. Each
 * field is then mapped onto the plugin's write input.
 *
 * Absent keys stay absent. '' clears a text field, and null clears yearsOfExperience.
 * Spec: docs/superpowers/specs/2026-12-16-modal-profil-psikolog-design.md §4.
 */
import type { z } from 'zod';
import type { UpdateDoctorInput } from '@/repositories/wp/doctors.write';
import {
  addressSchema,
  citySchema,
  contactNumberSchema,
  countrySchema,
  dateOfBirthSchema,
  firstNameSchema,
  genderSchema,
  googleMapUrlSchema,
  lastNameSchema,
  postalCodeSchema,
  qualificationsSchema,
  signatureSchema,
  timezoneSchema,
  yearsOfExperienceSchema,
} from './validation';

export type ProfileFieldErrors = Record<string, string[]>;

type Rule = { schema: z.ZodTypeAny; write: (value: any, out: UpdateDoctorInput) => void };

const RULES: Record<string, Rule> = {
  firstName: { schema: firstNameSchema, write: (v, o) => { o.firstName = v; } },
  lastName: { schema: lastNameSchema, write: (v, o) => { o.lastName = v; } },
  gender: { schema: genderSchema, write: (v, o) => { o.gender = v; } },
  dateOfBirth: { schema: dateOfBirthSchema, write: (v, o) => { o.dateOfBirth = v; } },
  // KiviCare keeps experience as text ("10"); '' is "not set".
  yearsOfExperience: { schema: yearsOfExperienceSchema, write: (v, o) => { o.yearsOfExperience = v === null ? '' : String(v); } },
  address: { schema: addressSchema, write: (v, o) => { o.address = v; } },
  city: { schema: citySchema, write: (v, o) => { o.city = v; } },
  country: { schema: countrySchema, write: (v, o) => { o.country = v; } },
  postalCode: { schema: postalCodeSchema, write: (v, o) => { o.postalCode = v; } },
  googleMapUrl: { schema: googleMapUrlSchema, write: (v, o) => { o.googleMapUrl = v; } },
  timezone: { schema: timezoneSchema, write: (v, o) => { o.timezone = v; } },
  signature: { schema: signatureSchema, write: (v, o) => { o.signature = v; } },
  contactNumber: { schema: contactNumberSchema, write: (v, o) => { o.contactNumber = v; } },
  qualifications: {
    schema: qualificationsSchema,
    write: (v: Array<{ degree: string; university: string; year: number | null }>, o) => {
      // KiviCare's row shape; the certificate file is not managed here (spec: file "").
      o.qualifications = v.map((q) => ({ degree: q.degree, university: q.university, year: q.year === null ? '' : String(q.year), file: '' }));
    },
  },
};

export function parseProfileFields(
  input: Record<string, unknown>,
  current: { timezone: string | null },
): { payload: UpdateDoctorInput; errors: ProfileFieldErrors } {
  const payload: UpdateDoctorInput = {};
  const errors: ProfileFieldErrors = {};

  for (const [field, rule] of Object.entries(RULES)) {
    if (!(field in input) || input[field] === undefined) continue;
    const raw = field === 'contactNumber' && input[field] === null ? '' : input[field];

    // A zone the profile already has passes even if this runtime's list lacks it, so
    // saving an untouched form never fails on a legacy value.
    if (field === 'timezone' && typeof raw === 'string' && raw !== '' && raw === current.timezone) {
      payload.timezone = raw;
      continue;
    }

    const parsed = rule.schema.safeParse(raw);
    if (!parsed.success) {
      for (const issue of parsed.error.issues) {
        const key = [field, ...issue.path].join('.');
        if (!errors[key]) errors[key] = [];
        errors[key].push(issue.message);
      }
      continue;
    }
    rule.write(parsed.data, payload);
  }

  return { payload, errors };
}
