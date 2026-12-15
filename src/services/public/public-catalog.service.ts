/**
 * Public (unauthenticated) catalogue — backed by KiviCare's tables.
 *
 * Retires the `clinics`, `services`, `professional_service_assignments` and
 * `static_data` shadow tables from this path. See
 * docs/architecture/shadow-tables-audit.md.
 *
 * Everything here is world-readable, so the queries are deliberately narrow: only
 * ACTIVE clinics, only services the doctor has marked public, and only the lookup
 * types a booking form needs.
 *
 * Ids are `number` — `wp_kc_clinics.id`, `wp_users.ID`, `wp_kc_services.id`.
 */
import { SLOT_HOLD_TTL_MS } from '@/services/booking/slot-hold.service';
import { professionalsRequiringApproval, requiresApproval } from '@/services/approval/settings';
import { findDoctorPhotoUrl, findDoctorPhotoUrls } from '@/repositories/wp/doctor-photos.repo';
import { verifyAppointmentIdToken } from '@/lib/public/appointment-token';
import { getPublicAppointmentById } from '@/services/public/public-booking.service';
import { findClinicById, listClinics, type WpClinic } from '@/repositories/wp/clinics.repo';
import { listServicesForDoctor, type WpDoctorService } from '@/repositories/wp/services.repo';
import { parseServiceCategory } from '@/repositories/wp/service-category';
import {
  PROFESSIONAL_STATUS,
  findDoctorById,
  listDoctorNames,
  listDoctors,
  type WpDoctor,
} from '@/repositories/wp/doctors.repo';
import { slugifyName } from '@/lib/public/professional-slug';
import { STATIC_DATA_TYPE, listStaticData } from '@/repositories/wp/static-data.repo';
import { listClinicSessions } from '@/repositories/wp/clinic-sessions.repo';
import { dayOfWeekFor, generateSlots } from '@/services/professional/availability.service';
import { collectBlockedRanges } from '@/services/booking/blocked-ranges.service';
import { buildDaySlots, eachDate, toMinutes } from '@/services/booking/slot-math';
import {
  MAX_ADVANCE_DAYS,
  MIN_BOOKING_NOTICE_MINUTES,
  addDaysTo,
  isTooSoon,
  localDate,
} from '@/services/booking/booking-policy';
import type { PaymentMethod } from '@/lib/wp-endpoint';
import {
  resolveClinicPaymentForDisplay,
  resolveClinicPaymentManyForDisplay,
} from '@/services/payments/clinic-payment.service';
import { rowPaymentForDisplay } from '@/services/payments/public-usd.service';
import { rupiahFor } from '@/services/payments/payment.service';
import {
  notInternational,
  type ClinicPaymentSettings,
  type PublicUsdView,
} from '@/services/payments/intl-pricing';

export interface PublicClinic {
  id: number;
  name: string;
  email: string | null;
  telephoneNo: string | null;
  address: string | null;
  city: string | null;
  state: string | null;
  country: string | null;
  postalCode: string | null;
  specialties: string[];
  /** The stored International flag — the admin badge only. False when the read fails. */
  international: boolean;
  /** What a booking at this clinic may be paid with: `['xendit']` unless it takes USD. */
  paymentMethods: PaymentMethod[];
}

function toPublicClinic(c: WpClinic, payment: ClinicPaymentSettings): PublicClinic {
  return {
    id: Number(c.id),
    name: c.name ?? '',
    email: c.email,
    telephoneNo: c.telephone,
    address: c.address,
    city: c.city,
    state: c.state,
    country: c.country,
    postalCode: c.postalCode,
    specialties: c.specialties,
    international: payment.international,
    paymentMethods: [...payment.methods],
  };
}

/** Active clinics only — an inactive one must not appear on a public booking page. */
export async function listPublicPractices(): Promise<PublicClinic[]> {
  const { items } = await listClinics({ page: 1, perPage: 100 });
  // One settings read for the whole list; never throws (a failed read is Xendit only).
  const payment = await resolveClinicPaymentManyForDisplay(items.map((c) => Number(c.id)));
  return items
    .map((c) => toPublicClinic(c, payment.get(Number(c.id)) ?? notInternational(Number(c.id))))
    .sort((a, b) => a.name.localeCompare(b.name));
}

