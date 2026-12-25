/**
 * Session service — backed by `wp_kc_appointments`, not the shadow tables.
 *
 * A session IS a KiviCare appointment. Our schema carried TWO copies of that table
 * (`sessions_booking` and `appointments`); neither should exist. See
 * docs/architecture/shadow-tables-audit.md.
 *
 *  - Reads  → `repositories/wp/sessions.repo.ts`
 *  - Writes → `repositories/wp/appointments.write.ts` → plugin REST, because
 *             `kc_after_create_appointment` has five listeners (booking email, Pro
 *             custom fields, followup scheduling) and cancellation drives the
 *             cancellation email and telemed teardown.
 *
 * Ids are `number`. Statuses are KiviCare's five — see sessions.repo.ts for why
 * COMPLETED and REJECTED are gone.
 *
 * Two things the shadow table stored have no KiviCare column, and are NOT faked:
 * the `checkedInAt`/`checkedOutAt` timestamps are simply gone (KiviCare records only
 * the status), and the cancellation reason now lives in the audit log, which is
 * app-native and stays.
 */

import { logging } from '@/lib/logging';
import { isWpSlotTaken } from '@/lib/wp-endpoint';
import { resolveKcActor, type KcActor } from '@/services/billing/kc-actor';
import type { Actor } from '@/lib/auth';
import {
  SESSION_STATUS,
  canTransition,
  findSessionById,
  listSessions as listSessionRows,
  listSessionsByIds,
  normaliseStatus,
  setSessionStatusDirect,
  toKcStatus,
  type SessionRow,
  type SessionStatus,
} from '@/repositories/wp/sessions.repo';
import {
  cancelAppointment,
  createAppointment,
  setAppointmentStatus,
} from '@/repositories/wp/appointments.write';
import { appointmentIdsInClinic, findConflictingAppointments } from '@/repositories/wp/appointments.repo';
import { listServicesForDoctor } from '@/repositories/wp/services.repo';
import { PROFESSIONAL_STATUS, findDoctorById } from '@/repositories/wp/doctors.repo';
import { CLIENT_STATUS, findPatientById } from '@/repositories/wp/patients.repo';
import { isOffOn, listClinicOffDays, listDoctorOffDays } from '@/repositories/wp/off-days.repo';
import { syncSessionReminders } from './reminder-schedule';
import { withMeetingUrls } from './meeting-url';
import { APPROVAL_STATE, findApproval, findApprovals } from '@/services/approval/store';
import { closeOpenOrdersOnCancel } from '@/services/payments/close-orders-on-cancel';
import { flagRefundOnCancel, type Canceller } from '@/services/payments/refund-on-cancel';
import { findSessionByAppointment } from '@/repositories/package-purchases.repo';
import { settlePackageSessionSafe } from '@/services/packages/session-hooks';
import { pushApprovalRequested, pushCancelled, pushConfirmed, pushNewSession } from '@/services/push/events';
import { pushConfig } from '@/services/push/vapid';
import {
  approveAwaiting,
  completeApproval,
  holdForApproval,
  isBeingConfirmed,
  rejectAwaiting,
  shouldHoldForApproval,
  toPublicApprovalView,
  withApprovals,
  type ApprovalView,
  type PublicApprovalView,
} from '@/services/approval/service';

export { SESSION_STATUS, canTransition, normaliseStatus };
export type { SessionStatus };

/* ------------------------------------------------------------------ */
/* Errors                                                              */
/* ------------------------------------------------------------------ */

export class SessionServiceError extends Error {
  constructor(
    public code: string,
    message: string,
    public status = 400,
  ) {
    super(message);
    this.name = 'SessionServiceError';
  }
}

/* ------------------------------------------------------------------ */
/* Shapes                                                              */
/* ------------------------------------------------------------------ */

export interface Session {
  id: number;
  clinicId: number;
  professionalId: number;
  clientId: number;
  /** `YYYY-MM-DD` local clinic date. */
  slotDate: string | null;
  /** `HH:MM:SS` local clinic time. */
  startTime: string | null;
  endTime: string | null;
  timezone: string;
  status: SessionStatus;
  serviceIds: number[];
  description: string | null;
  createdAt: Date;
}

