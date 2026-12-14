// Gathering everything an appointment needs to become a calendar event.
//
// Kept apart from the sync service so that service can be tested against a plain
// function instead of a database, and so the joins live in one place rather than
// being rediscovered each time someone needs a client's name.

import { prisma } from '@/lib/prisma';
import { findAppointmentsByIds } from '@/repositories/wp/appointments.repo';
import type { AppointmentForCalendar } from '@/services/integrations/google-event-payload';

/**
 * An appointment as the sweep sees it: the event's content, plus the live status
 * that decides whether there should be an event at all.
 */
export type CalendarAppointment = AppointmentForCalendar & {
  /** Raw KiviCare status, read with the details — never the copy on the intent. */
  status: number;
};

/** What the sweep asks for: ids in, the details it can find out. */
export type AppointmentLoader = (
  ids: number[],
) => Promise<Map<number, CalendarAppointment>>;

/**
 * `visit_type` holds service ids, comma separated, not a human-readable type.
 *
 * Historic rows hold anything from `"12"` to `"12,13"` to an empty string. Parsed
 * leniently because a title is worth degrading, not failing over.
 */
/**
 * Where a client's name can be read, best first.
 *
 * `first_name`/`last_name` is what KiviCare and our booking flow write for a
 * patient. `billing_*` is what a WooCommerce customer typed at checkout — the only
 * name an account adopted from WooCommerce may have. `display_name` comes last:
 * WordPress defaults it to the login, which for those accounts is the email's
 * local part (booking 3436 showed up in Google as "whiteenjel277").
 */
const NAME_META_KEYS = ['first_name', 'last_name', 'billing_first_name', 'billing_last_name'] as const;

/** Shown when no source gives a usable name. */
const FALLBACK_CLIENT_NAME = 'Klien';

/** The local part of an address, lowercased and without a `+tag`. */
function localPartOf(email: string | null | undefined): string | null {
  const at = email?.indexOf('@') ?? -1;
  if (!email || at <= 0) return null;
  return email.slice(0, at).split('+')[0].trim().toLowerCase() || null;
}

/**
 * `value`, tidied, unless it is (part of) an email address.
 *
 * An event title is read by the psychologist and by the invited client, so an
 * address or its local part is never a name, whichever field it was found in.
 */
function nameish(value: string | null | undefined, email: string | null | undefined): string | null {
  const tidy = value?.replace(/\s+/g, ' ').trim();
  if (!tidy) return null;
  if (tidy.includes('@')) return null;
  const local = localPartOf(email);
  if (local && tidy.toLowerCase() === local) return null;
  return tidy;
}

function joined(
  first: string | null | undefined,
  last: string | null | undefined,
  email: string | null | undefined,
): string | null {
  const parts = [nameish(first, email), nameish(last, email)].filter((p): p is string => p !== null);
  return parts.length > 0 ? parts.join(' ') : null;
}

function clientNameOf(
  meta: Partial<Record<(typeof NAME_META_KEYS)[number], string | null>>,
  displayName: string | null | undefined,
  email: string | null | undefined,
): string {
  return (
    joined(meta.first_name, meta.last_name, email) ??
    joined(meta.billing_first_name, meta.billing_last_name, email) ??
    nameish(displayName, email) ??
    FALLBACK_CLIENT_NAME
  );
}

function serviceIdsOf(visitType: string | null): bigint[] {
  if (!visitType) return [];
  return visitType
    .split(',')
    .map((part) => part.trim())
    .filter((part) => /^\d+$/.test(part))
    .map((part) => BigInt(part));
}

