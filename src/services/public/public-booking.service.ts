/**
 * Public (guest) booking — writes into KiviCare's tables, via the plugin.
 *
 * Retires the last of the booking shadow tables from this path: `appointments`,
 * `appointment_service_mappings`, `patients`, `patient_clinic_mappings`, `doctors` and
 * `users`. A guest booking now produces exactly the same rows KiviCare's own booking
 * form produces, so it is visible in the WP admin and blocks slots for staff.
 *
 * History worth keeping: the previous version bridged Professional → Doctor by userId
 * and provisioned a `doctors` row on the fly, because the two id spaces could not be
 * joined. With a single `wp_users` id space that bridge is gone — the professional id
 * IS the doctor id.
 *
 * Writes go through the praktiqu-endpoint plugin, not raw SQL: `kc_patient_save` sends
 * the welcome mail, and `kc_after_create_appointment` drives the booking notification,
 * telemed link and followups. A guest booking that skipped them would be invisible to
 * everyone but us. See docs/architecture/shadow-tables-audit.md §6 D1.
 */
import { z } from 'zod';
import { logging } from '@/lib/logging';
import { isWpSlotTaken, WpConfigError, WpEndpointError, type PaymentMethod } from '@/lib/wp-endpoint';
import { slotHoldService } from '@/services/booking/slot-hold.service';
import { isTooSoon } from '@/services/booking/booking-policy';
import { toMinutes } from '@/services/booking/slot-math';
import { googleBusyForRange } from '@/services/integrations/google-busy.service';
import { signAppointmentToken } from '@/lib/public/appointment-token';
import { findConflictingAppointments } from '@/repositories/wp/appointments.repo';
import { cancelAppointment, createAppointment } from '@/repositories/wp/appointments.write';
import { PROFESSIONAL_STATUS, findDoctorById } from '@/repositories/wp/doctors.repo';
import { findServiceById, listServicesForDoctor } from '@/repositories/wp/services.repo';
import { findPatientByEmail } from '@/repositories/wp/patients.repo';
import { createPatient, updatePatient } from '@/repositories/wp/patients.write';
import {
  SESSION_STATUS,
  type SessionStatus,
  findSessionById,
  fromKcStatus,
} from '@/repositories/wp/sessions.repo';
import { resolveClinicPaymentForDisplay } from '@/services/payments/clinic-payment.service';
import { closeOpenOrdersOnCancel } from '@/services/payments/close-orders-on-cancel';
import { rowPaymentForDisplay, type RowPayment } from '@/services/payments/public-usd.service';
import { XENDIT_ONLY, type PublicUsdView } from '@/services/payments/intl-pricing';
import { CLIENT_CANCELLER, flagRefundOnCancel } from '@/services/payments/refund-on-cancel';
import {
  isBeingConfirmed,
  publicApprovalView,
  type PublicApprovalView,
} from '@/services/approval/service';
import { findApproval } from '@/services/approval/store';
import { meetingUrlsFor } from '@/services/session/meeting-url';

import { PATIENT_LANGUAGES } from '@/lib/patient-language';
import { settlePackageSessionSafe } from '@/services/packages/session-hooks';
import { pushCancelled } from '@/services/push/events';

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
/** The booking widget posts `HH:MM`; `HH:MM:SS` is accepted for API callers. */
const TIME_RE = /^\d{2}:\d{2}(:\d{2})?$/;