export interface SessionWithRelations extends Session {
  professionalName: string;
  clientName: string;
  clientEmail: string;
  /**
   * The psychologist-approval record, when this booking was paid for a psychologist who
   * approves their own bookings. Null for every other booking. See services/approval.
   * Staff get the whole view; a client only the public one (`forActor`).
   */
  approval?: ApprovalView | PublicApprovalView | null;
  /**
   * Tautan Meet dari acara Google janji ini (`google_calendar_event_sync.hangoutLink`);
   * null bila tidak ada. Hanya diisi oleh GET /sessions dan GET /sessions/{id}.
   */
  meetingUrl?: string | null;
}

export interface PaginatedResponse<T> {
  data: T[];
  pagination: { currentPage: number; totalPages: number; totalItems: number; itemsPerPage: number };
}

export type CalendarView = 'day' | 'week' | 'month';

export interface CalendarResponse {
  view: CalendarView;
  date: string;
  sessions: Array<{
    id: number;
    slotDate: string | null;
    startTime: string | null;
    endTime: string | null;
    client: string;
    status: SessionStatus;
    statusColor: string;
    professionalId: number;
    professionalName: string;
  }>;
}

/** UI badge colours, one per remaining status. */
export const STATUS_COLOR: Record<SessionStatus, string> = {
  PENDING: '#eab308',
  BOOKED: '#22c55e',
  CHECK_IN: '#3b82f6',
  CHECK_OUT: '#8b5cf6',
  CANCELLED: '#6b7280',
};

export interface CreateSessionInput {
  clientId: number;
  professionalId: number;
  serviceId: number;
  clinicId?: number;
  /** `YYYY-MM-DD`. */
  slotDate: string;
  /** `HH:MM:SS` local clinic time. */
  startTime: string;
}

export interface SessionListFilters {
  page?: number;
  limit?: number;
  professionalId?: number;
  clientId?: number;
  /** Clinic filter — narrows the actor's scope, never widens it. */
  practiceId?: number;
  status?: string;
  dateFrom?: string;
  dateTo?: string;
}

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^\d{2}:\d{2}:\d{2}$/;

function toSession(r: SessionRow): SessionWithRelations {
  return { ...r };
}

function addMinutes(time: string, minutes: number): string {
  const [h, m] = time.split(':').map(Number);
  const total = h * 60 + m + minutes;
  return `${String(Math.floor(total / 60) % 24).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}:00`;
}

/**
 * The clinic an actor is confined to; `null` means unrestricted (SUPER_ADMIN).
 *
 * A scoped actor with no clinic resolves to `-1`, a clinic id that matches nothing,
 * rather than to "no filter" — the latter would widen an access boundary to every
 * clinic in the install.
 */
function actorClinic(kc: KcActor): number | null {
  if (kc.actor.role === 'SUPER_ADMIN') return null;
  return kc.clinicId === null ? -1 : Number(kc.clinicId);
}

const STAFF_ROLES: readonly string[] = ['SUPER_ADMIN', 'CLINIC_ADMIN', 'RECEPTIONIST'];

function assertCanRead(kc: KcActor, s: SessionRow): void {
  const role = kc.actor.role;
  if (role === 'SUPER_ADMIN') return;

  if (role === 'PROFESSIONAL') {
    if (s.professionalId === Number(kc.wpUserId)) return;
    throw new SessionServiceError('forbidden', 'Not authorized', 403);
  }
  if (role === 'CLIENT') {
    if (s.clientId === Number(kc.wpUserId)) return;
    throw new SessionServiceError('forbidden', 'Not authorized', 403);
  }
  // Clinic staff, scoped to their own clinic.
  if (kc.clinicId !== null && s.clinicId === Number(kc.clinicId)) return;
  throw new SessionServiceError('forbidden', 'Not authorized for this clinic', 403);
}

/**
 * Sessions as this actor may see them. A client's token reaches these endpoints for their
 * own sessions, but the staff approval view carries the internal reject reason, staff
 * names and order numbers (spec §2), so a client gets the public view instead. The one
 * place that decides; every return of sessions with `approval` passes through here.
 */
function forActor<S extends { approval: ApprovalView | null }>(
  actor: Actor,
  sessions: S[],
): Array<Omit<S, 'approval'> & { approval: ApprovalView | PublicApprovalView | null }> {
  if (actor.role !== 'CLIENT') return sessions;
  return sessions.map((s) => ({ ...s, approval: s.approval ? toPublicApprovalView(s.approval) : null }));
}

export async function loadForActor(kc: KcActor, id: number): Promise<SessionRow> {
  const s = await findSessionById(id);
  if (!s) throw new SessionServiceError('not_found', 'Session not found', 404);
  assertCanRead(kc, s);
  return s;
}