export async function getPublicPractice(id: number): Promise<PublicClinic | null> {
  const clinic = await findClinicById(BigInt(id));
  // Checked here rather than left to the caller: this endpoint is unauthenticated, so
  // a deactivated clinic must simply not exist to the public.
  if (!clinic || !clinic.isActive) return null;
  return toPublicClinic(clinic, await resolveClinicPaymentForDisplay(id));
}

export interface PublicProfessional {
  id: number;
  fullName: string;
  professionalType: string | null;
  biography: string | null;
  specialties: string[];
  /**
   * The next day this professional has working hours, and when those start.
   *
   * Availability, not a free slot: it says the practice is open to them that day, not
   * that 09:00 is unbooked. The booking widget calls the slots endpoint for the real
   * answer. (The previous implementation claimed a bookable slot while passing an empty
   * booking list, so it named a time that could already be taken.)
   */
  nextAvailable: { date: string; startTime: string } | null;
  /**
   * Paid bookings with this professional wait for their approval (psychologist approval,
   * spec 2026-10-19). The booking page tells the client before they pay.
   */
  requiresApproval: boolean;
  /** Public URL of the profile photo; null shows initials. */
  photoUrl: string | null;
}

/** How far ahead `nextAvailable` looks before giving up. */
const NEXT_AVAILABLE_HORIZON_DAYS = 14;

/** `listDoctors` clamps perPage to 100; ask for exactly that. */
const DIRECTORY_PAGE_SIZE = 100;

/** Emergency brake: 5,000 professionals, far beyond the roster that exists. */
const DIRECTORY_MAX_PAGES = 50;

/**
 * Every active professional, optionally of one clinic or specialty.
 *
 * Used to stop at 50. Staff forms fill their psikolog dropdown from `?clinicId=`, so
 * a clinic's 51st professional could not be booked at all. The repository caps a page
 * at 100, so the whole list is read page by page. The loop stops at the reported total,
 * at an empty page, or at the brake — whichever comes first.
 *
 * Still a directory, not a lookup: to find ONE professional use `getPublicProfessional`
 * or `findPublicProfessionalBySlug`, which build the full entry only for the match.
 */
export async function listPublicProfessionals(
  opts: { specialty?: string; clinicId?: number } = {},
): Promise<PublicProfessional[]> {
  const items: WpDoctor[] = [];
  for (let page = 1; page <= DIRECTORY_MAX_PAGES; page += 1) {
    const res = await listDoctors({
      page,
      perPage: DIRECTORY_PAGE_SIZE,
      statuses: [PROFESSIONAL_STATUS.ACTIVE],
      specialty: opts.specialty,
      clinicIds: opts.clinicId !== undefined ? [BigInt(opts.clinicId)] : undefined,
    });
    items.push(...res.items);
    if (res.items.length === 0 || items.length >= res.total) break;
  }

  // The repository's specialty filter is a LIKE over the whole basic_data blob and can
  // over-match; re-check against the decoded list so the answer is exact.
  const specialty = opts.specialty?.trim().toLowerCase();
  const doctors = specialty
    ? items.filter((d) => d.specialties.some((s) => s.toLowerCase() === specialty))
    : items;

  // One query for the whole list. Per-doctor lookups here were one round-trip each.
  const sessions =
    doctors.length === 0
      ? []
      : await listClinicSessions({ doctorIds: doctors.map((d) => d.id) });

  const byDoctor = new Map<string, typeof sessions>();
  for (const s of sessions) {
    if (s.doctorId === null) continue;
    const key = s.doctorId.toString();
    const list = byDoctor.get(key);
    if (list) list.push(s);
    else byDoctor.set(key, [s]);
  }

  // One query for the whole directory, like the clinic sessions above.
  const needApproval = await professionalsRequiringApproval(doctors.map((d) => Number(d.id)));

  const photos = await findDoctorPhotoUrls(doctors.map((d) => d.id));

  const today = new Date();
  return doctors.map((d) =>
    toPublicProfessional(
      d,
      byDoctor.get(d.id.toString()) ?? [],
      today,
      needApproval.has(Number(d.id)),
      photos.get(d.id.toString()) ?? null,
    ),
  );
}