export const createPublicAppointmentSchema = z.object({
  // Coerced: these are `wp_users.ID` / `wp_kc_services.id` integers, but they arrive as
  // path-derived strings from every HTML form.
  professionalId: z.coerce.number().int().positive(),
  serviceId: z.coerce.number().int().positive(),
  date: z.string().regex(DATE_RE, 'date must be YYYY-MM-DD'),
  startTime: z.string().regex(TIME_RE, 'startTime must be HH:MM'),
  clientName: z.string().min(1).max(255),
  clientEmail: z.string().email(),
  clientMobile: z.string().min(1).max(32),
  notes: z.string().max(1000).optional(),
  holdKey: z.string().min(1),
  // Optional: which of the professional's clinics to book into. Staff manual booking
  // sends its own clinic; the public pages send none and let the service mapping
  // decide. Declared so it survives parsing — z.object strips unknown keys, and an
  // undeclared clinicId used to vanish here without a word.
  clinicId: z.coerce.number().int().positive().optional(),
  // Bahasa halaman booking ('id' | 'en'), disimpan sebagai bahasa email pasien. Nilai
  // lain dibuang alih-alih menggagalkan booking: bahasa email bukan alasan menolak sesi.
  locale: z.enum(PATIENT_LANGUAGES).optional().catch(undefined),
});
export type CreatePublicAppointmentInput = z.infer<typeof createPublicAppointmentSchema>;

export class HoldExpiredError extends Error {
  readonly code = 'HOLD_EXPIRED';
}

/** Raised when the professional does not exist or is not ACTIVE. */
export class ProfessionalNotFoundError extends Error {
  readonly code = 'PROFESSIONAL_NOT_FOUND';
}

/** Raised when the service is not one this professional offers publicly. */
export class ServiceNotFoundError extends Error {
  readonly code = 'SERVICE_NOT_FOUND';
}

/** Raised when the requested slot conflicts with an existing appointment. */
/**
 * Raised when the slot is real and free, but too close to now.
 *
 * Separate from SlotConflictError because the advice differs: a conflict means pick
 * another slot, this means pick a later one — or ring the practice, which can still
 * take a same-hour booking through the staff path.
 */
export class BookingTooSoonError extends Error {
  readonly code = 'BOOKING_TOO_SOON';
}

export class SlotConflictError extends Error {
  readonly code = 'SLOT_CONFLICT';
}

/**
 * Raised when the email belongs to a WordPress user who is not a patient — a doctor or
 * an admin. Creating the appointment against that account would be wrong, and silently
 * making them a patient worse.
 */
export class EmailConflictError extends Error {
  readonly code = 'EMAIL_CONFLICT';
}

/** Raised when the appointment write fails. */
export class AppointmentInsertError extends Error {
  readonly code = 'APPOINTMENT_INSERT_FAILED';
}

/**
 * Raised when a write to the WordPress plugin fails for a reason we did not map.
 *
 * It exists to stop those failures arriving at the client as a bare 500. A guest
 * booking crosses two systems, and when the far one refuses the write there is
 * nothing in `{"type":"about:blank","title":"Internal Server Error","status":500}`
 * that tells anybody — the patient, the clinic, or us — whether the booking is
 * hopeless or worth retrying in a minute. Both look identical, so both get the same
 * useless advice.
 *
 * `upstreamStatus` is what the plugin answered, and it is the whole point: 5xx is
 * WordPress having a bad moment and a retry is reasonable, 4xx is a refusal that
 * will still be a refusal in ten minutes. The plugin's own message is deliberately
 * NOT carried to the client — it names internal routes — but it is logged.
 */
export class UpstreamWriteError extends WpEndpointError {
  readonly code = 'UPSTREAM_WRITE_FAILED';

  constructor(
    message: string,
    readonly upstreamStatus: number,
    readonly operation: 'create_patient' | 'update_patient' | 'create_appointment',
    neverSent = false,
  ) {
    // Extends `WpEndpointError`, and passes the upstream status up as `status`, so that
    // wrapping a failure does not hide what it was.
    //
    // This is load-bearing. `isRetrySafeFailure` decides whether the route may replay a
    // booking by reading `status` off a `WpEndpointError`. Wrapping those failures in a
    // bare `Error` — as this class first did — silently withdrew every one of them from
    // the retry gate: auto-retry stopped, and no test noticed, because the route-level
    // retry suite mocks the service and never reaches this conversion. See
    // `tests/public-booking/retry-through-service.test.ts`, which does.
    //
    // `upstreamStatus` is kept as its own field rather than folded into `status`: the
    // route's taxonomy reads it by name, and it says plainly which side the number came
    // from.
    //
    // `neverSent` rides along for the same reason: the gate reads it off the wrapper.
    super(message, upstreamStatus, undefined, neverSent);
    this.name = 'UpstreamWriteError';
  }
}