/**
 * Reject a booking that falls on a closed day.
 *
 * A full-day closure blocks it outright; a time-specific one blocks only its own range,
 * so the caller's slot may still be fine. Treating a partial closure as a full one
 * would refuse bookable slots.
 */
export async function assertNotOffDay(
  professionalId: number,
  clinicId: number,
  date: string,
  startTime: string,
  endTime: string,
): Promise<void> {
  const [doctorOff, clinicOff] = await Promise.all([
    listDoctorOffDays(BigInt(professionalId), { from: date, to: date }),
    listClinicOffDays(BigInt(clinicId), { from: date, to: date }),
  ]);

  const covering = [...doctorOff, ...clinicOff].filter((o) => isOffOn(o, date));
  if (covering.some((o) => !o.timeSpecific)) {
    throw new SessionServiceError('unavailable', 'The professional is unavailable on that date', 400);
  }

  const start = addMinutes(startTime, 0);
  for (const o of covering) {
    if (o.timeSpecific && o.startTime && o.endTime) {
      // Half-open overlap, matching the slot generator.
      if (o.startTime < endTime && o.endTime > start) {
        throw new SessionServiceError('unavailable', 'That time is blocked on this date', 400);
      }
    }
  }
}

/* ------------------------------------------------------------------ */
/* Create                                                              */
/* ------------------------------------------------------------------ */

export interface CreateArgs {
  actor: Actor;
  input: CreateSessionInput;
  /** Staff bookings skip the pending queue and land BOOKED. */
  forceBooked?: boolean;
}

export async function createSession(args: CreateArgs): Promise<SessionWithRelations> {
  const { actor, input } = args;
  const kc = await resolveKcActor(actor);

  const isStaff = ['RECEPTIONIST', 'CLINIC_ADMIN', 'SUPER_ADMIN'].includes(actor.role);
  const isClient = actor.role === 'CLIENT';
  if (!isStaff && !isClient) {
    throw new SessionServiceError('forbidden', 'Only clients and staff can create sessions', 403);
  }

  if (!DATE_RE.test(input.slotDate)) {
    throw new SessionServiceError('invalid_date', 'slotDate must be YYYY-MM-DD', 422);
  }
  if (!TIME_RE.test(input.startTime)) {
    throw new SessionServiceError('invalid_time', 'startTime must be HH:MM:SS', 422);
  }

  if (isClient && input.clientId !== Number(kc.wpUserId)) {
    throw new SessionServiceError('forbidden', 'Clients can only book for themselves', 403);
  }

  const client = await findPatientById(BigInt(input.clientId));
  if (!client) throw new SessionServiceError('not_found', 'Client not found', 404);
  if (client.status !== CLIENT_STATUS.ACTIVE) {
    throw new SessionServiceError(
      'account_inactive',
      'Account inactive. Please contact the practice.',
      403,
    );
  }

  const professional = await findDoctorById(BigInt(input.professionalId));
  if (!professional || professional.status !== PROFESSIONAL_STATUS.ACTIVE) {
    throw new SessionServiceError('professional_inactive', 'Professional is not available', 400);
  }

  const clinicId = input.clinicId ?? (kc.clinicId !== null ? Number(kc.clinicId) : undefined);
  if (!clinicId) {
    throw new SessionServiceError('missing_clinic', 'clinicId is required', 400);
  }
  if (isStaff && kc.clinicId !== null && clinicId !== Number(kc.clinicId)) {
    throw new SessionServiceError('forbidden', 'Not authorized for this clinic', 403);
  }

  // The doctor's own mapping carries the duration that actually applies, which is also
  // what the patient is charged for.
  const assigned = await listServicesForDoctor({
    doctorId: BigInt(input.professionalId),
    clinicId: BigInt(clinicId),
  });
  const service = assigned.find((s) => Number(s.serviceId) === input.serviceId && s.isActive);
  if (!service) {
    throw new SessionServiceError(
      'service_unavailable',
      'Service is not offered by this professional',
      400,
    );
  }
  const endTime = addMinutes(input.startTime, service.durationMinutes ?? 30);

  await assertNotOffDay(input.professionalId, clinicId, input.slotDate, input.startTime, endTime);

  const clashes = await findConflictingAppointments({
    doctorId: BigInt(input.professionalId),
    date: input.slotDate,
    startTime: input.startTime,
    endTime,
  });
  if (clashes.length > 0) {
    throw new SessionServiceError('slot_taken', 'That slot is no longer available', 409);
  }

  // Staff bookings are confirmed; a client's own booking waits for approval. This also
  // decides whether KiviCare sends the "booked" email — it withholds it for PENDING.
  const status = args.forceBooked || isStaff ? SESSION_STATUS.BOOKED : SESSION_STATUS.PENDING;

  const created = await createAppointment({
    clinicId,
    doctorId: input.professionalId,
    patientId: input.clientId,
    startDate: input.slotDate,
    startTime: input.startTime,
    endDate: input.slotDate,
    endTime,
    serviceIds: [input.serviceId],
    status: toKcStatus(status),
  }).catch((err: unknown) => {
    // Another booking took the slot after the check above; the plugin re-checks it
    // under the professional's schedule lock. Same answer as that check.
    if (isWpSlotTaken(err)) {
      throw new SessionServiceError('slot_taken', 'That slot is no longer available', 409);
    }
    throw err;
  });

  await logging.audit('session.created', {
    userId: actor.id,
    resource: 'session',
    resourceId: String(created.id),
    action: 'session.created',
    metadata: { status, clinicId, professionalId: input.professionalId, clientId: input.clientId },
  });

  const row = await findSessionById(created.id);
  if (!row) {
    throw new SessionServiceError(
      'readback_failed',
      'Session was created but could not be read back',
      502,
    );
  }

  // Staf membuat sesi langsung BOOKED; klien membuatnya PENDING. syncSessionReminders
  // memutuskan dari row.status, jadi kail ini tidak perlu tahu bedanya.
  await syncSessionReminders(row);
  if (row.status === SESSION_STATUS.BOOKED) {
    void pushNewSession(row, isStaff ? 'staff' : 'client', { role: actor.role, wpUserId: Number(kc.wpUserId) });
  }

  return toSession(row);
}