/**
 * The name a professional is listed under — and therefore the one the FE slugifies into
 * their personal link. Shared by the directory and both single-professional lookups so
 * the three cannot drift: a link built from the list must resolve to the same person.
 */
function publicFullName(
  d: Pick<WpDoctor, 'firstName' | 'lastName' | 'displayName' | 'email'>,
): string {
  return [d.firstName, d.lastName].filter(Boolean).join(' ').trim() || d.displayName || d.email;
}

function toPublicProfessional(
  d: WpDoctor,
  sessions: Array<{ day: string | null; startTime: string | null }>,
  today: Date,
  requiresApproval: boolean,
  photoUrl: string | null,
): PublicProfessional {
  return {
    id: Number(d.id),
    fullName: publicFullName(d),
    professionalType: d.professionalType,
    biography: d.description,
    specialties: d.specialties,
    nextAvailable: nextAvailableFor(sessions, today),
    requiresApproval,
    photoUrl,
  };
}

/**
 * One active professional, in exactly the shape of a directory entry.
 *
 * The directory is capped at 50, lowest ids first, so it cannot be how a caller finds a
 * particular professional. The Laravel FE did exactly that for personal links, and every
 * professional past the 50th — including every newly registered one — was a 404.
 *
 * `null` for an unknown or non-ACTIVE professional, so the route can 404.
 */
export async function getPublicProfessional(
  professionalId: number,
): Promise<PublicProfessional | null> {
  const doctor = await findDoctorById(BigInt(professionalId));
  if (!doctor || doctor.status !== PROFESSIONAL_STATUS.ACTIVE) return null;

  const sessions = await listClinicSessions({ doctorId: doctor.id });
  return toPublicProfessional(
    doctor,
    sessions,
    new Date(),
    await requiresApproval(Number(doctor.id)),
    await findDoctorPhotoUrl(doctor.id),
  );
}

/**
 * The active professional whose personal-link slug this is.
 *
 * The match rule is the FE's own: its slugify applied to the `fullName` the directory
 * returns. The incoming slug is normalised the same way, so a hand-typed capital or a
 * trailing dash still resolves, and one that normalises to nothing is simply not found.
 *
 * Every active doctor is considered, not the directory's 50 — that cap is the bug this
 * replaces. Only name fields are read for the scan; the full entry (clinic sessions,
 * `nextAvailable`) is built once, for the match. Two names can slugify alike: the
 * lowest id wins, which is what the FE's `first()` over the id-ascending directory
 * picked, so an existing link keeps pointing at the same person.
 */
export async function findPublicProfessionalBySlug(
  slug: string,
): Promise<PublicProfessional | null> {
  const wanted = slugifyName(slug);
  if (wanted === '') return null;

  // listDoctorNames is id-ascending, so find() yields the lowest id among the matches.
  const match = (await listDoctorNames()).find(
    (d) => d.status === PROFESSIONAL_STATUS.ACTIVE && slugifyName(publicFullName(d)) === wanted,
  );
  return match ? getPublicProfessional(Number(match.id)) : null;
}

/**
 * Every personal-link slug an active professional holds — the same rule
 * findPublicProfessionalBySlug matches on. A clinic must not take one of these: the FE
 * resolves /{slug} to a clinic first, so the professional's link would stop working.
 */
export async function listActiveProfessionalSlugs(): Promise<Set<string>> {
  const slugs = new Set<string>();
  for (const d of await listDoctorNames()) {
    if (d.status !== PROFESSIONAL_STATUS.ACTIVE) continue;
    const slug = slugifyName(publicFullName(d));
    if (slug !== '') slugs.add(slug);
  }
  return slugs;
}

function nextAvailableFor(
  sessions: Array<{ day: string | null; startTime: string | null }>,
  from: Date,
): { date: string; startTime: string } | null {
  if (sessions.length === 0) return null;

  // Clinic-zone today, then calendar-label steps: advancing a Date with local setters
  // and naming it afterwards could skip or repeat a day near WIB midnight.
  const start = localDate(from);
  for (let i = 0; i < NEXT_AVAILABLE_HORIZON_DAYS; i += 1) {
    const date = addDaysTo(start, i);
    const day = dayOfWeekFor(date);

    const earliest = sessions
      .filter((s) => s.day === day && s.startTime)
      .map((s) => s.startTime!)
      .sort()[0];

    if (earliest) return { date, startTime: earliest };
  }
  return null;
}