/** Wrap a plugin failure so the route can tell it apart from a genuine crash. */
function asUpstreamWriteError(
  err: unknown,
  operation: 'create_patient' | 'update_patient' | 'create_appointment',
): unknown {
  if (err instanceof WpConfigError) return err;
  if (err instanceof WpEndpointError) {
    return new UpstreamWriteError(err.message, err.status, operation, err.neverSent);
  }
  return err;
}

export interface CreatedAppointment {
  id: number;
  status: SessionStatus;
  date: string;
  startTime: string;
  service: string;
  professionalName: string;
  clientName: string;
  /**
   * The clinic the booking landed in. The backend picks it from the service mapping,
   * so a guest booking through a psychologist's personal link could not otherwise
   * tell its clinic — the Laravel FE stored `clinic_id` null for those, and clinic
   * admins never saw them (2026-09-25 FE audit, BK-14).
   */
  clinicId: number;
  /**
   * How this booking may be paid, and its USD figures (spec §3). Authoritative for the
   * success screen: computed from the booked clinic, service and the doctor's own price —
   * the numbers `initiatePublicPayment` charges. `usd` is null unless the clinic is
   * international with a usable rate and the booking is not free.
   */
  paymentMethods: PaymentMethod[];
  usd: PublicUsdView | null;
  token: string;
}

/** Only a not-yet-attended appointment can be cancelled by the guest who booked it. */
const CANCELLABLE_STATUSES: readonly SessionStatus[] = [
  SESSION_STATUS.PENDING,
  SESSION_STATUS.BOOKED,
];

const DEFAULT_DURATION_MINUTES = 30;

function pad(n: number): string {
  return n.toString().padStart(2, '0');
}

function withSeconds(time: string): string {
  return time.length === 5 ? `${time}:00` : time;
}

function addMinutes(time: string, minutes: number): string {
  const [h, m] = time.split(':').map(Number);
  const total = h * 60 + m + minutes;
  return `${pad(Math.floor(total / 60) % 24)}:${pad(total % 60)}:00`;
}

function splitName(full: string): { firstName: string; lastName: string } {
  const parts = full.trim().split(/\s+/);
  return {
    firstName: parts[0] ?? full,
    // WordPress is fine with an empty last name; KiviCare's display name just uses first.
    lastName: parts.slice(1).join(' '),
  };
}

/**
 * Resolve the guest to a `wp_users` patient, creating one if the address is new.
 *
 * A returning guest is matched by email and re-used — booking twice must not create a
 * second patient record. Either way the patient ends up mapped to the clinic, which is
 * what makes them visible to that clinic's staff.
 */