export const loadAppointmentsForCalendar: AppointmentLoader = async (ids) => {
  const out = new Map<number, CalendarAppointment>();
  if (ids.length === 0) return out;

  const appointments = await findAppointmentsByIds(ids.map((id) => BigInt(id)));
  if (appointments.length === 0) return out;

  const serviceIds = [...new Set(appointments.flatMap((a) => serviceIdsOf(a.visitType)))];
  const clinicIds = [...new Set(appointments.map((a) => a.clinicId))];
  const patientIds = [...new Set(appointments.map((a) => a.patientId))];
  const userIds = [...new Set([...patientIds, ...appointments.map((a) => a.doctorId)])];

  // `telemed_service` hangs off the doctor's mapping, not the service itself: the
  // same service can be in-person for one professional and online for another.
  const telemedKey = (serviceId: bigint, doctorId: bigint) => `${serviceId}:${doctorId}`;

  const [services, clinics, users, mappings, nameMeta] = await Promise.all([
    serviceIds.length
      ? prisma.kcService.findMany({
          where: { id: { in: serviceIds } },
          select: { id: true, name: true },
        })
      : Promise.resolve([]),
    prisma.kcClinic.findMany({
      where: { id: { in: clinicIds } },
      select: { id: true, name: true },
    }),
    prisma.kcUser.findMany({
      where: { id: { in: userIds } },
      select: { id: true, displayName: true, userEmail: true },
    }),
    serviceIds.length
      ? prisma.kcServiceDoctorMapping.findMany({
          where: { serviceId: { in: serviceIds }, doctorId: { in: appointments.map((a) => a.doctorId) } },
          select: { serviceId: true, doctorId: true, telemedService: true },
        })
      : Promise.resolve([]),
    prisma.kcUserMeta.findMany({
      where: { userId: { in: patientIds }, metaKey: { in: [...NAME_META_KEYS] } },
      select: { userId: true, metaKey: true, metaValue: true },
    }),
  ]);

  const serviceName = new Map(services.map((s) => [s.id.toString(), s.name]));
  const clinicName = new Map(clinics.map((c) => [c.id.toString(), c.name ?? null]));
  const user = new Map(users.map((u) => [u.id.toString(), u]));
  const metaOf = new Map<string, Record<string, string | null>>();
  for (const m of nameMeta) {
    if (!m.metaKey) continue;
    const key = m.userId.toString();
    const entry = metaOf.get(key) ?? {};
    // wp_usermeta allows duplicate keys; the first non-empty value wins.
    if (!entry[m.metaKey]?.trim()) entry[m.metaKey] = m.metaValue;
    metaOf.set(key, entry);
  }
  const telemed = new Set(
    mappings
      .filter((m) => m.telemedService === 'yes')
      .map((m) => telemedKey(m.serviceId, m.doctorId)),
  );

  for (const appt of appointments) {
    // Without a date or times there is no event to place. Skipping leaves the row
    // unsynced and visible in the sweep's report rather than writing a nonsense
    // event at an invented hour.
    if (!appt.startDate || !appt.startTime || !appt.endTime) continue;

    const ids = serviceIdsOf(appt.visitType);
    const names = ids
      .map((id) => serviceName.get(id.toString()))
      .filter((n): n is string => Boolean(n));
    // Any online service in the booking makes the whole session online — a
    // combined booking cannot be half in a room and half on a call.
    const isTelemed = ids.some((id) => telemed.has(telemedKey(id, appt.doctorId)));

    const patient = user.get(appt.patientId.toString());
    const doctor = user.get(appt.doctorId.toString());

    out.set(Number(appt.id), {
      status: appt.status,
      appointmentId: Number(appt.id),
      date: appt.startDate,
      startTime: appt.startTime,
      // endDate is ignored on purpose: an appointment that crosses midnight is not
      // something this system produces, and honouring it here would silently
      // create a multi-day event out of a bad row.
      endTime: appt.endTime,
      serviceName: names.length > 0 ? names.join(', ') : 'Konsultasi',
      clientName: clientNameOf(
        metaOf.get(appt.patientId.toString()) ?? {},
        patient?.displayName,
        patient?.userEmail,
      ),
      clinicName: clinicName.get(appt.clinicId.toString()) ?? null,
      clientEmail: patient?.userEmail ?? null,
      professionalEmail: doctor?.userEmail ?? null,
      isTelemed,
    });
  }

  return out;
};
