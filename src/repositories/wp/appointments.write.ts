/**
 * Appointment writes — via the praktiqu-endpoint plugin, never direct SQL.
 *
 * Reads live in `appointments.repo.ts`. Writes must not: creating an appointment with
 * a raw INSERT skips five `kc_after_create_appointment` listeners (booking email, Pro
 * custom fields, followup scheduling) and leaves the derived UTC columns NULL, because
 * KCAppointment::save is what computes them. Cancellation likewise drives the
 * cancellation email, telemed link teardown and Pro's followup cancellation.
 *
 * See docs/architecture/shadow-tables-audit.md §6 D1.
 */
import { wpRequestJson, WpEndpointError } from '@/lib/wp-endpoint';
import { APPOINTMENT_STATUS } from './appointments.repo';
import { recordCalendarIntent } from '@/services/integrations/google-event-sync.service';

export type CreateAppointmentInput = {
  clinicId: number;
  doctorId: number;
  patientId: number;
  /** `YYYY-MM-DD` in the appointment's own timezone. */
  startDate: string;
  /** `HH:MM:SS`. */
  startTime: string;
  endDate?: string;
  endTime?: string;
  /** IANA zone. Defaults to the WordPress site timezone if omitted. */
  timezone?: string;
  description?: string;
  serviceIds?: number[];
  /**
   * Defaults to PENDING, which deliberately suppresses the "booked" notification —
   * KiviCare withholds it until an appointment is confirmed/paid.
   */
  status?: number;
};

export type CreatedAppointment = {
  id: number;
  status: number;
  clinicId: number;
  doctorId: number;
  patientId: number;
  startDate: string;
  startTime: string;
  timezone: string;
  serviceIds: number[];
  /** Whether `kc_after_create_appointment` fired — false for PENDING bookings. */
  notified: boolean;
};

export type UpdateAppointmentInput = {
  startDate?: string;
  startTime?: string;
  endDate?: string;
  endTime?: string;
  description?: string;
  timezone?: string;
};

type CreateResponse = {
  id: number;
  status: number;
  clinic_id: number;
  doctor_id: number;
  patient_id: number;
  start_date: string;
  start_time: string;
  timezone: string;
  service_ids: number[];
  notified: boolean;
};

export async function createAppointment(
  input: CreateAppointmentInput,
): Promise<CreatedAppointment> {
  const res = await wpRequestJson<CreateResponse>('/appointments', {
    method: 'POST',
    body: {
      clinic_id: input.clinicId,
      doctor_id: input.doctorId,
      patient_id: input.patientId,
      start_date: input.startDate,
      start_time: input.startTime,
      end_date: input.endDate,
      end_time: input.endTime,
      timezone: input.timezone,
      description: input.description,
      service_ids: input.serviceIds ?? [],
      status: input.status ?? APPOINTMENT_STATUS.PENDING,
    },
  });

  if (typeof res?.id !== 'number' || !Number.isFinite(res.id)) {
    throw new WpEndpointError('Appointment create returned no id', 502);
  }

  // Catat niat Google Calendar di sini, bukan di tiap pemanggil.
  //
  // Lapis repositori ini adalah satu-satunya tempat yang dilewati SEMUA penulisan
  // janji — booking publik, pembayaran, sesi, pembatalan otomatis. Menaruhnya di
  // pemanggil berarti setiap jalur baru harus mengingatnya, dan yang lupa tidak
  // akan ketahuan sampai ada psikolog bertanya kenapa satu janji tidak muncul.
  // Fungsinya tidak pernah melempar: arah tulis gagal tidak boleh menggagalkan
  // pemesanan, dan rekonsiliasi berkala menyusul apa pun yang hilang di sini.
  await recordCalendarIntent({
    appointmentId: res.id,
    professionalId: res.doctor_id,
    status: res.status,
  });

  return {
    id: res.id,
    status: res.status,
    clinicId: res.clinic_id,
    doctorId: res.doctor_id,
    patientId: res.patient_id,
    startDate: res.start_date,
    startTime: res.start_time,
    timezone: res.timezone,
    serviceIds: res.service_ids ?? [],
    notified: Boolean(res.notified),
  };
}

export async function updateAppointment(
  appointmentId: number,
  input: UpdateAppointmentInput,
): Promise<{ id: number; updated: string[] }> {
  const res = await wpRequestJson<{ id: number; updated: string[] }>(`/appointments/${appointmentId}`, {
    method: 'PUT',
    body: {
      start_date: input.startDate,
      start_time: input.startTime,
      end_date: input.endDate,
      end_time: input.endTime,
      description: input.description,
      timezone: input.timezone,
    },
  });

  // Jam atau layanan berubah: acaranya harus ikut berubah. Status tidak
  // disertakan karena pemanggil tidak mengubahnya — biarkan dibaca dari janji.
  await recordCalendarIntent({ appointmentId });

  return res;
}

/** The row as the caller read it, which the plugin compares against before moving it. */
export type RescheduleExpected = {
  doctorId: number;
  clinicId: number;
  /** Raw KiviCare status (1 BOOKED, 2 PENDING). */
  status: number;
  startDate: string;
  startTime: string;
  endDate: string;
  endTime: string;
};

export type RescheduleInput = {
  /** `YYYY-MM-DD` in the appointment's own timezone. */
  startDate: string;
  /** `HH:MM:SS`. The session keeps its length; the plugin derives the end. */
  startTime: string;
  expected: RescheduleExpected;
  /** Who asked, for the outbox row (e.g. the actor's user id). */
  actor: string;
  requestId: string;
};