export async function resolvePatient(
  input: Pick<CreatePublicAppointmentInput, 'clientEmail' | 'clientName' | 'clientMobile' | 'locale'>,
  clinicId: number,
): Promise<number> {
  const existing = await findPatientByEmail(input.clientEmail);

  if (existing) {
    try {
      // Idempotent on the plugin side: it inserts the clinic mapping only when absent.
      // Bahasa ikut diperbarui: pilihan booking TERAKHIR yang menentukan bahasa email
      // berikutnya. Tanpa locale (booking manual staf, FE lama) tidak ada yang diubah.
      await updatePatient(Number(existing.id), { clinicId, ...(input.locale ? { language: input.locale } : {}) });
    } catch (err) {
      // Bookkeeping, not the booking. The patient id is already in hand by the time
      // this runs, and a returning guest whose row this install cannot update must
      // still be able to book — being able to re-use them is the whole point of
      // matching by email.
      //
      // Seen in production: a wp_users row whose kiviCare_patient capability is
      // stored as b:0. findPatientByEmail matches it — roleLikePattern only checks
      // the role NAME, not its value — while the plugin's in_array() against
      // $user->roles does not, so PUT /patients/{id} answers 404
      // praktiqu_not_a_patient. Only 409 was mapped below, so that 404 rose
      // unwrapped into the route's final handler and every booking from that one
      // address died as a bare 500: any professional, any service, any slot,
      // reproducibly, while the same address plus-tagged booked fine.
      //
      // Losing the mapping costs that clinic a row in its patient list. Losing the
      // booking costs the patient the appointment. Those are not comparable.
      //
      // Scoped to failures the plugin actually answered with, though. A missing
      // service token is thrown before the request leaves this process, and it is
      // global and permanent rather than one awkward row: swallowing it would let a
      // misconfigured deploy book every returning guest with no mapping at all, in
      // silence, while new guests still 500 through the unwrapped createPatient below.
      // Half the traffic quietly wrong is worse than all of it loudly broken — and an
      // env key with a stray space has already cost this project a live secret once.
      if (err instanceof WpConfigError) throw err;

      console.error('[public/appointments] clinic mapping failed — booking continues', {
        patientId: String(existing.id),
        clinicId,
        operation: 'update_patient',
        upstreamStatus: err instanceof WpEndpointError ? err.status : null,
        err,
      });
    }

    return Number(existing.id);
  }

  const { firstName, lastName } = splitName(input.clientName);
  try {
    // No password: WordPress generates one and the kc_patient_save listener mails it,
    // which is how a guest gets an account they can later log into.
    //
    // adoptExisting: an address that already has an ordinary account (a WooCommerce
    // `customer` — four such on production, 2026-10-19) is missed by the role-filtered
    // lookup above, and a plain create answers 409. That locked those clients out of
    // booking entirely, including when clinic staff booked for them. The plugin now
    // adds the patient role to that account — the same "re-use by email" this function
    // already does for patients. Staff accounts still answer 409, handled below.
    const created = await createPatient({
      email: input.clientEmail,
      firstName,
      lastName,
      contactNumber: input.clientMobile,
      clinicId,
      adoptExisting: true,
      ...(input.locale ? { language: input.locale } : {}),
    });
    return created.id;
  } catch (err) {
    // 409 here means the address belongs to a staff account (psikolog, admin, editor)
    // the plugin refused to adopt — or to any account, on a plugin older than 1.8.2.
    if (err instanceof WpEndpointError && err.status === 409) {
      throw new EmailConflictError('That email is already registered to another account');
    }
    throw asUpstreamWriteError(err, 'create_patient');
  }
}

/**
 * How long to wait before reading back an appointment whose create failed ambiguously.
 * The plugin may still be committing (or running its hooks) behind the dropped
 * connection. A mutable object so tests can zero it.
 */
export const writeRereadConfig = { delayMs: 1500 };

/**
 * After an ambiguous failure of the appointment write, look for the row it may have
 * written. Returns it in the shape `createAppointment` returns, or null.
 *
 * The clash check ran just before the write and found nothing, so a live appointment of
 * this patient at this start time can only be the one our own request created. Never
 * throws: a failed read-back leaves the original error to stand.
 */
async function findWrittenAppointment(args: {
  doctorId: number;
  patientId: number;
  date: string;
  startTime: string;
  endTime: string;
}): Promise<{ id: number; status: number } | null> {
  try {
    if (writeRereadConfig.delayMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, writeRereadConfig.delayMs));
    }
    const rows = await findConflictingAppointments({
      doctorId: BigInt(args.doctorId),
      date: args.date,
      startTime: args.startTime,
      endTime: args.endTime,
    });
    const mine = rows.find(
      (r) =>
        Number(r.patientId) === args.patientId &&
        (r.startTime ?? '').slice(0, 5) === args.startTime.slice(0, 5),
    );
    return mine ? { id: Number(mine.id), status: mine.status } : null;
  } catch (readErr) {
    console.error('[public/appointments] read-back after ambiguous write failed', readErr);
    return null;
  }
}