export interface PublicService {
  id: number;
  name: string;
  /** Rupiah, unchanged — the current FE keeps working. */
  price: string;
  durationMinutes: number | null;
  serviceType: string | null;
  /**
   * The category the booking page groups services under, as KiviCare's own widget
   * does ("Couple/Family Session Bahasa Indonesia", "Tes Psikologi"). `null` when the
   * service has no category KiviCare can name — the FE then falls back to `serviceType`.
   */
  category: { value: string; label: string } | null;
  /**
   * The clinic this row is offered at. A service id repeats across a professional's
   * clinics, so the booking must be submitted with this id for the charge to match the
   * USD shown here (spec §5).
   */
  clinicId: number;
  paymentMethods: PaymentMethod[];
  /** USD figures, only for an international clinic with a usable rate and a non-free row. */
  usd: PublicUsdView | null;
  /**
   * When this row is a duration option of another service: that parent's public `id` (its
   * catalogue id), in this same list and at this same clinic. The booking page shows one
   * card per parent and the options as durations to choose from. null for every other row.
   */
  durationOf: number | null;
  /**
   * Keterangan program, teks polos (spec 2026-12-07). Opsi durasi membawa teks induknya:
   * programnya sama, hanya panjangnya yang berbeda. null kalau belum diisi.
   */
  description: string | null;
}

/**
 * A professional's publicly bookable services.
 *
 * Returns `null` when the professional does not exist or is not ACTIVE, so the route
 * can 404 rather than showing an empty catalogue for someone merely inactive.
 *
 * `publicOnly` matters: KiviCare's mapping carries an `is_public` flag, and a service
 * the doctor offers privately must not surface here.
 */
export async function getPublicProfessionalServices(
  professionalId: number,
  clinicId?: number,
): Promise<PublicService[] | null> {
  const doctor = await findDoctorById(BigInt(professionalId));
  if (!doctor || doctor.status !== PROFESSIONAL_STATUS.ACTIVE) return null;

  const rows = await listServicesForDoctor({
    doctorId: BigInt(professionalId),
    clinicId: clinicId !== undefined ? BigInt(clinicId) : undefined,
    publicOnly: true,
  });

  // One settings read for every clinic in the list. The USD quote per row is built by
  // the same computePublicAmount + buildUsdQuote that charges, so shown and charged match.
  const payment = await resolveClinicPaymentManyForDisplay(rows.map((s) => Number(s.clinicId)));
  const categoryOf = await serviceCategoryLabeller(rows);
  // An option names its parent by MAPPING id; the public id is the catalogue id.
  // listServicesForDoctor never returns an option without its parent.
  const publicIdByMapping = new Map(rows.map((r) => [r.mappingId.toString(), Number(r.serviceId)]));
  // Opsi tidak menyimpan keterangan sendiri; induknya selalu ada di daftar yang sama
  // (listServicesForDoctor tidak pernah mengembalikan opsi tanpa induknya).
  const descriptionByMapping = new Map(rows.map((r) => [r.mappingId.toString(), r.description ?? null]));

  // Sequential on purpose: a row of an international clinic runs a tax query, and the
  // MySQL user is capped at a handful of connections.
  const services: PublicService[] = [];
  for (const s of rows) {
    const clinicId = Number(s.clinicId);
    // The catalogue name. Not `nameAlias`: that column holds the category slug — see
    // WpDoctorService.nameAlias.
    const name = s.name;
    const settings = payment.get(clinicId) ?? notInternational(clinicId);
    // The doctor's charge, not the catalogue list price — that is what a patient pays.
    // Untuk layanan ber-harga-dolar rupiahnya diturunkan dari dolarnya, bukan dibaca dari
    // `charges`: kalau tidak, kartu layanan menampilkan rupiah lama di bawah dolar baru.
    const price = String(rupiahFor(s.charges, s.priceUsd ?? null, settings));
    const { paymentMethods, usd } = await rowPaymentForDisplay(
      {
        clinicId,
        doctorId: professionalId,
        serviceId: Number(s.serviceId),
        name,
        price,
        priceUsd: s.priceUsd ?? null,
      },
      settings,
    );
    services.push({
      id: Number(s.serviceId),
      name,
      price,
      durationMinutes: s.durationMinutes,
      serviceType: s.type,
      category: categoryOf(s),
      clinicId,
      paymentMethods,
      usd,
      durationOf: s.durationOf ? publicIdByMapping.get(s.durationOf.toString()) ?? null : null,
      description: (s.durationOf ? descriptionByMapping.get(s.durationOf.toString()) : s.description) ?? null,
    });
  }
  return services;
}

