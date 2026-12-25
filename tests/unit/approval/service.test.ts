/**
 * services/approval/service.ts — the decisions, with every boundary mocked.
 *
 * The store is mocked function by function, so these tests pin what the service asks the
 * store to do (claim, revert, mark) and in which order relative to the appointment write.
 * The store's own SQL is pinned by tests/integration/approval/approval-store.test.ts.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { verifyApprovalToken } from '@/lib/public/approval-token';
import { SESSION_STATUS, type SessionRow } from '@/repositories/wp/sessions.repo';
import type { ApprovalRecord } from '@/services/approval/store';
import { WpEndpointError } from '@/lib/wp-endpoint';

const store = vi.hoisted(() => ({
  findApproval: vi.fn(),
  findApprovals: vi.fn(),
  insertAwaiting: vi.fn(),
  claimDecision: vi.fn(),
  revertDecision: vi.fn(),
  markRefundDone: vi.fn(),
  listUnsettled: vi.fn(),
  listApprovals: vi.fn(),
  countApprovals: vi.fn(),
  userNames: vi.fn(),
  paymentOrdersByIds: vi.fn(),
  findWpUserContact: vi.fn(),
  cancelApproved: vi.fn(),
}));
vi.mock('@/services/approval/store', async (orig) => ({
  ...(await orig<typeof import('@/services/approval/store')>()),
  ...store,
}));

const writes = vi.hoisted(() => ({
  setAppointmentStatus: vi.fn(),
  cancelAppointment: vi.fn(),
  createAppointment: vi.fn(),
}));
vi.mock('@/repositories/wp/appointments.write', async (orig) => ({
  ...(await orig<typeof import('@/repositories/wp/appointments.write')>()),
  ...writes,
}));

const sessions = vi.hoisted(() => ({
  findSessionById: vi.fn(),
  listSessionsByIds: vi.fn(),
  setSessionStatusDirect: vi.fn(),
}));
vi.mock('@/repositories/wp/sessions.repo', async (orig) => ({
  ...(await orig<typeof import('@/repositories/wp/sessions.repo')>()),
  findSessionById: (...a: unknown[]) => sessions.findSessionById(...a),
  listSessionsByIds: (...a: unknown[]) => sessions.listSessionsByIds(...a),
  setSessionStatusDirect: (...a: unknown[]) => sessions.setSessionStatusDirect(...a),
}));

vi.mock('@/repositories/wp/services.repo', () => ({
  findServiceById: async () => ({ name: 'Konseling Individu' }),
}));

const clinics = vi.hoisted(() => ({ findClinicById: vi.fn() }));
vi.mock('@/repositories/wp/clinics.repo', () => clinics);

const jobsClient = vi.hoisted(() => ({ jobs: { enqueue: vi.fn(), cancel: vi.fn() } }));
vi.mock('@/lib/jobs/client', () => jobsClient);

const email = vi.hoisted(() => ({ sendEmail: vi.fn() }));
vi.mock('@/lib/email', () => email);

const log = vi.hoisted(() => ({
  logging: { audit: vi.fn(), warn: vi.fn(), error: vi.fn(), activity: vi.fn(), system: vi.fn() },
}));
vi.mock('@/lib/logging', () => log);

const schedule = vi.hoisted(() => ({ syncSessionReminders: vi.fn() }));
vi.mock('@/services/session/reminder-schedule', async (orig) => ({
  ...(await orig<typeof import('@/services/session/reminder-schedule')>()),
  syncSessionReminders: (...a: unknown[]) => schedule.syncSessionReminders(...a),
}));

const bahasa = vi.hoisted(() => ({ findPatientLanguage: vi.fn() }));
vi.mock('@/repositories/wp/patient-language.repo', () => bahasa);

const kc = vi.hoisted(() => ({ resolveKcActor: vi.fn() }));
vi.mock('@/services/billing/kc-actor', () => kc);

const settings = vi.hoisted(() => ({ requiresApproval: vi.fn() }));
vi.mock('@/services/approval/settings', async (orig) => ({
  ...(await orig<typeof import('@/services/approval/settings')>()),
  requiresApproval: (...a: unknown[]) => settings.requiresApproval(...a),
}));

const push = vi.hoisted(() => ({ pushConfirmed: vi.fn(), pushRejected: vi.fn() }));
vi.mock('@/services/push/events', () => push);

import {
  approvalViews,
  approveAwaiting,
  closeOnCancel,
  completeApproval,
  finishRejection,
  getApprovalItem,
  holdForApproval,
  listQueue,
  markRefunded,
  notifyFinishedRejection,
  publicApprovalView,
  rejectAwaiting,
  settleExternal,
  shouldHoldForApproval,
  toPublicApprovalView,
  withApprovals,
} from '@/services/approval/service';

const NOW = new Date('2026-10-20T03:00:00.000Z'); // Selasa 10:00 WIB
const PSIKOLOG = { id: 'u_psi', role: 'PROFESSIONAL', practiceId: null } as const;
const ADMIN = { id: 'u_admin', role: 'CLINIC_ADMIN', practiceId: null } as const;
const ORDER = {
  id: 'po_1',
  gateway: 'xendit',
  wcOrderId: 49863,
  transactionId: 'tx_9',
  expectedAmount: 350000,
  chargedAmount: 350000,
  chargedCurrency: 'IDR',
};

function row(over: Partial<SessionRow> = {}): SessionRow {
  return {
    id: 7,
    clinicId: 4,
    professionalId: 34,
    clientId: 522,
    professionalName: 'Dianda Psikolog',
    clientName: 'Ada Lovelace',
    clientEmail: 'ada@contoh.test',
    professionalEmail: 'dianda@klinik.test',
    slotDate: '2026-10-22', // Kamis 10:00 WIB = 2026-10-22T03:00Z
    startTime: '10:00:00',
    endTime: '11:00:00',
    timezone: 'Asia/Jakarta',
    status: SESSION_STATUS.PENDING,
    serviceIds: [3],
    description: null,
    createdAt: new Date('2026-10-19T00:00:00Z'),
    ...over,
  };
}

function record(over: Partial<ApprovalRecord> = {}): ApprovalRecord {
  return {
    appointmentId: 7,
    doctorWpUserId: 34,
    clinicId: 4,
    paymentOrderId: 'po_1',
    state: 'AWAITING',
    requestedAt: new Date('2026-10-20T02:00:00.000Z'),
    decidedAt: null,
    decidedBy: null,
    rejectReason: null,
    refundStatus: 'NONE',
    refundedAt: null,
    refundedBy: null,
    refundNote: null,
    lastReminderAt: null,
    escalatedAt: null,
    ...over,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  process.env.APP_PUBLIC_URL = 'https://appointment.praktiqu.test';
  store.findApproval.mockResolvedValue(record());
  bahasa.findPatientLanguage.mockResolvedValue('id');
  store.findApprovals.mockResolvedValue(new Map());
  store.insertAwaiting.mockResolvedValue(true);
  store.claimDecision.mockResolvedValue(true);
  store.revertDecision.mockResolvedValue(undefined);
  store.markRefundDone.mockResolvedValue(true);
  store.listUnsettled.mockResolvedValue([]);
  store.listApprovals.mockResolvedValue({ items: [], total: 0 });
  store.countApprovals.mockResolvedValue({ awaiting: 0, refundNeeded: 0 });
  store.userNames.mockResolvedValue(new Map([['u_admin', 'Rina Admin']]));
  store.paymentOrdersByIds.mockResolvedValue(new Map([['po_1', ORDER]]));
  store.findWpUserContact.mockResolvedValue({ email: 'admin@klinik.test', name: 'Rina Admin' });
  store.cancelApproved.mockResolvedValue(true);
  writes.setAppointmentStatus.mockResolvedValue({ id: 7, status: 1, cancelled: false });
  sessions.findSessionById.mockResolvedValue(row({ status: SESSION_STATUS.BOOKED }));
  sessions.listSessionsByIds.mockResolvedValue([]);
  sessions.setSessionStatusDirect.mockResolvedValue(true);
  clinics.findClinicById.mockResolvedValue({
    id: 4n,
    name: 'Klinik Sehat',
    email: 'halo@klinik.test',
    telephone: '0221234567',
    clinicAdminId: 24n,
  });
  email.sendEmail.mockResolvedValue({ ok: true });
  jobsClient.jobs.enqueue.mockResolvedValue(true);
  jobsClient.jobs.cancel.mockResolvedValue(undefined);
  schedule.syncSessionReminders.mockResolvedValue(undefined);
  kc.resolveKcActor.mockResolvedValue({ actor: ADMIN, wpUserId: 24n, clinicId: 4n });
  settings.requiresApproval.mockResolvedValue(true);
  // Tidak pernah selesai: tes di berkas ini macet bila ada yang menunggunya. Notifikasi tidak boleh menahan jawaban.
  for (const f of Object.values(push)) f.mockReturnValue(new Promise(() => {}));
});

describe('holdForApproval', () => {
  it('creates the record, schedules the first reminder and mails client and psychologist', async () => {
    expect(await holdForApproval({ row: row(), paymentOrderId: 'po_1', now: NOW })).toBe(true);

    expect(store.insertAwaiting).toHaveBeenCalledWith({
      appointmentId: 7,
      doctorWpUserId: 34,
      clinicId: 4,
      paymentOrderId: 'po_1',
      now: NOW,
    });
    // Session 48 h away: the first run is a day later.
    expect(jobsClient.jobs.enqueue).toHaveBeenCalledWith({
      hook: 'praktiqu_approval_reminder',
      runAt: new Date('2026-10-21T03:00:00.000Z'),
      args: { appointmentId: 7 },
    });
    const sent = email.sendEmail.mock.calls.map(([m]) => (m as { to: string }).to);
    expect(sent).toEqual(['ada@contoh.test', 'dianda@klinik.test']);
    expect((email.sendEmail.mock.calls[1][0] as { html: string }).html).toContain(
      'https://appointment.praktiqu.test/dashboard/persetujuan/7',
    );
    const html = (email.sendEmail.mock.calls[1][0] as { html: string }).html;
    const found = html.match(/https:\/\/appointment\.praktiqu\.test\/persetujuan\/t\/([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)"/);
    expect(found).not.toBeNull();
    expect(verifyApprovalToken(found![1])).toEqual({ appointmentId: 7, doctorWpUserId: 34 });
    expect(html).toContain(`/persetujuan/t/${found![1]}?aksi=tolak`);
    expect(log.logging.audit).toHaveBeenCalledWith(
      'session.approval_requested',
      expect.objectContaining({ resourceId: '7' }),
    );
    expect(log.logging.error).not.toHaveBeenCalled();
  });

  it('the reminder job could not be scheduled: still held and mailed, and the gap is logged as an error', async () => {
    jobsClient.jobs.enqueue.mockResolvedValue(false);

    expect(await holdForApproval({ row: row(), paymentOrderId: 'po_1', now: NOW })).toBe(true);

    expect(email.sendEmail).toHaveBeenCalledTimes(2);
    expect(log.logging.error).toHaveBeenCalledWith(
      'approval: the reminder job could not be scheduled',
      undefined,
      {
        resource: 'session',
        resourceId: '7',
        metadata: { hook: 'praktiqu_approval_reminder', runAt: '2026-10-21T03:00:00.000Z' },
      },
    );
  });

  it('a record that already exists: no job, no mail', async () => {
    store.insertAwaiting.mockResolvedValue(false);

    expect(await holdForApproval({ row: row(), paymentOrderId: 'po_1', now: NOW })).toBe(false);

    expect(jobsClient.jobs.enqueue).not.toHaveBeenCalled();
    expect(email.sendEmail).not.toHaveBeenCalled();
  });
});

describe('client mails follow the patient language', () => {
  it('hold: the client gets English, the psychologist Indonesian', async () => {
    bahasa.findPatientLanguage.mockResolvedValue('en');

    await holdForApproval({ row: row(), paymentOrderId: 'po_1', now: NOW });

    expect(bahasa.findPatientLanguage).toHaveBeenCalledWith(522);
    const [klien, psikolog] = email.sendEmail.mock.calls.map(([m]) => m as { to: string; subject: string });
    expect(klien.subject).toBe('Payment received — waiting for the psychologist to confirm');
    expect(psikolog.subject).toMatch(/^Booking baru menunggu persetujuan Anda/);
  });

  it('rejection: English, and a clinic without a name reads "the clinic"', async () => {
    bahasa.findPatientLanguage.mockResolvedValue('en');
    clinics.findClinicById.mockResolvedValue(null);

    await notifyFinishedRejection(
      record({ state: 'REJECTED', decidedBy: 'u_psi', rejectReason: 'x', refundStatus: 'NEEDED' }),
      row(),
    );

    const sent = email.sendEmail.mock.calls[0][0] as { subject: string; text: string };
    expect(sent.subject).toBe('Your session time could not be accepted');
    expect(sent.text).toContain('refunded by the clinic.');
  });
});

describe('shouldHoldForApproval', () => {
  it('the switch is on and the session is ahead: hold', async () => {
    expect(await shouldHoldForApproval(row(), NOW)).toBe(true);
    expect(settings.requiresApproval).toHaveBeenCalledWith(34);
  });

  it('the switch is off: no hold', async () => {
    settings.requiresApproval.mockResolvedValue(false);
    expect(await shouldHoldForApproval(row(), NOW)).toBe(false);
  });

  it('the session has already started: no hold, whatever the switch says', async () => {
    // Held now it would be overdue at once, and an overdue request can only be rejected.
    expect(await shouldHoldForApproval(row({ slotDate: '2026-10-19' }), NOW)).toBe(false);
    expect(await shouldHoldForApproval(row({ slotDate: '2026-10-20', startTime: '10:00:00' }), NOW)).toBe(false);
  });
});

describe('approveAwaiting', () => {
  it('claims, books with the payment, cancels the reminder and schedules session reminders', async () => {
    await approveAwaiting({ actor: PSIKOLOG as never, actorWpUserId: 34, row: row(), approval: record(), now: NOW });

    expect(store.claimDecision).toHaveBeenCalledWith(7, { state: 'APPROVED', decidedBy: 'u_psi', decidedAt: NOW });
    // Only over PENDING: a cancellation that landed after the claim must not become BOOKED.
    expect(writes.setAppointmentStatus).toHaveBeenCalledWith(
      7,
      1,
      { gateway: 'xendit', wcOrderId: 49863, transactionId: 'tx_9' },
      { expectStatus: 2 },
    );
    expect(jobsClient.jobs.cancel).toHaveBeenCalledWith({ hook: 'praktiqu_approval_reminder', args: { appointmentId: 7 } });
    expect(schedule.syncSessionReminders).toHaveBeenCalledWith(row({ status: SESSION_STATUS.BOOKED }));
    expect(log.logging.audit).toHaveBeenCalledWith(
      'session.approval_decided',
      expect.objectContaining({ metadata: expect.objectContaining({ decision: 'APPROVED', onBehalf: false }) }),
    );
  });

  it('a booking marked paid by hand has no order: booked without payment data', async () => {
    await approveAwaiting({ actor: PSIKOLOG as never, actorWpUserId: 34, row: row(), approval: record({ paymentOrderId: null }), now: NOW });

    expect(writes.setAppointmentStatus).toHaveBeenCalledWith(7, 1, undefined, { expectStatus: 2 });
  });

  it('an admin approving is recorded as on behalf of the psychologist', async () => {
    await approveAwaiting({ actor: ADMIN as never, actorWpUserId: 24, row: row(), approval: record(), now: NOW });

    expect(log.logging.audit).toHaveBeenCalledWith(
      'session.approval_decided',
      expect.objectContaining({ metadata: expect.objectContaining({ onBehalf: true }) }),
    );
  });

  it('a psychologist approving their own booking as clinic owner is not on behalf of anyone', async () => {
    // Owner mode turns the psychologist into their clinic's CLINIC_ADMIN on this route.
    await approveAwaiting({ actor: ADMIN as never, actorWpUserId: 34, row: row(), approval: record(), now: NOW });

    expect(log.logging.audit).toHaveBeenCalledWith(
      'session.approval_decided',
      expect.objectContaining({ metadata: expect.objectContaining({ onBehalf: false }) }),
    );
  });

  it('refuses once the session has started, before claiming anything', async () => {
    await expect(
      approveAwaiting({ actor: PSIKOLOG as never, actorWpUserId: 34, row: row({ slotDate: '2026-10-19' }), approval: record(), now: NOW }),
    ).rejects.toMatchObject({ code: 'session_already_started', status: 422 });

    expect(store.claimDecision).not.toHaveBeenCalled();
  });

  it('a lost race answers 409 naming who decided, and writes nothing', async () => {
    store.claimDecision.mockResolvedValue(false);
    store.findApproval.mockResolvedValue(record({ state: 'REJECTED', decidedBy: 'u_admin' }));

    const err = await approveAwaiting({ actor: PSIKOLOG as never, actorWpUserId: 34, row: row(), approval: record(), now: NOW }).catch(
      (e: unknown) => e,
    );

    expect(err).toMatchObject({ code: 'approval_already_decided', status: 409 });
    expect((err as Error).message).toContain('Rina Admin');
    expect(writes.setAppointmentStatus).not.toHaveBeenCalled();
  });

  it('a failed plugin write undoes the claim and answers 502', async () => {
    writes.setAppointmentStatus.mockRejectedValue(new Error('plugin down'));
    sessions.findSessionById.mockResolvedValue(row({ status: SESSION_STATUS.PENDING }));

    await expect(
      approveAwaiting({ actor: PSIKOLOG as never, actorWpUserId: 34, row: row(), approval: record(), now: NOW }),
    ).rejects.toMatchObject({ code: 'upstream_failed', status: 502 });

    expect(store.revertDecision).toHaveBeenCalledWith(7, 'APPROVED', 'u_psi');
    expect(schedule.syncSessionReminders).not.toHaveBeenCalled();
  });

  it('the plugin committed but its answer was lost: the booking IS confirmed, the claim stays', async () => {
    writes.setAppointmentStatus.mockRejectedValue(new Error('socket hang up'));
    sessions.findSessionById.mockResolvedValue(row({ status: SESSION_STATUS.BOOKED }));

    await approveAwaiting({ actor: PSIKOLOG as never, actorWpUserId: 34, row: row(), approval: record(), now: NOW });

    expect(store.revertDecision).not.toHaveBeenCalled();
    expect(jobsClient.jobs.cancel).toHaveBeenCalledWith({ hook: 'praktiqu_approval_reminder', args: { appointmentId: 7 } });
    expect(schedule.syncSessionReminders).toHaveBeenCalledWith(row({ status: SESSION_STATUS.BOOKED }));
    expect(log.logging.audit).toHaveBeenCalledWith(
      'session.approval_decided',
      expect.objectContaining({ metadata: expect.objectContaining({ decision: 'APPROVED' }) }),
    );
  });

  describe('the plugin finds the appointment no longer PENDING (409 praktiqu_status_conflict)', () => {
    const conflict = () => new WpEndpointError('status 409', 409, 'praktiqu_status_conflict');

    it('cancelled meanwhile: the record moves to CANCELLED with a refund, and the approver gets 409', async () => {
      writes.setAppointmentStatus.mockRejectedValue(conflict());
      sessions.findSessionById.mockResolvedValue(row({ status: SESSION_STATUS.CANCELLED }));

      await expect(
        approveAwaiting({ actor: PSIKOLOG as never, actorWpUserId: 34, row: row(), approval: record(), now: NOW }),
      ).rejects.toMatchObject({ code: 'booking_cancelled', status: 409 });

      expect(store.cancelApproved).toHaveBeenCalledWith(7, NOW);
      expect(store.revertDecision).not.toHaveBeenCalled();
      expect(jobsClient.jobs.cancel).toHaveBeenCalledWith({ hook: 'praktiqu_approval_reminder', args: { appointmentId: 7 } });
      expect(log.logging.audit).toHaveBeenCalledWith('session.approval_cancelled', {
        userId: null,
        resource: 'session',
        resourceId: '7',
        action: 'session.approval_cancelled',
        metadata: { refundStatus: 'NEEDED', raced: true, approvedBy: 'u_psi' },
      });
      expect(log.logging.audit).not.toHaveBeenCalledWith('session.approval_decided', expect.anything());
      expect(schedule.syncSessionReminders).not.toHaveBeenCalled();
    });

    it('booked already (an earlier call whose answer was lost): confirmed as usual', async () => {
      writes.setAppointmentStatus.mockRejectedValue(conflict());
      sessions.findSessionById.mockResolvedValue(row({ status: SESSION_STATUS.BOOKED }));

      await approveAwaiting({ actor: PSIKOLOG as never, actorWpUserId: 34, row: row(), approval: record(), now: NOW });

      expect(store.cancelApproved).not.toHaveBeenCalled();
      expect(store.revertDecision).not.toHaveBeenCalled();
      expect(schedule.syncSessionReminders).toHaveBeenCalledWith(row({ status: SESSION_STATUS.BOOKED }));
      expect(log.logging.audit).toHaveBeenCalledWith(
        'session.approval_decided',
        expect.objectContaining({ metadata: expect.objectContaining({ decision: 'APPROVED' }) }),
      );
    });

    it('checked out meanwhile (a bill settled): the approval stands, no session reminders, a warning', async () => {
      writes.setAppointmentStatus.mockRejectedValue(conflict());
      sessions.findSessionById.mockResolvedValue(row({ status: SESSION_STATUS.CHECK_OUT }));

      await approveAwaiting({ actor: PSIKOLOG as never, actorWpUserId: 34, row: row(), approval: record(), now: NOW });

      expect(store.cancelApproved).not.toHaveBeenCalled();
      expect(store.revertDecision).not.toHaveBeenCalled();
      expect(jobsClient.jobs.cancel).toHaveBeenCalledWith({ hook: 'praktiqu_approval_reminder', args: { appointmentId: 7 } });
      expect(schedule.syncSessionReminders).not.toHaveBeenCalled();
      expect(log.logging.warn).toHaveBeenCalled();
      expect(log.logging.audit).toHaveBeenCalledWith(
        'session.approval_decided',
        expect.objectContaining({ metadata: expect.objectContaining({ decision: 'APPROVED' }) }),
      );
    });
  });

  it('the plugin failed and the appointment cannot be read back: undone, 502', async () => {
    writes.setAppointmentStatus.mockRejectedValue(new Error('plugin down'));
    sessions.findSessionById.mockRejectedValue(new Error('db down'));

    await expect(
      approveAwaiting({ actor: PSIKOLOG as never, actorWpUserId: 34, row: row(), approval: record(), now: NOW }),
    ).rejects.toMatchObject({ code: 'upstream_failed', status: 502 });

    expect(store.revertDecision).toHaveBeenCalledWith(7, 'APPROVED', 'u_psi');
  });
});

describe('kabar notifikasi keputusan', () => {
  const byAdmin = { actor: ADMIN as never, actorWpUserId: 24, row: row(), now: NOW };
  const conflict = () => new WpEndpointError('no longer PENDING', 409, 'praktiqu_status_conflict');

  it('disetujui: dikabarkan sekali, sesudah WordPress menerimanya', async () => {
    await approveAwaiting({ ...byAdmin, approval: record() });

    expect(push.pushConfirmed.mock.calls).toEqual([[row(), { role: 'CLINIC_ADMIN', wpUserId: 24 }, 'approved']]);
    expect(push.pushConfirmed.mock.invocationCallOrder[0]).toBeGreaterThan(writes.setAppointmentStatus.mock.invocationCallOrder[0]);
    expect(push.pushRejected).not.toHaveBeenCalled();
  });

  it.each([
    ['kalah klaim', () => store.claimDecision.mockResolvedValue(false)],
    ['WordPress gagal', () => {
      writes.setAppointmentStatus.mockRejectedValue(new Error('plugin down'));
      sessions.findSessionById.mockResolvedValue(row({ status: SESSION_STATUS.PENDING }));
    }],
    ['keburu dibatalkan', () => {
      writes.setAppointmentStatus.mockRejectedValue(conflict());
      sessions.findSessionById.mockResolvedValue(row({ status: SESSION_STATUS.CANCELLED }));
    }],
  ])('tidak jadi disetujui (%s): diam', async (_nama, arrange) => {
    arrange();
    await expect(approveAwaiting({ ...byAdmin, approval: record() })).rejects.toThrow();
    expect(push.pushConfirmed).not.toHaveBeenCalled();
  });

  it('ditolak: dikabarkan sekali, sesudah statusnya tertulis, dengan uang yang harus kembali', async () => {
    await rejectAwaiting({ actor: PSIKOLOG as never, actorWpUserId: 34, row: row(), reason: 'x', now: NOW });

    expect(push.pushRejected.mock.calls).toEqual([[row(), { role: 'PROFESSIONAL', wpUserId: 34 }, true]]);
    expect(push.pushRejected.mock.invocationCallOrder[0]).toBeGreaterThan(sessions.setSessionStatusDirect.mock.invocationCallOrder[0]);
  });

  it('sesi paket yang ditolak: tidak ada uang yang harus kembali', async () => {
    paketHooks.isPackageAppointmentSafe.mockResolvedValueOnce(true);
    await rejectAwaiting({ ...byAdmin, reason: 'x' });
    expect(push.pushRejected).toHaveBeenCalledWith(row(), { role: 'CLINIC_ADMIN', wpUserId: 24 }, false);
  });

  it.each([
    ['kalah klaim', () => store.claimDecision.mockResolvedValue(false)],
    ['status gagal ditulis', () => sessions.setSessionStatusDirect.mockRejectedValue(new Error('db down'))],
  ])('tidak jadi ditolak (%s): diam', async (_nama, arrange) => {
    arrange();
    await expect(rejectAwaiting({ ...byAdmin, reason: 'x' })).rejects.toThrow();
    expect(push.pushRejected).not.toHaveBeenCalled();
  });

  it('jalur pemulihan diam: keputusannya sudah lama diambil', async () => {
    await completeApproval(record({ state: 'APPROVED', decidedBy: 'u_psi' }), NOW);
    await finishRejection(record({ state: 'REJECTED', decidedBy: 'u_psi', refundStatus: 'NEEDED' }));
    await settleExternal(7, SESSION_STATUS.CANCELLED, NOW);
    expect(push.pushConfirmed).not.toHaveBeenCalled();
    expect(push.pushRejected).not.toHaveBeenCalled();
  });
});

describe('completeApproval', () => {
  const APPROVED = record({ state: 'APPROVED', decidedBy: 'u_psi', decidedAt: NOW });

  it('books only over PENDING, then stops the reminder and schedules the session reminders', async () => {
    await completeApproval(APPROVED, NOW);

    expect(writes.setAppointmentStatus).toHaveBeenCalledWith(
      7,
      1,
      { gateway: 'xendit', wcOrderId: 49863, transactionId: 'tx_9' },
      { expectStatus: 2 },
    );
    expect(schedule.syncSessionReminders).toHaveBeenCalledWith(row({ status: SESSION_STATUS.BOOKED }));
  });

  it('cancelled before the approval reached WordPress: the record joins the refund list, nothing throws', async () => {
    writes.setAppointmentStatus.mockRejectedValue(new WpEndpointError('status 409', 409, 'praktiqu_status_conflict'));
    sessions.findSessionById.mockResolvedValue(row({ status: SESSION_STATUS.CANCELLED }));

    await completeApproval(APPROVED, NOW);

    expect(store.cancelApproved).toHaveBeenCalledWith(7, NOW);
    expect(schedule.syncSessionReminders).not.toHaveBeenCalled();
  });

  it('another failure still throws, for the caller to retry', async () => {
    writes.setAppointmentStatus.mockRejectedValue(new Error('plugin down'));

    await expect(completeApproval(APPROVED, NOW)).rejects.toThrow('plugin down');
    expect(store.cancelApproved).not.toHaveBeenCalled();
  });
});

describe('rejectAwaiting', () => {
  it('claims with the reason, cancels directly (no plugin mail) and mails the client without the reason', async () => {
    await rejectAwaiting({ actor: PSIKOLOG as never, actorWpUserId: 34, row: row(), reason: 'Di luar keahlian saya', now: NOW });

    expect(store.claimDecision).toHaveBeenCalledWith(7, {
      state: 'REJECTED',
      decidedBy: 'u_psi',
      decidedAt: NOW,
      rejectReason: 'Di luar keahlian saya',
    });
    expect(sessions.setSessionStatusDirect).toHaveBeenCalledWith(7, 'CANCELLED');
    expect(writes.setAppointmentStatus).not.toHaveBeenCalled();
    expect(jobsClient.jobs.cancel).toHaveBeenCalledWith({ hook: 'praktiqu_approval_reminder', args: { appointmentId: 7 } });

    expect(email.sendEmail).toHaveBeenCalledTimes(1);
    const sent = email.sendEmail.mock.calls[0][0] as { to: string; subject: string; text: string };
    expect(sent.to).toBe('ada@contoh.test');
    expect(sent.subject).toBe('Jadwal sesi Anda tidak dapat diterima');
    expect(sent.text).toContain('Klinik Sehat');
    expect(sent.text).not.toContain('Di luar keahlian');
  });

  it('on behalf follows who the actor is, not their role', async () => {
    await rejectAwaiting({ actor: ADMIN as never, actorWpUserId: 24, row: row(), reason: 'x', now: NOW });
    await rejectAwaiting({ actor: ADMIN as never, actorWpUserId: 34, row: row(), reason: 'x', now: NOW });

    const onBehalf = log.logging.audit.mock.calls
      .filter(([event]) => event === 'session.approval_decided')
      .map(([, ctx]) => (ctx as { metadata: { onBehalf: boolean } }).metadata.onBehalf);
    expect(onBehalf).toEqual([true, false]);
  });

  it('a lost race answers 409 and writes nothing', async () => {
    store.claimDecision.mockResolvedValue(false);
    store.findApproval.mockResolvedValue(record({ state: 'APPROVED', decidedBy: 'u_admin' }));

    await expect(
      rejectAwaiting({ actor: PSIKOLOG as never, actorWpUserId: 34, row: row(), reason: 'x', now: NOW }),
    ).rejects.toMatchObject({ code: 'approval_already_decided', status: 409 });

    expect(sessions.setSessionStatusDirect).not.toHaveBeenCalled();
  });

  it('a failed status write undoes the claim', async () => {
    sessions.setSessionStatusDirect.mockRejectedValue(new Error('db down'));

    await expect(
      rejectAwaiting({ actor: PSIKOLOG as never, actorWpUserId: 34, row: row(), reason: 'x', now: NOW }),
    ).rejects.toMatchObject({ code: 'status_write_failed', status: 500 });

    expect(store.revertDecision).toHaveBeenCalledWith(7, 'REJECTED', 'u_psi');
    expect(email.sendEmail).not.toHaveBeenCalled();
  });
});

describe('closeOnCancel', () => {
  it('closes an AWAITING record as CANCELLED and stops its reminders', async () => {
    expect(await closeOnCancel(7, 'u_admin', NOW)).toBe(true);

    expect(store.claimDecision).toHaveBeenCalledWith(7, { state: 'CANCELLED', decidedBy: 'u_admin', decidedAt: NOW });
    expect(jobsClient.jobs.cancel).toHaveBeenCalledWith({ hook: 'praktiqu_approval_reminder', args: { appointmentId: 7 } });
    expect(log.logging.audit).toHaveBeenCalledWith('session.approval_cancelled', expect.objectContaining({ resourceId: '7' }));
  });

  it('nothing to close: no job call', async () => {
    store.claimDecision.mockResolvedValue(false);

    expect(await closeOnCancel(7, null, NOW)).toBe(false);
    expect(jobsClient.jobs.cancel).not.toHaveBeenCalled();
  });
});

describe('settleExternal', () => {
  it('BOOKED outside the app: closes as APPROVED by nobody', async () => {
    await settleExternal(7, SESSION_STATUS.BOOKED, NOW);
    expect(store.claimDecision).toHaveBeenCalledWith(7, { state: 'APPROVED', decidedBy: null, decidedAt: NOW });
  });

  it('CANCELLED outside the app: closes as CANCELLED with a refund to make', async () => {
    await settleExternal(7, SESSION_STATUS.CANCELLED, NOW);
    expect(store.claimDecision).toHaveBeenCalledWith(7, { state: 'CANCELLED', decidedBy: null, decidedAt: NOW });
  });
});

describe('finishRejection', () => {
  const REJECTED = record({ state: 'REJECTED', decidedBy: 'u_psi', rejectReason: 'x', refundStatus: 'NEEDED' });

  it('writes the CANCELLED a rejection never got, directly and only over PENDING, and stops the reminders', async () => {
    expect(await finishRejection(REJECTED)).toBe(true);

    expect(sessions.setSessionStatusDirect).toHaveBeenCalledWith(7, 'CANCELLED', { from: 'PENDING' });
    expect(writes.setAppointmentStatus).not.toHaveBeenCalled();
    expect(store.claimDecision).not.toHaveBeenCalled();
    expect(jobsClient.jobs.cancel).toHaveBeenCalledWith({ hook: 'praktiqu_approval_reminder', args: { appointmentId: 7 } });
    // Nobody is mailed from here: a read finishes rejections too (see notifyFinishedRejection).
    expect(email.sendEmail).not.toHaveBeenCalled();
  });

  it('someone else moved the appointment first: false, and nothing else is done', async () => {
    sessions.setSessionStatusDirect.mockResolvedValue(false);

    expect(await finishRejection(REJECTED)).toBe(false);

    expect(jobsClient.jobs.cancel).not.toHaveBeenCalled();
    expect(log.logging.audit).not.toHaveBeenCalled();
  });
});

describe('notifyFinishedRejection', () => {
  it("writes the decision's audit and sends the client the mail rejectAwaiting never got to", async () => {
    await notifyFinishedRejection(
      record({ state: 'REJECTED', decidedBy: 'u_psi', rejectReason: 'Di luar keahlian saya', refundStatus: 'NEEDED' }),
      row(),
    );

    expect(log.logging.audit).toHaveBeenCalledWith('session.approval_decided', {
      userId: 'u_psi',
      resource: 'session',
      resourceId: '7',
      action: 'session.approval_decided',
      metadata: { decision: 'REJECTED', reason: 'Di luar keahlian saya', professionalId: 34, recovered: true },
    });
    expect(email.sendEmail).toHaveBeenCalledTimes(1);
    const sent = email.sendEmail.mock.calls[0][0] as { to: string; subject: string; text: string; template: string };
    expect(sent.to).toBe('ada@contoh.test');
    expect(sent.subject).toBe('Jadwal sesi Anda tidak dapat diterima');
    expect(sent.template).toBe('approval_client_rejected');
    expect(sent.text).toContain('Klinik Sehat');
    expect(sent.text).not.toContain('Di luar keahlian');
  });
});

describe('reconcile on read', () => {
  const REJECTED_8 = record({ appointmentId: 8, state: 'REJECTED', decidedBy: 'u_psi', rejectReason: 'x', refundStatus: 'NEEDED' });

  it('listQueue settles stranded records before it pages and counts', async () => {
    store.listUnsettled.mockResolvedValue([record(), REJECTED_8, record({ appointmentId: 9 }), record({ appointmentId: 10 })]);
    sessions.listSessionsByIds.mockResolvedValueOnce([
      row({ id: 7, status: SESSION_STATUS.CANCELLED }),
      row({ id: 8, status: SESSION_STATUS.PENDING }),
      row({ id: 9, status: SESSION_STATUS.CHECK_OUT }),
      row({ id: 10, status: SESSION_STATUS.PENDING }),
    ]);

    await listQueue(ADMIN as never, { filter: 'AWAITING', page: 1, limit: 20 }, NOW);

    expect(store.listUnsettled).toHaveBeenCalledWith({ clinicId: 4, doctorWpUserId: undefined });
    expect(sessions.listSessionsByIds).toHaveBeenNthCalledWith(1, [7, 8, 9, 10]);
    // Cancelled in KiviCare: CANCELLED with a refund to make.
    expect(store.claimDecision).toHaveBeenCalledWith(7, { state: 'CANCELLED', decidedBy: null, decidedAt: NOW });
    // A rejection whose CANCELLED write never landed: finished.
    expect(sessions.setSessionStatusDirect).toHaveBeenCalledWith(8, 'CANCELLED', { from: 'PENDING' });
    // Checked out (a bill settled): approved outside the app.
    expect(store.claimDecision).toHaveBeenCalledWith(9, { state: 'APPROVED', decidedBy: null, decidedAt: NOW });
    // Still waiting: left alone.
    expect(store.claimDecision).not.toHaveBeenCalledWith(10, expect.anything());
    expect(sessions.setSessionStatusDirect).toHaveBeenCalledTimes(1);

    const settledAt = store.claimDecision.mock.invocationCallOrder[0];
    expect(settledAt).toBeLessThan(store.listApprovals.mock.invocationCallOrder[0]);
    expect(settledAt).toBeLessThan(store.countApprovals.mock.invocationCallOrder[0]);
  });

  it('a failure while settling is logged and the queue still answers', async () => {
    store.listUnsettled.mockResolvedValue([REJECTED_8]);
    sessions.listSessionsByIds.mockResolvedValueOnce([row({ id: 8, status: SESSION_STATUS.PENDING })]);
    sessions.setSessionStatusDirect.mockRejectedValue(new Error('db down'));

    await expect(listQueue(ADMIN as never, { filter: 'AWAITING', page: 1, limit: 20 }, NOW)).resolves.toMatchObject({
      counts: { awaiting: 0, refundNeeded: 0 },
    });
    expect(log.logging.error).toHaveBeenCalled();
  });

  it('nothing unsettled: no session read for it', async () => {
    await listQueue(ADMIN as never, { filter: 'AWAITING', page: 1, limit: 20 }, NOW);

    expect(sessions.listSessionsByIds).toHaveBeenCalledTimes(1); // toItems only
  });

  it('getApprovalItem settles its one record before building the item', async () => {
    sessions.findSessionById.mockResolvedValue(row({ status: SESSION_STATUS.PENDING }));
    store.findApproval.mockResolvedValue(record({ state: 'REJECTED', decidedBy: 'u_psi', rejectReason: 'x', refundStatus: 'NEEDED' }));
    sessions.listSessionsByIds.mockResolvedValue([row({ status: SESSION_STATUS.PENDING })]);
    store.findApprovals.mockResolvedValue(new Map([[7, record({ state: 'REJECTED', refundStatus: 'NEEDED' })]]));

    await getApprovalItem(ADMIN as never, 7, NOW);

    expect(sessions.setSessionStatusDirect).toHaveBeenCalledWith(7, 'CANCELLED', { from: 'PENDING' });
    // A read finishes the rejection but mails nobody.
    expect(email.sendEmail).not.toHaveBeenCalled();
    expect(sessions.setSessionStatusDirect.mock.invocationCallOrder[0]).toBeLessThan(
      store.findApprovals.mock.invocationCallOrder[0],
    );
  });

  it('getApprovalItem: an AWAITING record whose appointment was booked in KiviCare is closed as approved', async () => {
    sessions.findSessionById.mockResolvedValue(row({ status: SESSION_STATUS.BOOKED }));
    store.findApproval.mockResolvedValue(record());
    sessions.listSessionsByIds.mockResolvedValue([row({ status: SESSION_STATUS.BOOKED })]);
    store.findApprovals.mockResolvedValue(new Map([[7, record({ state: 'APPROVED' })]]));

    await getApprovalItem(ADMIN as never, 7, NOW);

    expect(store.claimDecision).toHaveBeenCalledWith(7, { state: 'APPROVED', decidedBy: null, decidedAt: NOW });
  });
});

describe('markRefunded', () => {
  beforeEach(() => {
    sessions.findSessionById.mockResolvedValue(row({ status: SESSION_STATUS.CANCELLED }));
    store.findApproval.mockResolvedValue(record({ state: 'REJECTED', refundStatus: 'NEEDED' }));
  });

  it('a psychologist may not mark a refund', async () => {
    await expect(
      markRefunded({ actor: PSIKOLOG as never, appointmentId: 7, note: null, now: NOW }),
    ).rejects.toMatchObject({ code: 'forbidden', status: 403 });
    expect(store.markRefundDone).not.toHaveBeenCalled();
  });

  it("a clinic admin of another clinic may not either", async () => {
    kc.resolveKcActor.mockResolvedValue({ actor: ADMIN, wpUserId: 24n, clinicId: 9n });

    await expect(
      markRefunded({ actor: ADMIN as never, appointmentId: 7, note: null, now: NOW }),
    ).rejects.toMatchObject({ code: 'forbidden', status: 403 });
  });

  it('404 without an approval record', async () => {
    store.findApproval.mockResolvedValue(null);

    await expect(
      markRefunded({ actor: ADMIN as never, appointmentId: 7, note: null, now: NOW }),
    ).rejects.toMatchObject({ code: 'approval_not_found', status: 404 });
  });

  it('409 when there is no refund to mark', async () => {
    store.markRefundDone.mockResolvedValue(false);

    await expect(
      markRefunded({ actor: ADMIN as never, appointmentId: 7, note: null, now: NOW }),
    ).rejects.toMatchObject({ code: 'refund_not_needed', status: 409 });
  });

  it('marks it and answers the updated view', async () => {
    store.findApprovals.mockResolvedValue(
      new Map([
        [
          7,
          record({
            state: 'REJECTED',
            refundStatus: 'DONE',
            refundedBy: 'u_admin',
            refundedAt: NOW,
            refundNote: 'Transfer BCA 21/10',
          }),
        ],
      ]),
    );

    const view = await markRefunded({ actor: ADMIN as never, appointmentId: 7, note: 'Transfer BCA 21/10', now: NOW });

    expect(store.markRefundDone).toHaveBeenCalledWith(7, 'u_admin', 'Transfer BCA 21/10', NOW);
    expect(view).toMatchObject({ refundStatus: 'DONE', refundedByName: 'Rina Admin', refundNote: 'Transfer BCA 21/10' });
  });
});

describe('views', () => {
  it('approvalViews builds the staff view with names and payment', async () => {
    store.findApprovals.mockResolvedValue(
      new Map([
        [
          7,
          record({
            state: 'REJECTED',
            decidedBy: 'u_admin',
            decidedAt: NOW,
            rejectReason: 'Jadwal bentrok',
            refundStatus: 'NEEDED',
          }),
        ],
      ]),
    );

    const views = await approvalViews([row()], NOW);

    expect(views.get(7)).toEqual({
      state: 'REJECTED',
      requestedAt: '2026-10-20T02:00:00.000Z',
      decidedAt: NOW.toISOString(),
      decidedByName: 'Rina Admin',
      rejectReason: 'Jadwal bentrok',
      refundStatus: 'NEEDED',
      refundedAt: null,
      refundedByName: null,
      refundNote: null,
      isOverdue: false,
      payment: { gateway: 'xendit', wcOrderId: 49863, expectedAmount: 350000, chargedAmount: 350000, chargedCurrency: 'IDR' },
    });
  });

  it('isOverdue only for an AWAITING record whose session has started', async () => {
    store.findApprovals.mockResolvedValue(new Map([[7, record()]]));
    const past = row({ slotDate: '2026-10-19' });
    expect((await approvalViews([past], NOW)).get(7)!.isOverdue).toBe(true);

    store.findApprovals.mockResolvedValue(new Map([[7, record({ state: 'REJECTED' })]]));
    expect((await approvalViews([past], NOW)).get(7)!.isOverdue).toBe(false);
  });

  it('withApprovals sets null where there is no record', async () => {
    const [s] = await withApprovals([row()], NOW);
    expect(s.approval).toBeNull();
  });

  it('toPublicApprovalView keeps only what a client may see', async () => {
    store.findApprovals.mockResolvedValue(
      new Map([[7, record({ state: 'REJECTED', decidedBy: 'u_admin', decidedAt: NOW, rejectReason: 'rahasia', refundStatus: 'NEEDED' })]]),
    );
    const staff = (await approvalViews([row()], NOW)).get(7)!;

    expect(toPublicApprovalView(staff)).toEqual({
      state: 'REJECTED',
      requestedAt: '2026-10-20T02:00:00.000Z',
      decidedAt: NOW.toISOString(),
      refundStatus: 'NEEDED',
      isOverdue: false,
    });
  });

  it('publicApprovalView carries no names, reason or order', async () => {
    store.findApproval.mockResolvedValue(record({ state: 'REJECTED', rejectReason: 'rahasia', decidedBy: 'u_admin' }));

    const view = await publicApprovalView(row(), NOW);

    expect(Object.keys(view!).sort()).toEqual(['decidedAt', 'isOverdue', 'refundStatus', 'requestedAt', 'state']);
  });
});

// ── Paket sesi (spec 2026-12-08 §4): penolakan mengembalikan kuota, bukan uang ──
const paketHooks = vi.hoisted(() => ({
  isPackageAppointmentSafe: vi.fn(async () => false),
  settlePackageSessionSafe: vi.fn(async () => null),
}));
vi.mock('@/services/packages/session-hooks', () => paketHooks);

describe('rejectAwaiting untuk sesi paket', () => {
  it('klaim tanpa refund, kuota dikembalikan, email tanpa janji refund', async () => {
    paketHooks.isPackageAppointmentSafe.mockResolvedValueOnce(true);
    clinics.findClinicById.mockResolvedValue({ name: 'Klinik Sehat', email: 'klinik@sehat.test', telephone: null });

    await rejectAwaiting({ actor: PSIKOLOG as never, actorWpUserId: 34, row: row(), reason: 'x', now: NOW });

    expect(store.claimDecision).toHaveBeenCalledWith(
      7,
      { state: 'REJECTED', decidedBy: 'u_psi', decidedAt: NOW, rejectReason: 'x' },
      { refundOwed: false },
    );
    expect(paketHooks.settlePackageSessionSafe).toHaveBeenCalledWith(7, 'rejected', NOW);
    const sent = email.sendEmail.mock.calls[0][0] as { text: string };
    expect(sent.text).toContain('kembali ke kuota paket Anda');
    expect(sent.text).not.toContain('dikembalikan oleh');
  });
});

describe('settleExternal untuk sesi paket', () => {
  it('dibatalkan di luar aplikasi: kuota diselesaikan SEBELUM persetujuan ditutup', async () => {
    paketHooks.isPackageAppointmentSafe.mockResolvedValueOnce(true);
    const order: string[] = [];
    paketHooks.settlePackageSessionSafe.mockImplementationOnce(async () => { order.push('settle'); return null; });
    store.claimDecision.mockImplementationOnce(async () => { order.push('close'); return false; });

    await settleExternal(7, SESSION_STATUS.CANCELLED, NOW);

    expect(paketHooks.settlePackageSessionSafe).toHaveBeenCalledWith(7, 'cancelled', NOW);
    expect(order).toEqual(['settle', 'close']);
  });
  it('bukan sesi paket: tidak menyentuh kuota', async () => {
    paketHooks.settlePackageSessionSafe.mockClear();
    await settleExternal(7, SESSION_STATUS.CANCELLED, NOW);
    expect(paketHooks.settlePackageSessionSafe).not.toHaveBeenCalled();
  });
});