export async function createPublicAppointment(
  input: CreatePublicAppointmentInput,
): Promise<CreatedAppointment> {
  const hold = slotHoldService.get(input.holdKey);
  if (!hold) throw new HoldExpiredError('Slot hold expired');

  // Checked here as well as in the readers, because hiding a slot is not enforcing
  // it: a caller can post straight to this service, and a patient whose page loaded
  // an hour ago is choosing from a list that has since gone stale.
  if (isTooSoon(input.date, input.startTime, new Date())) {
    throw new BookingTooSoonError('That time is too soon to book online');
  }

  const doctor = await findDoctorById(BigInt(input.professionalId));
  if (!doctor || doctor.status !== PROFESSIONAL_STATUS.ACTIVE) {
    throw new ProfessionalNotFoundError('Professional not found');
  }

  // The public catalogue only offers assigned, active, public services — the write path
  // enforces the same constraint, so a guessed service id cannot book a private service.
  const offered = await listServicesForDoctor({
    doctorId: BigInt(input.professionalId),
    clinicId: input.clinicId !== undefined ? BigInt(input.clinicId) : undefined,
    publicOnly: true,
  });
  const service = offered.find((s) => Number(s.serviceId) === input.serviceId && s.isActive);
  if (!service) {
    throw new ServiceNotFoundError(
      input.clinicId !== undefined
        ? 'Service not found for this professional at this clinic'
        : 'Service not found for this professional',
    );
  }

  // The clinic comes from the doctor↔service mapping rather than the doctor: a doctor
  // may work at several clinics, and the service they were booked for says which.
  // A caller-named clinic narrows the mappings above, so it can only pick one of the
  // professional's real clinics, never add one.
  const clinicId = Number(service.clinicId);
  if (!clinicId) {
    throw new AppointmentInsertError('Professional is not attached to a practice');
  }

  const startTime = withSeconds(input.startTime);
  const endTime = addMinutes(startTime, service.durationMinutes ?? DEFAULT_DURATION_MINUTES);

  const clashes = await findConflictingAppointments({
    doctorId: BigInt(input.professionalId),
    date: input.date,
    startTime,
    endTime,
  });
  if (clashes.length > 0) {
    // Release the hold: it is stale, and keeping it would block the guest from picking
    // another time for the rest of the TTL.
    slotHoldService.consume(input.holdKey);
    throw new SlotConflictError('Slot no longer available');
  }

  // The professional's own calendar, if they have connected one. Checked here as
  // well as in the slot readers because hiding a slot is not enforcing it: a caller
  // can post straight to this service, and a booking page loaded an hour ago is
  // offering a list that has since gone stale.
  //
  // googleBusyForRange fails open — every failure inside it returns no blocks —
  // so a Google outage cannot stop a practice taking bookings.
  const googleBusy = await googleBusyForRange({
    professionalId: input.professionalId,
    from: input.date,
    to: input.date,
    timeZone: doctor.timezone ?? undefined,
    // Straight to Google, not the cache. This runs once per booking rather than
    // once per page render, and it is the last check before a patient's time is
    // committed — a minute-old answer is cheap enough to avoid here.
    cache: false,
  });
  const startMinute = toMinutes(startTime);
  const endMinute = toMinutes(endTime);
  // Half-open, like every other overlap here: a booking ending exactly when a block
  // starts is still fine.
  const blocked = (googleBusy[input.date] ?? []).some(
    (b) => b.start < endMinute && b.end > startMinute,
  );
  if (blocked) {
    slotHoldService.consume(input.holdKey);
    // Deliberately the same error and the same wording as an appointment clash. The
    // patient does not need to know — and should not be told — that the
    // professional has a personal commitment at that hour.
    throw new SlotConflictError('Slot no longer available');
  }

  const patientId = await resolvePatient(input, clinicId);

  // PENDING, deliberately: KiviCare withholds the "booked" email until an appointment
  // is confirmed, and a guest booking is exactly what a practice wants to review first.
  let created;
  try {
    created = await createAppointment({
      clinicId,
      doctorId: input.professionalId,
      patientId,
      startDate: input.date,
      startTime,
      endDate: input.date,
      endTime,
      description: input.notes,
      serviceIds: [input.serviceId],
    });
  } catch (err) {
    // Another booking took the slot after the check above. Same answer as that check.
    if (isWpSlotTaken(err)) {
      slotHoldService.consume(input.holdKey);
      throw new SlotConflictError('Slot no longer available');
    }
    // The plugin may have inserted the row before the connection dropped, or before it
    // answered 5xx. Replaying would then collide with our own row and read as "slot just
    // taken" while leaving a PENDING appointment behind, so check before giving up.
    const maybeWritten =
      err instanceof WpEndpointError &&
      !(err instanceof WpConfigError) &&
      (err.status >= 500 || (err.status === 0 && !err.neverSent));
    const recovered = maybeWritten
      ? await findWrittenAppointment({
          doctorId: input.professionalId,
          patientId,
          date: input.date,
          startTime,
          endTime,
        })
      : null;
    if (!recovered) {
      // The hold is deliberately NOT consumed: nothing was written, so the slot is
      // still the guest's to take on the retry the route is about to invite.
      throw asUpstreamWriteError(err, 'create_appointment');
    }
    created = recovered;
  }

  slotHoldService.consume(input.holdKey);

  const professionalName =
    [doctor.firstName, doctor.lastName].filter(Boolean).join(' ').trim() || doctor.displayName;

  // Never throws: the appointment is already written, so a failed read shows rupiah and
  // Xendit only. A throw here would also make the route's withRetry book a second time.
  const { paymentMethods, usd } = await rowPaymentForDisplay(
    {
      clinicId,
      doctorId: input.professionalId,
      serviceId: input.serviceId,
      name: service.name,
      price: service.charges ?? '0',
      priceUsd: service.priceUsd ?? null,
    },
    await resolveClinicPaymentForDisplay(clinicId),
  );

  return {
    id: created.id,
    status: fromKcStatus(created.status),
    date: input.date,
    startTime: startTime.slice(0, 5),
    service: service.name,
    professionalName,
    clientName: input.clientName,
    clinicId,
    paymentMethods,
    usd,
    token: signAppointmentToken(created.id),
  };
}