/**
 * Names each row's category the way KiviCare's booking widget does: the label in the
 * service's own category snapshot first, then the live `service_type` static-data row
 * whose value is the service's `type`. The snapshot is what KiviCare writes today; rows
 * created by an older KiviCare (or migrated in) carry only `type`, hence the fallback.
 *
 * The static-data read happens only when some row needs it, and includes inactive
 * categories: retiring a category in KiviCare does not rename the services still in it.
 */
async function serviceCategoryLabeller(
  rows: WpDoctorService[],
): Promise<(s: WpDoctorService) => PublicService['category']> {
  const fromSnapshot = (s: WpDoctorService) => {
    const c = parseServiceCategory(s.category);
    const label = c?.label?.trim();
    return label ? { value: c?.value || s.type || label, label } : null;
  };

  const byValue = new Map<string, string>();
  if (rows.some((s) => !fromSnapshot(s) && s.type)) {
    const types = await listStaticData({ type: STATIC_DATA_TYPE.SERVICE_TYPE, includeInactive: true });
    for (const t of types) {
      const label = t.label?.trim();
      if (t.value && label && !byValue.has(t.value)) byValue.set(t.value, label);
    }
  }

  return (s) => {
    const snap = fromSnapshot(s);
    if (snap) return snap;
    const label = s.type ? byValue.get(s.type) : undefined;
    return label && s.type ? { value: s.type, label } : null;
  };
}

export interface PublicSlot {
  date: string;
  /** `HH:MM:SS`, local clinic time — the basis KiviCare stores appointments in. */
  startTime: string;
  endTime: string;
}

/**
 * The "is this professional publicly bookable for this service" check shared by both
 * slot readers below. `null` collapses three distinct failures — no such professional,
 * not ACTIVE, service not offered publicly and actively — into the one answer both
 * callers need: 404. Returning the full mapping (not just its id) means the caller
 * never has to re-query for the clinic or duration it already has in hand.
 */
async function resolvePublicServiceMapping(
  professionalId: number,
  serviceId: number,
  clinicId?: number,
): Promise<{ doctor: WpDoctor; mapping: WpDoctorService } | null> {
  const doctor = await findDoctorById(BigInt(professionalId));
  if (!doctor || doctor.status !== PROFESSIONAL_STATUS.ACTIVE) return null;

  const offered = await listServicesForDoctor({
    doctorId: BigInt(professionalId),
    clinicId: clinicId !== undefined ? BigInt(clinicId) : undefined,
    publicOnly: true,
  });
  const mapping = offered.find((s) => Number(s.serviceId) === serviceId && s.isActive);
  if (!mapping) return null;

  return { doctor, mapping };
}

/**
 * Bookable slots for one professional, service and date.
 *
 * `null` means there is no such active professional, or the service is not one they
 * offer publicly — a 404 either way, distinct from "no slots that day" (`[]`). A day
 * that is open but wholly in the past — every window's start already gone by — is the
 * `[]` case too: the professional is bookable, there is just nothing left to offer.
 *
 * Unlike the previous implementation this subtracts real bookings and off days: it
 * shares `generateSlots` with the authenticated slot API, so the public page and the
 * staff calendar cannot disagree about what is free.
 *
 * Also drops any slot whose start has already passed, for the same reason and in the
 * same way as `getPublicSlotsForRange`: this is a public endpoint, a patient is
 * choosing a future appointment, and a slot that has already started is never a valid
 * choice. `generateSlots` itself must keep offering those — the authenticated staff
 * path uses it so a receptionist can record a walk-in that happened this morning. `now`
 * is injectable, defaulting to the current time, so the rule is testable without
 * freezing the clock.
 */
