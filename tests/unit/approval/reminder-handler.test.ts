/**
 * approval.reminder — one Action Scheduler job per waiting booking (spec §4.4).
 *
 * The clock is injected, so each scenario is exact. The service's own decisions
 * (completeApproval, settleExternal) are mocked: here we pin WHEN the handler calls them.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { verifyApprovalToken } from '@/lib/public/approval-token';
import { SESSION_STATUS, type SessionRow } from '@/repositories/wp/sessions.repo';
import type { ApprovalRecord } from '@/services/approval/store';

const store = vi.hoisted(() => ({ findApproval: vi.fn(), touchReminder: vi.fn(), markEscalated: vi.fn() }));
vi.mock('@/services/approval/store', async (orig) => ({
  ...(await orig<typeof import('@/services/approval/store')>()),
  ...store,
}));

const decisions = vi.hoisted(() => ({
  completeApproval: vi.fn(),
  settleExternal: vi.fn(),
  finishRejection: vi.fn(),
  notifyFinishedRejection: vi.fn(),
  clinicAdminContact: vi.fn(),
}));
vi.mock('@/services/approval/service', async (orig) => ({
  ...(await orig<typeof import('@/services/approval/service')>()),
  ...decisions,
}));

const sessions = vi.hoisted(() => ({ findSessionById: vi.fn() }));
vi.mock('@/repositories/wp/sessions.repo', async (orig) => ({
  ...(await orig<typeof import('@/repositories/wp/sessions.repo')>()),
  findSessionById: (...a: unknown[]) => sessions.findSessionById(...a),
}));

vi.mock('@/repositories/wp/services.repo', () => ({
  findServiceById: async () => ({ name: 'Konseling Individu' }),
}));

const jobsClient = vi.hoisted(() => ({ jobs: { enqueue: vi.fn(), cancel: vi.fn() } }));
vi.mock('@/lib/jobs/client', () => jobsClient);

const email = vi.hoisted(() => ({ sendEmail: vi.fn() }));
vi.mock('@/lib/email', () => email);

const log = vi.hoisted(() => ({
  logging: { audit: vi.fn(), warn: vi.fn(), error: vi.fn(), activity: vi.fn(), system: vi.fn() },
}));
vi.mock('@/lib/logging', () => log);

const push = vi.hoisted(() => ({ pushApprovalUnanswered: vi.fn() }));
vi.mock('@/services/push/events', () => push);

import { handleApprovalReminder } from '@/services/approval/reminder-handler';

const HOUR = 3_600_000;
const T0 = new Date('2026-10-20T03:00:00.000Z');
const at = (h: number) => new Date(T0.getTime() + h * HOUR);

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
    slotDate: '2026-10-23', // 2026-10-23T03:00Z = T0 + 72 h
    startTime: '10:00:00',
    endTime: '11:00:00',
    timezone: 'Asia/Jakarta',
    status: SESSION_STATUS.PENDING,
    serviceIds: [3],
    description: null,
    createdAt: T0,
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
    requestedAt: T0,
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

const recipients = () => email.sendEmail.mock.calls.map(([m]) => (m as { to: string }).to);

beforeEach(() => {
  vi.clearAllMocks();
  store.findApproval.mockResolvedValue(record());
  store.touchReminder.mockResolvedValue(undefined);
  store.markEscalated.mockResolvedValue(undefined);
  sessions.findSessionById.mockResolvedValue(row());
  decisions.clinicAdminContact.mockResolvedValue({ email: 'admin@klinik.test', name: 'Rina' });
  decisions.completeApproval.mockResolvedValue(undefined);
  decisions.settleExternal.mockResolvedValue(undefined);
  decisions.finishRejection.mockResolvedValue(true);
  decisions.notifyFinishedRejection.mockResolvedValue(undefined);
  email.sendEmail.mockResolvedValue({ ok: true });
  jobsClient.jobs.enqueue.mockResolvedValue(true);
  // Tidak pernah selesai: tes di berkas ini macet bila ada yang menunggunya. Notifikasi tidak boleh menahan jawaban.
  push.pushApprovalUnanswered.mockReturnValue(new Promise(() => {}));
});

describe('kabar notifikasi "persetujuan belum dijawab"', () => {
  it('dikirim sekali, bersama email eskalasinya, juga bila adminnya tidak punya email', async () => {
    decisions.clinicAdminContact.mockResolvedValue(null);
    await handleApprovalReminder({ appointmentId: 7 }, at(24));
    expect(push.pushApprovalUnanswered.mock.calls).toEqual([[row()]]);

    push.pushApprovalUnanswered.mockClear();
    store.findApproval.mockResolvedValue(record({ lastReminderAt: at(24), escalatedAt: at(24) }));
    await handleApprovalReminder({ appointmentId: 7 }, at(48));
    expect(push.pushApprovalUnanswered).not.toHaveBeenCalled();
  });

  it('sesi kurang dari sehari lagi: emailnya semenit sesudah lunas, notifikasinya satu jam sesudahnya', async () => {
    const soon = row({ slotDate: '2026-10-20', startTime: '18:00:00' }); // T0 + 8 jam
    sessions.findSessionById.mockResolvedValue(soon);
    const first = new Date(T0.getTime() + 60_000);
    await handleApprovalReminder({ appointmentId: 7 }, first);
    expect(recipients()).toEqual(['admin@klinik.test']);
    // "Pembayaran masuk" baru saja berkata "menunggu persetujuan psikolog".
    expect(push.pushApprovalUnanswered).not.toHaveBeenCalled();
    expect(jobsClient.jobs.enqueue.mock.calls.map(([j]) => j.runAt)).toEqual([at(1)]);

    email.sendEmail.mockClear();
    store.findApproval.mockResolvedValue(record({ escalatedAt: first }));
    await handleApprovalReminder({ appointmentId: 7 }, at(1));
    expect(push.pushApprovalUnanswered.mock.calls).toEqual([[soon]]);
    expect(recipients()).toEqual([]);
    expect(jobsClient.jobs.enqueue).toHaveBeenCalledTimes(1);
  });
});

describe('handleApprovalReminder', () => {
  it('a day after the request: reminds the psychologist, escalates once, runs again', async () => {
    await handleApprovalReminder({ appointmentId: 7 }, at(24));

    expect(recipients()).toEqual(['dianda@klinik.test', 'admin@klinik.test']);
    expect(store.touchReminder).toHaveBeenCalledWith(7, at(24));
    expect(store.markEscalated).toHaveBeenCalledWith(7, at(24));
    expect(jobsClient.jobs.enqueue).toHaveBeenCalledWith({
      hook: 'praktiqu_approval_reminder',
      runAt: at(48),
      args: { appointmentId: 7 },
    });
  });

  it('the reminder carries a no-login link for this booking and its psychologist', async () => {
    await handleApprovalReminder({ appointmentId: 7 }, at(24));

    const toPsychologist = email.sendEmail.mock.calls
      .map(([m]) => m as { to: string; html: string })
      .find((m) => m.to === 'dianda@klinik.test');
    const found = toPsychologist!.html.match(/\/persetujuan\/t\/([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)"/);
    expect(found).not.toBeNull();
    expect(verifyApprovalToken(found![1])).toEqual({ appointmentId: 7, doctorWpUserId: 34 });

    const toAdmin = email.sendEmail.mock.calls
      .map(([m]) => m as { to: string; html: string })
      .find((m) => m.to === 'admin@klinik.test');
    expect(toAdmin!.html).not.toContain('/persetujuan/t/');
  });

  it('the next run could not be scheduled: logged as an error', async () => {
    jobsClient.jobs.enqueue.mockResolvedValue(false);

    await handleApprovalReminder({ appointmentId: 7 }, at(24));

    expect(log.logging.error).toHaveBeenCalledWith('approval: the reminder job could not be scheduled', undefined, {
      resource: 'session',
      resourceId: '7',
      metadata: { hook: 'praktiqu_approval_reminder', runAt: at(48).toISOString() },
    });
  });

  it('already escalated and reminded recently: mails nobody, still reschedules', async () => {
    store.findApproval.mockResolvedValue(record({ lastReminderAt: at(20), escalatedAt: at(1) }));

    await handleApprovalReminder({ appointmentId: 7 }, at(25));

    expect(email.sendEmail).not.toHaveBeenCalled();
    expect(jobsClient.jobs.enqueue).toHaveBeenCalledTimes(1);
  });

  it('a clinic with no admin: marks the escalation done anyway', async () => {
    decisions.clinicAdminContact.mockResolvedValue(null);

    await handleApprovalReminder({ appointmentId: 7 }, at(24));

    expect(recipients()).toEqual(['dianda@klinik.test']);
    expect(store.markEscalated).toHaveBeenCalledWith(7, at(24));
    expect(log.logging.audit).toHaveBeenCalledWith(
      'approval.reminder.ran',
      expect.objectContaining({ metadata: expect.objectContaining({ escalated: 'no_admin' }) }),
    );
  });

  it('the session has started: nothing, and no next run', async () => {
    await handleApprovalReminder({ appointmentId: 7 }, at(73));

    expect(email.sendEmail).not.toHaveBeenCalled();
    expect(jobsClient.jobs.enqueue).not.toHaveBeenCalled();
  });

  it('APPROVED on a PENDING appointment: finishes the approval', async () => {
    const approved = record({ state: 'APPROVED', decidedBy: 'u_psi' });
    store.findApproval.mockResolvedValue(approved);

    await handleApprovalReminder({ appointmentId: 7 }, at(24));

    expect(decisions.completeApproval).toHaveBeenCalledWith(approved);
    expect(email.sendEmail).not.toHaveBeenCalled();
  });

  it.each([SESSION_STATUS.BOOKED, SESSION_STATUS.CANCELLED])(
    'AWAITING but the appointment is %s: settles it',
    async (status) => {
      sessions.findSessionById.mockResolvedValue(row({ status }));

      await handleApprovalReminder({ appointmentId: 7 }, at(24));

      expect(decisions.settleExternal).toHaveBeenCalledWith(7, status, at(24));
      expect(email.sendEmail).not.toHaveBeenCalled();
    },
  );

  it('REJECTED but the appointment is still PENDING: finishes the rejection and tells the client', async () => {
    const rejected = record({ state: 'REJECTED', decidedBy: 'u_psi', rejectReason: 'x', refundStatus: 'NEEDED' });
    store.findApproval.mockResolvedValue(rejected);

    await handleApprovalReminder({ appointmentId: 7 }, at(24));

    expect(decisions.finishRejection).toHaveBeenCalledWith(rejected);
    expect(decisions.notifyFinishedRejection).toHaveBeenCalledWith(rejected, row());
    expect(decisions.notifyFinishedRejection.mock.invocationCallOrder[0]).toBeGreaterThan(
      decisions.finishRejection.mock.invocationCallOrder[0],
    );
    expect(jobsClient.jobs.enqueue).not.toHaveBeenCalled();
  });

  it('REJECTED and PENDING, but a read finished it first: the client is not told twice', async () => {
    store.findApproval.mockResolvedValue(record({ state: 'REJECTED', decidedBy: 'u_psi', refundStatus: 'NEEDED' }));
    decisions.finishRejection.mockResolvedValue(false);

    await handleApprovalReminder({ appointmentId: 7 }, at(24));

    expect(decisions.notifyFinishedRejection).not.toHaveBeenCalled();
  });

  it('already decided: skipped', async () => {
    store.findApproval.mockResolvedValue(record({ state: 'REJECTED' }));
    sessions.findSessionById.mockResolvedValue(row({ status: SESSION_STATUS.CANCELLED }));

    await handleApprovalReminder({ appointmentId: 7 }, at(24));

    expect(email.sendEmail).not.toHaveBeenCalled();
    expect(decisions.settleExternal).not.toHaveBeenCalled();
    expect(decisions.finishRejection).not.toHaveBeenCalled();
  });

  it('refuses an id that is not a positive integer, and accepts a numeric string', async () => {
    await handleApprovalReminder({ appointmentId: 'abc' }, at(24));
    expect(store.findApproval).not.toHaveBeenCalled();
    expect(log.logging.warn).toHaveBeenCalled();

    await handleApprovalReminder({ appointmentId: '7' }, at(24));
    expect(store.findApproval).toHaveBeenCalledWith(7);
  });
});