/* ------------------------------------------------------------------ */
/* Lookup + cancel                                                     */
/* ------------------------------------------------------------------ */

export interface PublicAppointmentView {
  id: number;
  status: SessionStatus;
  date: string;
  startTime: string;
  service: string;
  professionalName: string;
  clientName: string;
  /** See CreatedAppointment.clinicId. */
  clinicId: number;
  /** See CreatedAppointment.paymentMethods. */
  paymentMethods: PaymentMethod[];
  usd: PublicUsdView | null;
  /** The psychologist-approval state, when this booking waits for (or was decided by) its psychologist. */
  approval: PublicApprovalView | null;
  /**
   * Tautan Meet dari acara Google psikolog. Hanya untuk janji yang sudah pasti (BOOKED,
   * CHECK_IN): janji yang belum pasti atau sudah batal tidak membagikan tautan.
   */
  meetingUrl: string | null;
}

export class AppointmentNotFoundError extends Error {
  readonly code = 'NOT_FOUND';
}
export class NotCancellableError extends Error {
  readonly code = 'NOT_CANCELLABLE';
}

/**
 * The service name for a booking.
 *
 * KiviCare keeps the service ids comma-joined in `visit_type`, and only the first is
 * shown — a booking carries one service in practice.
 */
async function serviceNameFor(serviceIds: number[]): Promise<string> {
  const first = serviceIds[0];
  if (first === undefined) return 'Service';
  const service = await findServiceById(BigInt(first));
  return service?.name ?? 'Service';
}

/**
 * `paymentMethods` + `usd` for an existing booking, priced exactly as
 * `initiatePublicPayment` prices it: the doctor's own charge for the booked service at
 * the booked clinic. A clinic that cannot take PayPal costs no mapping or tax query.
 */