export async function getPublicSlots(opts: {
  professionalId: number;
  date: string;
  serviceId: number;
  clinicId?: number;
  now?: Date;
}): Promise<PublicSlot[] | null> {
  const resolved = await resolvePublicServiceMapping(
    opts.professionalId,
    opts.serviceId,
    opts.clinicId,
  );
  if (!resolved) return null;
  const { mapping } = resolved;
  const now = opts.now ?? new Date();

  // Which clinic the slots belong to comes from the mapping: a doctor may work at
  // several, and the service they were asked about says which one this is.
  const slots = await generateSlots(
    opts.professionalId,
    opts.date,
    opts.serviceId,
    Number(mapping.clinicId),
  );

  return slots
    .filter((s) => !isTooSoon(s.date, s.startTime, now, MIN_BOOKING_NOTICE_MINUTES))
    .map((s) => ({ date: s.date, startTime: s.startTime, endTime: s.endTime }));
}

export interface PublicDaySlots {
  date: string;
  slots: PublicSlot[];
}

/**
 * Local calendar date as `YYYY-MM-DD`. Never via `toISOString()`, which names the
 * previous day on any server running ahead of UTC.
 */

/**
 * Bookable slots for one professional and service across a date range.
 *
 * Same rules as `getPublicSlots`, in one pass: five queries for a fortnight
 * rather than five per day. The booking page renders two weeks at once, so the
 * per-date version would have issued seventy.
 *
 * `null` means no such active professional, or the service is not one they
 * offer publicly — a 404 either way, distinct from "nothing free" (`slots: []`).
 *
 * `now` is injectable so the past-slot rule can be tested without freezing the
 * clock; it defaults to the current time.
 */
export async function getPublicSlotsForRange(opts: {
  professionalId: number;
  serviceId: number;
  from: string;
  to: string;
  clinicId?: number;
  now?: Date;
}): Promise<PublicDaySlots[] | null> {
  const resolved = await resolvePublicServiceMapping(
    opts.professionalId,
    opts.serviceId,
    opts.clinicId,
  );
  if (!resolved) return null;
  const { doctor, mapping } = resolved;

  return slotsForRange({
    doctor,
    professionalId: opts.professionalId,
    clinicId: BigInt(mapping.clinicId),
    durationMinutes: mapping.durationMinutes ?? null,
    from: opts.from,
    to: opts.to,
    now: opts.now ?? new Date(),
  });
}

/**
 * Inti getPublicSlotsForRange: satu psikolog, satu klinik, satu durasi. Diekspor untuk paket
 * sesi (spec 2026-12-08 §3), yang layanannya boleh tidak publik sehingga tidak bisa lewat
 * resolvePublicServiceMapping. Aturannya tetap satu: jadwal, libur, janji, Google, jeda,
 * dan isTooSoon.
 */
export async function slotsForRange(opts: {
  doctor: WpDoctor;
  professionalId: number;
  clinicId: bigint;
  durationMinutes: number | null;
  from: string;
  to: string;
  now: Date;
}): Promise<PublicDaySlots[]> {
  const doctorId = BigInt(opts.professionalId);

  const [sessions, blockedByDate, crossBreaks] = await Promise.all([
    listClinicSessions({ clinicId: opts.clinicId, doctorId }),
    // One collector owns off days, bookings and Google Calendar busy blocks, so
    // this page and the staff calendar cannot disagree. The timezone is the
    // professional's own: Google answers in UTC instants, and everything else
    // here is local wall-clock.
    collectBlockedRanges({
      doctorId: opts.professionalId,
      from: opts.from,
      to: opts.to,
      timeZone: opts.doctor.timezone ?? undefined,
    }),
    // Same rule as generateSlots: only a psychologist who approves each booking gets
    // long services that run on through their breaks.
    requiresApproval(opts.professionalId),
  ]);

  return eachDate(opts.from, opts.to).map((date) => {
    // null is a full-day closure and is not the same answer as `[]`, which is an
    // open day with nothing blocked.
    const blocked = blockedByDate[date];
    if (blocked === null) return { date, slots: [] };

    const day = dayOfWeekFor(date);
    const windows = sessions
      .filter((s) => s.day === day && s.startTime !== null && s.endTime !== null)
      .map((s) => ({
        startTime: s.startTime as string,
        endTime: s.endTime as string,
        slotDurationMinutes: s.slotDurationMinutes,
      }));

    const slots = buildDaySlots({
      windows,
      blocked,
      durationMinutes: opts.durationMinutes ?? undefined,
      crossBreaks,
    });

    return {
      date,
      slots: slots
        .filter((s) => !isTooSoon(date, s.startTime, opts.now, MIN_BOOKING_NOTICE_MINUTES))
        .map((s) => ({ date, startTime: s.startTime, endTime: s.endTime })),
    };
  });
}