/* ------------------------------------------------------------------ */
/* Read                                                                */
/* ------------------------------------------------------------------ */

export async function getSession(actor: Actor, id: number): Promise<SessionWithRelations> {
  const kc = await resolveKcActor(actor);
  const [session] = forActor(
    actor,
    await withMeetingUrls(await withApprovals([toSession(await loadForActor(kc, id))])),
  );
  return session;
}

export async function listSessions(
  actor: Actor,
  filters: SessionListFilters,
): Promise<PaginatedResponse<SessionWithRelations>> {
  const kc = await resolveKcActor(actor);
  const page = filters.page ?? 1;
  const limit = filters.limit ?? 20;

  const query: Parameters<typeof listSessionRows>[0] = {
    page,
    perPage: limit,
    dateFrom: filters.dateFrom,
    dateTo: filters.dateTo,
  };

  // A professional or client sees only their own rows, whatever the query asks for.
  // `practiceId` is ignored for them too: the FE derives it from a psychologist's first
  // clinic mapping, so honouring it would hide their sessions at any other clinic.
  if (actor.role === 'PROFESSIONAL') {
    query.professionalId = Number(kc.wpUserId);
  } else if (actor.role === 'CLIENT') {
    query.clientId = Number(kc.wpUserId);
  } else {
    const clinic = actorClinic(kc);
    if (clinic !== null) query.clinicId = clinic;
    // A scoped actor asking for another clinic gets nothing rather than a 403, the same
    // answer as asking for a professional who is not theirs.
    if (filters.practiceId !== undefined) {
      query.clinicId = clinic === null || clinic === filters.practiceId ? filters.practiceId : -1;
    }
    if (filters.professionalId !== undefined) query.professionalId = filters.professionalId;
    if (filters.clientId !== undefined) query.clientId = filters.clientId;
  }

  if (filters.status) {
    const s = normaliseStatus(filters.status);
    if (!s) {
      throw new SessionServiceError('invalid_status', `Unknown status "${filters.status}"`, 422);
    }
    query.statuses = [s];
  }

  const { items, total } = await listSessionRows(query);

  return {
    data: forActor(actor, await withMeetingUrls(await withApprovals(items.map(toSession)))),
    pagination: {
      currentPage: page,
      totalPages: Math.max(1, Math.ceil(total / limit)),
      totalItems: total,
      itemsPerPage: limit,
    },
  };
}