async function bookingPayment(booking: {
  clinicId: number;
  professionalId: number;
  serviceIds: number[];
}): Promise<RowPayment> {
  const settings = await resolveClinicPaymentForDisplay(booking.clinicId);
  const serviceId = booking.serviceIds[0];
  if (!settings.methods.includes('paypal') || serviceId === undefined) {
    return { paymentMethods: [...XENDIT_ONLY], usd: null };
  }

  let offered: Awaited<ReturnType<typeof listServicesForDoctor>>;
  try {
    offered = await listServicesForDoctor({
      doctorId: BigInt(booking.professionalId),
      clinicId: BigInt(booking.clinicId),
    });
  } catch (err) {
    // Display only, like rowPaymentForDisplay: a cancel has already gone through the
    // plugin by the time toView runs, so a failed read must not answer it with a 500.
    await logging.error('USD price unavailable — showing rupiah and Xendit only', err, {
      resource: 'clinic',
      resourceId: String(booking.clinicId),
      metadata: { doctorId: booking.professionalId, serviceId },
    });
    return { paymentMethods: [...XENDIT_ONLY], usd: null };
  }
  const mapping = offered.find((s) => Number(s.serviceId) === serviceId);
  if (!mapping) return { paymentMethods: [...XENDIT_ONLY], usd: null };

  return rowPaymentForDisplay(
    {
      clinicId: booking.clinicId,
      doctorId: booking.professionalId,
      serviceId,
      name: mapping.name,
      price: mapping.charges ?? '0',
      priceUsd: mapping.priceUsd ?? null,
    },
    settings,
  );
}

async function toView(id: number): Promise<PublicAppointmentView | null> {
  const row = await findSessionById(id);
  if (!row) return null;
  const { paymentMethods, usd } = await bookingPayment(row);
  const confirmed = row.status === SESSION_STATUS.BOOKED || row.status === SESSION_STATUS.CHECK_IN;
  const meetingUrl = confirmed ? ((await meetingUrlsFor([row.id])).get(row.id) ?? null) : null;

  return {
    id: row.id,
    status: row.status,
    date: row.slotDate ?? '',
    startTime: (row.startTime ?? '').slice(0, 5),
    service: await serviceNameFor(row.serviceIds),
    professionalName: row.professionalName,
    clientName: row.clientName,
    clinicId: row.clinicId,
    paymentMethods,
    usd,
    approval: await publicApprovalView(row),
    meetingUrl,
  };
}

/** Read a public appointment by KiviCare id. Returns null if there is no such row. */
export async function getPublicAppointmentById(
  id: number,
): Promise<PublicAppointmentView | null> {
  return toView(id);
}

/**
 * Cancel a public appointment.
 *
 * Only PENDING and BOOKED may be cancelled — a checked-in or attended appointment is
 * the practice's to close, and a cancelled one is already there.
 */
export async function cancelPublicAppointment(id: number): Promise<PublicAppointmentView> {
  const current = await findSessionById(id);
  if (!current) throw new AppointmentNotFoundError();

  if (!CANCELLABLE_STATUSES.includes(current.status)) {
    throw new NotCancellableError();
  }
  // Approved by the psychologist and on its way to BOOKED: a cancel now would drop the
  // payment with no refund flag. Not cancellable for the moment — the existing answer,
  // because a public endpoint never answers a new 409.
  const approval = current.status === SESSION_STATUS.PENDING ? await findApproval(id) : null;
  if (isBeingConfirmed(current.status, approval)) throw new NotCancellableError();

  // Through the plugin: cancelling drives the cancellation email, telemed teardown and
  // Pro's followup cancellation. It also writes status 0 — CANCELLED, not 1.
  await cancelAppointment(id);
  await settlePackageSessionSafe(id, 'cancelled');
  // A paid booking — waiting for its psychologist or already booked: the client withdrew
  // and the money is in, so it joins the refund list for the clinic to settle (decided
  // 2026-12-07: the clinic admin decides per case, closing it with a note if not refunded).
  const refundOwed = await flagRefundOnCancel(id, CLIENT_CANCELLER);
  // An unpaid booking: its payment link must stop working, or the client can still pay it.
  await closeOpenOrdersOnCancel(id);
  // An unpaid booking nobody was told of is dropped in silence.
  if (current.status === SESSION_STATUS.BOOKED || approval) void pushCancelled([{ row: current, refundOwed }], CLIENT_CANCELLER);

  const updated = await toView(id);
  if (!updated) throw new AppointmentNotFoundError();
  return updated;
}
