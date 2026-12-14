/**
 * Every appointment write records a Google Calendar intent.
 *
 * `appointments.write.ts` is the one layer every appointment write goes through, so
 * that is where the intent is recorded — not in each caller. A writer that forgets it
 * leaves `google_calendar_event_sync` claiming "synced" while the psikolog's event sits
 * at the old state, and only reconciliation's 6-hour re-verify ever notices.
 *
 * That is exactly what happened to `rescheduleAppointment` (staff "Pindah jadwal"):
 * booking 3436 was moved 06:00 → 07:00 on production on 2026-12-14 and its event stayed
 * at 06:00, because the hourly sweep had nothing marked dirty.
 *
 * The first test pins the module's exports, so a NEW writer fails here until it is given
 * a case below — and with it, the intent check.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const wp = vi.hoisted(() => ({ wpRequestJson: vi.fn() }));
vi.mock('@/lib/wp-endpoint', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/wp-endpoint')>()),
  ...wp,
}));

const sync = vi.hoisted(() => ({ recordCalendarIntent: vi.fn() }));
vi.mock('@/services/integrations/google-event-sync.service', () => sync);

import { WpEndpointError } from '@/lib/wp-endpoint';
import * as writes from '@/repositories/wp/appointments.write';

const APPOINTMENT = 3436;

const EXPECTED = {
  doctorId: 34,
  clinicId: 3,
  status: 1,
  startDate: '2026-12-15',
  startTime: '06:00:00',
  endDate: '2026-12-15',
  endTime: '07:00:00',
};

/** Each writer, with the plugin answer a successful call gets. */
const WRITERS: Record<string, { reply: unknown; call: () => Promise<unknown> }> = {
  createAppointment: {
    reply: {
      id: APPOINTMENT,
      status: 1,
      clinic_id: 3,
      doctor_id: 34,
      patient_id: 900,
      start_date: '2026-12-15',
      start_time: '06:00:00',
      timezone: 'Asia/Jakarta',
      service_ids: [],
      notified: true,
    },
    call: () =>
      writes.createAppointment({
        clinicId: 3,
        doctorId: 34,
        patientId: 900,
        startDate: '2026-12-15',
        startTime: '06:00:00',
      }),
  },
  updateAppointment: {
    reply: { id: APPOINTMENT, updated: ['start_time'] },
    call: () => writes.updateAppointment(APPOINTMENT, { startTime: '07:00:00' }),
  },
  rescheduleAppointment: {
    reply: {
      id: APPOINTMENT,
      start_date: '2026-12-15',
      start_time: '07:00:00',
      end_date: '2026-12-15',
      end_time: '08:00:00',
      sync: { ok: true, meeting_url: null },
    },
    call: () =>
      writes.rescheduleAppointment(APPOINTMENT, {
        startDate: '2026-12-15',
        startTime: '07:00:00',
        expected: EXPECTED,
        actor: 'wpu_24',
        requestId: 'req-1',
      }),
  },
  setAppointmentStatus: {
    reply: { id: APPOINTMENT, status: 1, cancelled: false },
    call: () => writes.setAppointmentStatus(APPOINTMENT, 1),
  },
  cancelAppointment: {
    reply: { id: APPOINTMENT, status: 0, cancelled: true },
    call: () => writes.cancelAppointment(APPOINTMENT),
  },
};

/** Exports that write nothing, and why they need no intent. */
const NOT_WRITERS: Record<string, string> = {
  isStatusConflict: 'classifies an error; no request',
};

beforeEach(() => {
  vi.clearAllMocks();
  sync.recordCalendarIntent.mockResolvedValue(undefined);
});

describe('appointments.write — every writer records a calendar intent', () => {
  it('knows every exported function, so a new writer cannot skip the intent unnoticed', () => {
    const exported = Object.entries(writes)
      .filter(([, v]) => typeof v === 'function')
      .map(([k]) => k)
      .sort();
    const known = [...Object.keys(WRITERS), ...Object.keys(NOT_WRITERS)].sort();

    expect(exported).toEqual(known);
  });

  it.each(Object.keys(WRITERS))('%s records an intent for the appointment it wrote', async (name) => {
    const w = WRITERS[name];
    wp.wpRequestJson.mockResolvedValue(w.reply);

    await w.call();

    expect(sync.recordCalendarIntent).toHaveBeenCalledTimes(1);
    expect(sync.recordCalendarIntent.mock.calls[0][0]).toMatchObject({ appointmentId: APPOINTMENT });
    // After the write, never before: an intent read by the sweep before the plugin
    // moved the row would write the old time and mark it synced.
    expect(wp.wpRequestJson.mock.invocationCallOrder[0]).toBeLessThan(
      sync.recordCalendarIntent.mock.invocationCallOrder[0],
    );
  });

  it('rescheduleAppointment leaves the status to be read from the row', async () => {
    wp.wpRequestJson.mockResolvedValue(WRITERS.rescheduleAppointment.reply);

    await WRITERS.rescheduleAppointment.call();

    // A move does not change status. Passing the `expected` status would record the
    // one the caller read, not the one the row has now.
    expect(sync.recordCalendarIntent).toHaveBeenCalledWith({ appointmentId: APPOINTMENT });
  });

  it('a reschedule the plugin refuses records no intent and still throws', async () => {
    wp.wpRequestJson.mockRejectedValue(
      new WpEndpointError('slot taken', 409, 'praktiqu_schedule_conflict'),
    );

    await expect(WRITERS.rescheduleAppointment.call()).rejects.toBeInstanceOf(WpEndpointError);
    expect(sync.recordCalendarIntent).not.toHaveBeenCalled();
  });
});