export async function listPendingForProfessional(
  actor: Actor,
  professionalId?: number,
): Promise<SessionWithRelations[]> {
  const kc = await resolveKcActor(actor);
  const query: Parameters<typeof listSessionRows>[0] = {
    page: 1,
    perPage: 200,
    statuses: [SESSION_STATUS.PENDING],
  };

  // A professional always sees their own queue, never another's. Staff see a
  // professional's queue only at their own clinic, so naming a professional from
  // another clinic yields nothing.
  if (actor.role === 'PROFESSIONAL') {
    query.professionalId = Number(kc.wpUserId);
  } else if (STAFF_ROLES.includes(actor.role)) {
    query.professionalId = professionalId ?? Number(kc.wpUserId);
    const clinic = actorClinic(kc);
    if (clinic !== null) query.clinicId = clinic;
  } else {
    throw new SessionServiceError('forbidden', 'Not authorized', 403);
  }

  const { items } = await listSessionRows(query);
  // The pending queue holds both unpaid bookings and paid ones waiting for approval;
  // `approval` is what tells them apart.
  return forActor(actor, await withApprovals(items.map(toSession)));
}

/* ------------------------------------------------------------------ */
/* Transitions                                                         */
/* ------------------------------------------------------------------ */

export interface TransitionArgs {
  actor: Actor;
  sessionId: number;
  target: SessionStatus;
  reason?: string;
  /**
   * Set by POST /sessions/:id/reject. For a paid booking that waits for its psychologist
   * a rejection is a decision with its own rules (who may, the client's mail, the refund);
   * a plain cancel of the same booking is not.
   */
  intent?: 'reject';
}

export async function reread(actor: Actor, sessionId: number): Promise<SessionWithRelations> {
  const updated = await findSessionById(sessionId);
  if (!updated) throw new SessionServiceError('not_found', 'Session not found', 404);
  const [session] = forActor(actor, await withApprovals([toSession(updated)]));
  return session;
}