export type RescheduledAppointment = {
  id: number;
  startDate: string;
  startTime: string;
  endTime: string;
  /** False when moving its Meet/Calendar event failed; the plugin's sweep retries it. */
  syncOk: boolean;
  /** The online session link after the move (a Meet update can issue a new one), or null. */
  meetingUrl: string | null;
};

type RescheduleResponse = {
  id: number;
  start_date: string;
  start_time: string;
  end_date: string;
  end_time: string;
  sync?: { ok?: boolean; meeting_url?: string | null };
};

/**
 * Move an appointment to a new slot (praktiqu-endpoint 1.8.6). The plugin moves it under
 * the professional's schedule lock, refusing a taken slot (409 praktiqu_schedule_conflict)
 * and a row that changed since `expected` was read (409 praktiqu_schedule_stale), then
 * moves its Meet/Calendar event and KiviCare's own reminders.
 */
export async function rescheduleAppointment(
  appointmentId: number,
  input: RescheduleInput,
): Promise<RescheduledAppointment> {
  const e = input.expected;
  const res = await wpRequestJson<RescheduleResponse>(`/appointments/${appointmentId}/reschedule`, {
    method: 'POST',
    body: {
      start_date: input.startDate,
      start_time: input.startTime,
      expected: {
        doctor_id: e.doctorId,
        clinic_id: e.clinicId,
        status: e.status,
        start_date: e.startDate,
        start_time: e.startTime,
        end_date: e.endDate,
        end_time: e.endTime,
      },
      actor: input.actor,
      request_id: input.requestId,
    },
  });

  // Jamnya pindah: acara di Google Calendar psikolog harus ikut pindah. Tanpa ini
  // baris sinkronnya tetap "sudah sinkron" dan acaranya diam di jam lama sampai
  // pemeriksaan ulang rekonsiliasi (6 jam) — terbukti di produksi 2026-12-14,
  // janji 3436. Status tidak disertakan: memindah jadwal tidak mengubahnya, dan
  // `expected.status` adalah status yang dibaca pemanggil, bukan yang ada sekarang.
  // Hanya setelah plugin berhasil; penolakan (409) melempar sebelum sampai sini.
  await recordCalendarIntent({ appointmentId });

  return {
    id: res.id,
    startDate: res.start_date,
    startTime: res.start_time,
    endTime: res.end_time,
    syncOk: res.sync?.ok === true,
    meetingUrl: res.sync?.meeting_url ?? null,
  };
}

/** The payment a BOOKED status write confirms. */
export type ConfirmedPayment = {
  gateway: string;
  wcOrderId: number;
  transactionId: string | null;
};

/**
 * Change status. Use `cancelAppointment` rather than passing 0 here directly — the
 * ordinal is counter-intuitive enough to be worth naming.
 *
 * `payment` marks a BOOKED write as a paid booking being confirmed. On PENDING → BOOKED
 * the plugin then fires `kc_appointment_payment_completed`, which is what sends KiviCare's
 * booking emails to patient, professional and clinic — exactly once, even when two
 * callers confirm the same order at the same time. Without it a BOOKED write fires only
 * the generic status hook, and nobody is mailed.
 *
 * `expectStatus` (plugin 1.8.4) makes the write a compare-and-set: a row that no longer
 * has that status is left alone and the call throws a WpEndpointError that
 * isStatusConflict() recognises; a row already at `status` answers `claimed: false`.
 * Plugin 1.8.3 ignores it and writes as before.
 */
export async function setAppointmentStatus(
  appointmentId: number,
  status: number,
  payment?: ConfirmedPayment,
  opts: { expectStatus?: number } = {},
): Promise<{ id: number; status: number; cancelled: boolean; payment_confirmed?: boolean; claimed?: boolean }> {
  const res = await wpRequestJson<{
    id: number;
    status: number;
    cancelled: boolean;
    payment_confirmed?: boolean;
    claimed?: boolean;
  }>(`/appointments/${appointmentId}/status`, {
    method: 'POST',
    body: {
      status,
      ...(payment
        ? {
            payment: {
              gateway: payment.gateway,
              wc_order_id: payment.wcOrderId,
              transaction_id: payment.transactionId ?? '',
            },
          }
        : {}),
      ...(opts.expectStatus !== undefined ? { expect_status: opts.expectStatus } : {}),
    },
  });

  // Status yang DIKEMBALIKAN, bukan yang diminta. Dengan `expectStatus` plugin
  // bisa menolak klaimnya dan membiarkan barisnya apa adanya; mencatat status
  // yang kita minta akan menulis niat untuk perubahan yang tidak pernah terjadi.
  await recordCalendarIntent({ appointmentId, status: res.status });

  return res;
}

/** The plugin's answer to an `expectStatus` the row no longer had (409). */
export function isStatusConflict(err: unknown): boolean {
  return err instanceof WpEndpointError && err.code === 'praktiqu_status_conflict';
}

/**
 * Cancel an appointment.
 *
 * CANCELLED is 0, not 1. An earlier port wrote 1 here, which is BOOKED — the
 * appointment stayed active and the slot was blocked permanently.
 */
export async function cancelAppointment(appointmentId: number) {
  return setAppointmentStatus(appointmentId, APPOINTMENT_STATUS.CANCELLED);
}