export interface PublicProfessionalSummary {
  id: number;
  fullName: string;
}

/**
 * Just enough about one professional to head a public page.
 *
 * `listPublicProfessionals` is a directory listing and does far more work than a
 * detail page needs; this is the single-row counterpart. `null` for an unknown or
 * non-ACTIVE professional, so the caller can 404.
 */
export async function getPublicProfessionalSummary(
  professionalId: number,
): Promise<PublicProfessionalSummary | null> {
  const doctor = await findDoctorById(BigInt(professionalId));
  if (!doctor || doctor.status !== PROFESSIONAL_STATUS.ACTIVE) return null;
  return { id: Number(doctor.id), fullName: doctor.displayName };
}

/**
 * Enum values the app itself defines. These are PraktiQU concepts with no KiviCare
 * lookup rows, so they stay hard-coded rather than being faked into wp_kc_static_data.
 */
const ENUM_STATIC = {
  gender: ['MALE', 'FEMALE', 'OTHER'],
  professionalType: ['PSIKOLOG_KLINIS', 'PSIKOLOG_ANAK', 'PSIKIATER', 'KONSELOR'],
  serviceType: ['KONSELING', 'ASESMEN', 'WORKSHOP'],
};

export interface StaticDataResponse {
  gender: string[];
  professionalType: string[];
  serviceType: string[];
  dynamic: Record<string, Array<{ label: string; value: string }>>;
}

export async function getPublicStaticData(): Promise<StaticDataResponse> {
  // Only the lookup types a public booking form needs. Returning every type would
  // expose whatever an add-on happens to keep in that shared table.
  const types = [
    STATIC_DATA_TYPE.SPECIALIZATION,
    STATIC_DATA_TYPE.BLOOD_GROUP,
    STATIC_DATA_TYPE.QUALIFICATION,
  ];

  const dynamic: StaticDataResponse['dynamic'] = {};
  for (const type of types) {
    const rows = await listStaticData({ type });
    dynamic[type] = rows.map((r) => ({ label: r.label ?? '', value: r.value ?? '' }));
  }

  return { ...ENUM_STATIC, dynamic };
}

export interface PublicBookingConfig {
  slotHoldTtlMs: number;
  minBookingNoticeMinutes: number;
  maxAdvanceDays: number;
}

export function getPublicBookingConfig(): PublicBookingConfig {
  return {
    slotHoldTtlMs: SLOT_HOLD_TTL_MS,
    minBookingNoticeMinutes: MIN_BOOKING_NOTICE_MINUTES,
    maxAdvanceDays: MAX_ADVANCE_DAYS,
  };
}

/* ------------------------------------------------------------------ */
/* Rating prompt                                                       */
/* ------------------------------------------------------------------ */

export interface RatingPrompt {
  appointmentId: number;
  professionalName: string;
  service: string;
  canRate: boolean;
  reason: string | null;
}

/**
 * Context a rating widget needs, from a signed appointment token.
 *
 * There is no stored Rating model; `canRate` is derived from the appointment being
 * finished. CHECK_OUT is that state — and now the only one, since COMPLETED was folded
 * into it when the statuses collapsed to KiviCare's five.
 */
export async function getRatingPrompt(token: string): Promise<RatingPrompt | null> {
  const id = verifyAppointmentIdToken(token);
  if (id === null) return null;

  const appt = await getPublicAppointmentById(id);
  if (!appt) return null;

  const finished = appt.status === 'CHECK_OUT';
  return {
    appointmentId: appt.id,
    professionalName: appt.professionalName,
    service: appt.service,
    canRate: finished,
    reason: finished ? null : 'Appointment is not yet completed',
  };
}