export async function transitionSession(args: TransitionArgs): Promise<SessionWithRelations> {
  const { actor, sessionId, target, reason, intent } = args;
  const kc = await resolveKcActor(actor);
  const row = await loadForActor(kc, sessionId);
  const by = { role: actor.role, wpUserId: Number(kc.wpUserId) };

  const isOwningProfessional =
    actor.role === 'PROFESSIONAL' && row.professionalId === Number(kc.wpUserId);
  const isAdmin = actor.role === 'SUPER_ADMIN' || actor.role === 'CLINIC_ADMIN';

  if (target === SESSION_STATUS.BOOKED && !isAdmin && !isOwningProfessional) {
    throw new SessionServiceError('forbidden', 'Not authorized to approve', 403);
  }
  if (
    (target === SESSION_STATUS.CHECK_IN || target === SESSION_STATUS.CHECK_OUT) &&
    !isAdmin &&
    actor.role !== 'RECEPTIONIST' &&
    !isOwningProfessional
  ) {
    throw new SessionServiceError('forbidden', 'Not authorized to change attendance', 403);
  }

  if (!canTransition(row.status, target)) {
    throw new SessionServiceError(
      'invalid_transition',
      `Cannot transition session from ${row.status} to ${target}`,
      400,
    );
  }
  // A stale reject must not cancel an approved, paid booking as a plain cancel.
  if (intent === 'reject' && row.status !== SESSION_STATUS.PENDING) {
    throw new SessionServiceError('invalid_transition', 'Only a pending booking can be rejected', 400);
  }

  // A PENDING booking may be paid and waiting for its psychologist (session_approvals).
  // Approving or rejecting it is a decision with its own rules — services/approval.
  const approval = row.status === SESSION_STATUS.PENDING ? await findApproval(sessionId) : null;

  if (approval?.state === APPROVAL_STATE.AWAITING && (target === SESSION_STATUS.BOOKED || intent === 'reject')) {
    if (!isAdmin && !isOwningProfessional) {
      throw new SessionServiceError('forbidden', 'Not authorized to decide this booking', 403);
    }
    const actorWpUserId = Number(kc.wpUserId);
    if (target === SESSION_STATUS.BOOKED) await approveAwaiting({ actor, actorWpUserId, row, approval });
    else await rejectAwaiting({ actor, actorWpUserId, row, reason: reason ?? '' });
    return reread(actor, sessionId);
  }

  if (approval?.state === APPROVAL_STATE.APPROVED && target === SESSION_STATUS.BOOKED) {
    // An earlier approval claimed the record but never reached the plugin.
    await completeApproval(approval);
    return reread(actor, sessionId);
  }

  if (target === SESSION_STATUS.CANCELLED && isBeingConfirmed(row.status, approval)) {
    // Approved, and the confirmation has not reached WordPress yet. A cancel or a reject
    // now would drop the money with no refund flag. It clears in moments.
    throw new SessionServiceError(
      'approval_already_decided',
      'This booking was approved and is being confirmed; reload it',
      409,
    );
  }

  if (
    target === SESSION_STATUS.BOOKED &&
    (approval?.state === APPROVAL_STATE.REJECTED || approval?.state === APPROVAL_STATE.CANCELLED)
  ) {
    // Decided against, but the CANCELLED write has not landed yet. Booking it now would
    // book a session whose money is already on the refund list.
    throw new SessionServiceError(
      'approval_already_decided',
      `This booking was already ${approval.state}; reload it`,
      409,
    );
  }

  if (
    target === SESSION_STATUS.BOOKED &&
    approval === null &&
    (await shouldHoldForApproval(row)) &&
    // A package session staff scheduled never waits for approval (spec 2026-12-18 decision 4).
    // It is PENDING only because writing BOOKED failed when it was scheduled.
    (await findSessionByAppointment(sessionId))?.origin !== 'staff'
  ) {
    // "Mark as paid" for a psychologist who approves their own bookings: the payment is
    // now known, so the booking joins their queue instead of skipping it — unless the
    // session has already started, in which case it is booked as before.
    const held = await holdForApproval({ row, paymentOrderId: null, actorId: actor.id });
    if (held) void pushApprovalRequested(row, by);
    await logging.audit('session.marked_paid', {
      userId: actor.id,
      resource: 'session',
      resourceId: String(sessionId),
      action: 'session.marked_paid',
      metadata: { heldForApproval: true },
    });
    return reread(actor, sessionId);
  }

  // Through the plugin, so KiviCare's cancellation email and telemed teardown fire.
  await setAppointmentStatus(sessionId, toKcStatus(target));

  // The reason has no column in wp_kc_appointments, so it lives here. The audit log is
  // app-native and stays, which is why collapsing REJECTED into CANCELLED does not lose
  // the "why".
  await logging.audit('session.status_changed', {
    userId: actor.id,
    resource: 'session',
    resourceId: String(sessionId),
    action: 'session.status_changed',
    metadata: { from: row.status, to: target, reason: reason ?? null },
  });

  const updated = await findSessionById(sessionId);
  if (!updated) throw new SessionServiceError('not_found', 'Session not found', 404);

  // Persetujuan menjadwalkan, pembatalan membersihkan. Booking tamu lahir PENDING dan
  // lewat sini saat disetujui, jadi ia tidak butuh kail sendiri.
  await syncSessionReminders(updated);

  // Paket sesi: kuota kembali atau terpakai menurut batas waktu (spec 2026-12-08 §4).
  if (target === SESSION_STATUS.CANCELLED) await settlePackageSessionSafe(sessionId, 'cancelled');
  if (target === SESSION_STATUS.CHECK_OUT) await settlePackageSessionSafe(sessionId, 'checked_out');

  // A paid booking cancelled — waiting for its psychologist, approved, or never needing
  // approval: the money is in, so it joins the refund list and the clinic admin is told.
  if (target === SESSION_STATUS.CANCELLED) {
    const refundOwed = await flagRefundOnCancel(sessionId, { userId: actor.id, ...by });
    // An unpaid booking: its payment link must stop working, or the client can still pay it.
    await closeOpenOrdersOnCancel(sessionId);
    // A client dropping their own unpaid booking is no news: nobody was told of it. One that
    // staff drop may be a manual booking its psychologist was told of.
    const unheardOf = actor.role === 'CLIENT' && row.status === SESSION_STATUS.PENDING && approval === null;
    if (!unheardOf) void pushCancelled([{ row: updated, refundOwed }], by);
  }
  if (row.status === SESSION_STATUS.PENDING && target === SESSION_STATUS.BOOKED) void pushConfirmed(updated, by, 'paid');

  const [session] = forActor(actor, await withApprovals([toSession(updated)]));
  return session;
}

/* ------------------------------------------------------------------ */
/* Calendar                                                            */
/* ------------------------------------------------------------------ */

function rangeForView(view: CalendarView, date: string): { from: string; to: string } {
  const d = new Date(`${date}T00:00:00Z`);
  if (view === 'day') return { from: date, to: date };

  if (view === 'week') {
    // Weeks start Monday, matching KiviCare's day slugs.
    const dow = (d.getUTCDay() + 6) % 7;
    const start = new Date(d);
    start.setUTCDate(d.getUTCDate() - dow);
    const end = new Date(start);
    end.setUTCDate(start.getUTCDate() + 6);
    return { from: start.toISOString().slice(0, 10), to: end.toISOString().slice(0, 10) };
  }

  const start = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1));
  const end = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0));
  return { from: start.toISOString().slice(0, 10), to: end.toISOString().slice(0, 10) };
}

export async function getCalendar(
  actor: Actor,
  view: CalendarView,
  date: string,
  professionalId: number | null,
): Promise<CalendarResponse> {
  if (!DATE_RE.test(date)) {
    throw new SessionServiceError('invalid_date', 'date must be YYYY-MM-DD', 422);
  }
  const kc = await resolveKcActor(actor);
  const { from, to } = rangeForView(view, date);

  const query: Parameters<typeof listSessionRows>[0] = {
    page: 1,
    perPage: 200,
    dateFrom: from,
    dateTo: to,
  };

  if (actor.role === 'PROFESSIONAL') {
    query.professionalId = Number(kc.wpUserId);
  } else if (['SUPER_ADMIN', 'CLINIC_ADMIN', 'RECEPTIONIST'].includes(actor.role)) {
    const clinic = actorClinic(kc);
    if (clinic !== null) query.clinicId = clinic;
    if (professionalId !== null) query.professionalId = professionalId;
  } else {
    throw new SessionServiceError('forbidden', 'Not authorized', 403);
  }

  const { items } = await listSessionRows(query);

  return {
    view,
    date,
    sessions: items.map((s) => ({
      id: s.id,
      slotDate: s.slotDate,
      startTime: s.startTime,
      endTime: s.endTime,
      client: s.clientName,
      status: s.status,
      statusColor: STATUS_COLOR[s.status],
      professionalId: s.professionalId,
      professionalName: s.professionalName,
    })),
  };
}

/* ------------------------------------------------------------------ */
/* Maintenance                                                         */
/* ------------------------------------------------------------------ */

/**
 * Cancel PENDING sessions that fall on a newly-created off day.
 *
 * Uses the direct status write rather than the plugin: this can touch many rows at
 * once and firing a cancellation notification per row would flood the patient. The
 * audit entries are the record instead.
 */
export async function invalidatePendingForOffDay(
  professionalId: number,
  slotDate: string,
): Promise<number> {
  if (!DATE_RE.test(slotDate)) {
    throw new SessionServiceError('invalid_date', 'slotDate must be YYYY-MM-DD', 422);
  }

  const { items } = await listSessionRows({
    page: 1,
    perPage: 200,
    professionalId,
    date: slotDate,
    statuses: [SESSION_STATUS.PENDING],
  });

  // A PENDING booking with an approval record is PAID and waits for its psychologist.
  // Cancelling it here would drop money silently; it stays in the queue to be decided.
  const held = await findApprovals(items.map((s) => s.id));
  const unpaid = items.filter((s) => !held.has(s.id));

  for (const s of unpaid) {
    await setSessionStatusDirect(s.id, SESSION_STATUS.CANCELLED);
    await logging.audit('session.status_changed', {
      userId: null,
      resource: 'session',
      resourceId: String(s.id),
      action: 'session.status_changed',
      metadata: {
        from: SESSION_STATUS.PENDING,
        to: SESSION_STATUS.CANCELLED,
        reason: 'Professional unavailable (off-day updated)',
        system: true,
      },
    });
  }

  return unpaid.length;
}

/**
 * Cancel sessions in bulk.
 *
 * Sequential and through the plugin, so each cancellation fires KiviCare's hooks.
 * Failures are counted rather than thrown, so one bad id cannot abandon the batch.
 */
/**
 * Of `ids`, the sessions a bulk action by this actor may NOT touch — the same clinic rule
 * `assertCanRead` applies to one session. SUPER_ADMIN touches any; clinic staff only their
 * own clinic's, and staff with no clinic none. An id that does not exist counts as
 * outside, so the answer does not reveal which ids exist elsewhere.
 */
export async function sessionIdsOutsideScope(actor: Actor, ids: number[]): Promise<number[]> {
  if (actor.role === 'SUPER_ADMIN') return [];
  if (actor.role !== 'CLINIC_ADMIN' && actor.role !== 'RECEPTIONIST') return ids;
  const kc = await resolveKcActor(actor);
  if (kc.clinicId === null) return ids;
  const inClinic = await appointmentIdsInClinic(ids, kc.clinicId);
  return ids.filter((id) => !inClinic.has(id));
}

/**
 * Of `ids`, the bookings approved and still being confirmed (isBeingConfirmed). One
 * approval lookup for all of them; the sessions are read only for the APPROVED ones,
 * since an approved booking that is BOOKED cancels like any other.
 */
async function idsBeingConfirmed(ids: number[]): Promise<Set<number>> {
  const approvals = await findApprovals(ids);
  const approved = [...approvals.values()]
    .filter((a) => a.state === APPROVAL_STATE.APPROVED)
    .map((a) => a.appointmentId);
  if (approved.length === 0) return new Set();
  const rows = await listSessionsByIds(approved);
  return new Set(rows.filter((r) => isBeingConfirmed(r.status, approvals.get(r.id))).map((r) => r.id));
}

/**
 * Of `ids`, the bookings that are still PENDING or BOOKED: the ones whose cancellation is news.
 * Read before the batch, because afterwards every one reads CANCELLED, including those that
 * already were. Only the notification needs it, so it costs nothing while that is off and a
 * failed read never stops the cancelling.
 */
async function activeBeforeCancel(ids: number[]): Promise<Map<number, SessionRow>> {
  if (!pushConfig()) return new Map();
  try {
    const rows = await listSessionsByIds(ids);
    return new Map(rows.filter((r) => canTransition(r.status, SESSION_STATUS.CANCELLED)).map((r) => [r.id, r]));
  } catch (err) {
    await logging.error('bulk cancel: the bookings could not be read, so nobody is notified', err, { resource: 'session' });
    return new Map();
  }
}

export async function bulkCancelSessions(ids: number[], by: Canceller | null = null): Promise<number> {
  const canceller = by ?? { userId: null, wpUserId: null, role: 'SYSTEM' };
  const confirming = await idsBeingConfirmed(ids);
  const active = await activeBeforeCancel(ids);
  const news: { row: SessionRow; refundOwed: boolean }[] = [];
  let cancelled = 0;
  for (const id of ids) {
    // Skipped, and so not counted: the same answer as a cancel that failed.
    if (confirming.has(id)) continue;
    try {
      await cancelAppointment(id);
      cancelled += 1;
    } catch {
      // Counted, not thrown — the returned number is the caller's signal.
      continue;
    }
    await settlePackageSessionSafe(id, 'cancelled');
    // A paid booking now has money to return. A failure here is logged, not thrown: the
    // cancellation itself already happened.
    const refundOwed = await flagRefundOnCancel(id, canceller).catch(async (err) => {
      await logging.error('bulk cancel: flagging the refund failed', err, {
        resource: 'session',
        resourceId: String(id),
      });
      return false;
    });
    await closeOpenOrdersOnCancel(id);
    const row = active.get(id);
    if (row) news.push({ row, refundOwed });
    active.delete(id); // the same id twice in one request is still one booking
  }
  if (news.length > 0) void pushCancelled(news, canceller);
  return cancelled;
}

/* ------------------------------------------------------------------ */
/* Export                                                              */
/* ------------------------------------------------------------------ */

export interface SessionExportParams {
  /** Honoured for SUPER_ADMIN only; clinic staff are confined to their own clinic. */
  clinicId?: number;
  professionalId?: number;
  status?: SessionStatus;
  dateFrom?: string;
  dateTo?: string;
}

const EXPORT_PAGE = 200;

export async function exportSessions(
  actor: Actor,
  params: SessionExportParams,
): Promise<SessionWithRelations[]> {
  if (!STAFF_ROLES.includes(actor.role)) {
    throw new SessionServiceError('forbidden', 'Not authorized', 403);
  }
  const kc = await resolveKcActor(actor);
  const clinicId = actorClinic(kc) ?? params.clinicId;

  const out: SessionWithRelations[] = [];
  for (let page = 1; ; page += 1) {
    const { items, total } = await listSessionRows({
      page,
      perPage: EXPORT_PAGE,
      clinicId,
      professionalId: params.professionalId,
      statuses: params.status ? [params.status] : undefined,
      dateFrom: params.dateFrom,
      dateTo: params.dateTo,
    });
    out.push(...items.map(toSession));
    // items.length === 0 also guards a total that shrinks mid-sweep.
    if (items.length === 0 || out.length >= total) break;
  }
  return out;
}
