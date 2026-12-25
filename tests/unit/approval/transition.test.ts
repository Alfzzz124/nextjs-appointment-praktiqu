/**
 * transitionSession with a booking that waits for its psychologist (spec §7.2).
 *
 * /approve and /reject now mean two things each. Which one is decided by the approval
 * record, never by the caller: an AWAITING record makes them a psychologist's decision,
 * no record leaves them "mark as paid" and "reject an unpaid booking" as before — except
 * that marking paid for a psychologist with the switch on queues the booking.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SESSION_STATUS, type SessionRow } from '@/repositories/wp/sessions.repo';
import type { ApprovalRecord } from '@/services/approval/store';

const repo = vi.hoisted(() => ({
  findSessionById: vi.fn(),
  listSessions: vi.fn(),
  listSessionsByIds: vi.fn(),
  setSessionStatusDirect: vi.fn(),
}));
vi.mock('@/repositories/wp/sessions.repo', async (orig) => ({
  ...(await orig<typeof import('@/repositories/wp/sessions.repo')>()),
  findSessionById: (...a: unknown[]) => repo.findSessionById(...a),
  listSessions: (...a: unknown[]) => repo.listSessions(...a),
  listSessionsByIds: (...a: unknown[]) => repo.listSessionsByIds(...a),
  setSessionStatusDirect: (...a: unknown[]) => repo.setSessionStatusDirect(...a),
}));

const writes = vi.hoisted(() => ({
  setAppointmentStatus: vi.fn(),
  createAppointment: vi.fn(),
  cancelAppointment: vi.fn(),
}));
vi.mock('@/repositories/wp/appointments.write', () => writes);

const closeOrders = vi.hoisted(() => ({ closeOpenOrdersOnCancel: vi.fn() }));
vi.mock('@/services/payments/close-orders-on-cancel', () => closeOrders);

const refund = vi.hoisted(() => ({ flagRefundOnCancel: vi.fn() }));
vi.mock('@/services/payments/refund-on-cancel', () => refund);

const kcActor = vi.hoisted(() => ({ resolveKcActor: vi.fn() }));
vi.mock('@/services/billing/kc-actor', () => kcActor);

const schedule = vi.hoisted(() => ({ syncSessionReminders: vi.fn() }));
vi.mock('@/services/session/reminder-schedule', async (orig) => ({
  ...(await orig<typeof import('@/services/session/reminder-schedule')>()),
  syncSessionReminders: (...a: unknown[]) => schedule.syncSessionReminders(...a),
}));

// Paket sesi: baris kuota janji ini, null untuk booking biasa.
const paket = vi.hoisted(() => ({ findSessionByAppointment: vi.fn() }));
vi.mock('@/repositories/package-purchases.repo', async (orig) => ({
  ...(await orig<typeof import('@/repositories/package-purchases.repo')>()),
  ...paket,
}));

const log = vi.hoisted(() => ({
  logging: { audit: vi.fn(), warn: vi.fn(), error: vi.fn(), activity: vi.fn(), system: vi.fn() },
}));
vi.mock('@/lib/logging', () => log);

const approvalStore = vi.hoisted(() => ({ findApproval: vi.fn(), findApprovals: vi.fn() }));
vi.mock('@/services/approval/store', async (orig) => ({
  ...(await orig<typeof import('@/services/approval/store')>()),
  findApproval: (...a: unknown[]) => approvalStore.findApproval(...a),
  findApprovals: (...a: unknown[]) => approvalStore.findApprovals(...a),
}));

const settings = vi.hoisted(() => ({ requiresApproval: vi.fn() }));
vi.mock('@/services/approval/settings', async (orig) => ({
  ...(await orig<typeof import('@/services/approval/settings')>()),
  requiresApproval: (...a: unknown[]) => settings.requiresApproval(...a),
}));

const approval = vi.hoisted(() => ({
  approveAwaiting: vi.fn(),
  rejectAwaiting: vi.fn(),
  closeOnCancel: vi.fn(),
  holdForApproval: vi.fn(),
  completeApproval: vi.fn(),
}));
const views = vi.hoisted(() => ({ withApprovals: vi.fn() }));
vi.mock('@/services/approval/service', async (orig) => ({
  ...(await orig<typeof import('@/services/approval/service')>()),
  ...approval,
  withApprovals: (...a: unknown[]) => views.withApprovals(...a),
}));

const push = vi.hoisted(() => ({
  pushApprovalRequested: vi.fn(), pushConfirmed: vi.fn(), pushCancelled: vi.fn(), pushNewSession: vi.fn(),
}));
vi.mock('@/services/push/events', () => push);
const vapid = vi.hoisted(() => ({ pushConfig: vi.fn() }));
vi.mock('@/services/push/vapid', () => vapid);

import {
  bulkCancelSessions,
  getSession,
  invalidatePendingForOffDay,
  listSessions,
  transitionSession,
} from '@/services/session/session.service';
import type { ApprovalView } from '@/services/approval/service';

function row(over: Partial<SessionRow> = {}): SessionRow {
  return {
    id: 7,
    clinicId: 1,
    professionalId: 119,
    clientId: 522,
    professionalName: 'Pamela Dewi',
    clientName: 'Ada Lovelace',
    clientEmail: 'ada@contoh.test',
    professionalEmail: 'pamela@klinik.test',
    slotDate: '2099-09-10',
    startTime: '09:30:00',
    endTime: '10:30:00',
    timezone: 'Asia/Jakarta',
    status: SESSION_STATUS.PENDING,
    serviceIds: [3],
    description: null,
    createdAt: new Date('2026-09-01T00:00:00Z'),
    ...over,
  };
}

function record(over: Partial<ApprovalRecord> = {}): ApprovalRecord {
  return {
    appointmentId: 7,
    doctorWpUserId: 119,
    clinicId: 1,
    paymentOrderId: 'po_1',
    state: 'AWAITING',
    requestedAt: new Date('2026-09-01T00:00:00Z'),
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

const PSIKOLOG = { id: 'u_psi', role: 'PROFESSIONAL', practiceId: null };
const ADMIN = { id: 'u_admin', role: 'CLINIC_ADMIN', practiceId: null };
const RESEPSIONIS = { id: 'u_resepsionis', role: 'RECEPTIONIST', practiceId: null };
const KLIEN = { id: 'u_klien', role: 'CLIENT', practiceId: null };
const BY_ADMIN = { userId: 'u_admin', wpUserId: 24, role: 'CLINIC_ADMIN' };

function actAs(actor: { id: string; role: string }, wpUserId: bigint) {
  kcActor.resolveKcActor.mockResolvedValue({ actor, wpUserId, clinicId: 1n });
}

beforeEach(() => {
  vi.clearAllMocks();
  repo.findSessionById.mockResolvedValue(row());
  repo.listSessionsByIds.mockResolvedValue([]);
  repo.setSessionStatusDirect.mockResolvedValue(true);
  writes.setAppointmentStatus.mockResolvedValue({ id: 7, status: 1, cancelled: false });
  writes.cancelAppointment.mockResolvedValue({ id: 7, status: 0, cancelled: true });
  closeOrders.closeOpenOrdersOnCancel.mockResolvedValue(undefined);
  approvalStore.findApproval.mockResolvedValue(null);
  approvalStore.findApprovals.mockResolvedValue(new Map());
  settings.requiresApproval.mockResolvedValue(false);
  paket.findSessionByAppointment.mockResolvedValue(null);
  approval.approveAwaiting.mockResolvedValue(undefined);
  approval.rejectAwaiting.mockResolvedValue(undefined);
  approval.closeOnCancel.mockResolvedValue(true);
  refund.flagRefundOnCancel.mockResolvedValue(true);
  approval.holdForApproval.mockResolvedValue(true);
  approval.completeApproval.mockResolvedValue(undefined);
  schedule.syncSessionReminders.mockResolvedValue(undefined);
  views.withApprovals.mockImplementation(async (rows: Array<Record<string, unknown>>) =>
    rows.map((r) => ({ ...r, approval: null })),
  );
  actAs(PSIKOLOG, 119n);
  vapid.pushConfig.mockReturnValue({ publicKey: 'pub', privateKey: 'priv', subject: 'https://contoh.test' });
  // Tidak pernah selesai: tes di berkas ini macet bila ada yang menunggunya. Notifikasi tidak boleh menahan jawaban.
  for (const f of Object.values(push)) f.mockReturnValue(new Promise(() => {}));
});

describe('kabar notifikasi dari perubahan status', () => {
  const go = (actor: { id: string; role: string }, wpUserId: bigint, target: string) => {
    actAs(actor, wpUserId);
    return transitionSession({ actor: actor as never, sessionId: 7, target: target as never });
  };
  /** Baris sebelum ditulis, lalu baris hasil baca ulang. */
  const goesFrom = (from: string, to: string) => {
    repo.findSessionById.mockReset().mockResolvedValueOnce(row({ status: from as never })).mockResolvedValue(row({ status: to as never }));
  };
  const silent = () => Object.values(push).every((f) => f.mock.calls.length === 0);

  it('ditandai lunas: psikolognya dikabari janjinya terjadwal', async () => {
    goesFrom(SESSION_STATUS.PENDING, SESSION_STATUS.BOOKED);
    await go(ADMIN, 24n, SESSION_STATUS.BOOKED);
    expect(push.pushConfirmed.mock.calls).toEqual([
      [row({ status: SESSION_STATUS.BOOKED }), { role: 'CLINIC_ADMIN', wpUserId: 24 }, 'paid'],
    ]);
    expect(push.pushCancelled).not.toHaveBeenCalled();
  });

  it('ditandai lunas untuk psikolog yang memakai persetujuan: kabarnya permintaan persetujuan, sekali', async () => {
    settings.requiresApproval.mockResolvedValue(true);
    await go(ADMIN, 24n, SESSION_STATUS.BOOKED);
    expect(push.pushApprovalRequested.mock.calls).toEqual([[row(), { role: 'CLINIC_ADMIN', wpUserId: 24 }]]);
    expect(push.pushConfirmed).not.toHaveBeenCalled();

    push.pushApprovalRequested.mockClear();
    approval.holdForApproval.mockResolvedValue(false); // permintaan lain lebih dulu memasukkannya ke antrean
    await go(ADMIN, 24n, SESSION_STATUS.BOOKED);
    expect(silent()).toBe(true);
  });

  it('dibatalkan: dikabarkan dengan jawaban apakah uangnya harus kembali', async () => {
    goesFrom(SESSION_STATUS.BOOKED, SESSION_STATUS.CANCELLED);
    await go(PSIKOLOG, 119n, SESSION_STATUS.CANCELLED);
    expect(push.pushCancelled.mock.calls).toEqual([
      [[{ row: row({ status: SESSION_STATUS.CANCELLED }), refundOwed: true }], { role: 'PROFESSIONAL', wpUserId: 119 }],
    ]);

    push.pushCancelled.mockClear();
    refund.flagRefundOnCancel.mockResolvedValue(false);
    goesFrom(SESSION_STATUS.PENDING, SESSION_STATUS.CANCELLED); // staf membatalkan yang belum lunas: bisa jadi Janji Manual
    await go(RESEPSIONIS, 21n, SESSION_STATUS.CANCELLED);
    expect(push.pushCancelled.mock.calls).toEqual([
      [[{ row: row({ status: SESSION_STATUS.CANCELLED }), refundOwed: false }], { role: 'RECEPTIONIST', wpUserId: 21 }],
    ]);
  });

  it('klien membatalkan booking yang belum dibayar: diam, karena belum ada yang mendengarnya', async () => {
    refund.flagRefundOnCancel.mockResolvedValue(false);
    goesFrom(SESSION_STATUS.PENDING, SESSION_STATUS.CANCELLED);
    await go(KLIEN, 522n, SESSION_STATUS.CANCELLED);
    expect(silent()).toBe(true);
  });

  it.each([
    ['yang sudah terjadwal', SESSION_STATUS.BOOKED, null],
    ['yang menunggu persetujuan', SESSION_STATUS.PENDING, record()],
  ])('klien membatalkan booking %s: dikabarkan', async (_nama, from, held) => {
    approvalStore.findApproval.mockResolvedValue(held);
    goesFrom(from, SESSION_STATUS.CANCELLED);
    await go(KLIEN, 522n, SESSION_STATUS.CANCELLED);
    expect(push.pushCancelled).toHaveBeenCalledTimes(1);
    expect(push.pushCancelled.mock.calls[0][1]).toEqual({ role: 'CLIENT', wpUserId: 522 });
  });

  it('klien datang (check-in): diam', async () => {
    goesFrom(SESSION_STATUS.BOOKED, SESSION_STATUS.CHECK_IN);
    await go(PSIKOLOG, 119n, SESSION_STATUS.CHECK_IN);
    expect(silent()).toBe(true);
  });

  it('WordPress menolak perubahannya: diam', async () => {
    goesFrom(SESSION_STATUS.BOOKED, SESSION_STATUS.CANCELLED);
    writes.setAppointmentStatus.mockRejectedValueOnce(new Error('plugin down'));
    await expect(go(PSIKOLOG, 119n, SESSION_STATUS.CANCELLED)).rejects.toThrow('plugin down');
    expect(silent()).toBe(true);
  });

  it('hari libur baru membatalkan booking yang belum dibayar: diam', async () => {
    repo.listSessions.mockResolvedValue({ items: [row({ id: 8 })], total: 1 });
    await invalidatePendingForOffDay(119, '2099-09-10');
    expect(silent()).toBe(true);
  });
});

describe('kabar notifikasi dari pembatalan massal', () => {
  it('satu kabar untuk semuanya, hanya janji yang tadinya aktif dan benar-benar batal', async () => {
    repo.listSessionsByIds.mockResolvedValue([
      row({ id: 7, status: SESSION_STATUS.BOOKED }),
      row({ id: 8, status: SESSION_STATUS.PENDING }),
      row({ id: 9, status: SESSION_STATUS.BOOKED }), // gagal dibatalkan
      row({ id: 10, status: SESSION_STATUS.CANCELLED }), // sudah batal sebelumnya
      row({ id: 11, status: SESSION_STATUS.CHECK_OUT }), // sudah selesai
    ]);
    writes.cancelAppointment.mockImplementation(async (id: number) => {
      if (id === 9) throw new Error('plugin');
      return {};
    });
    refund.flagRefundOnCancel.mockImplementation(async (id: number) => id === 7);

    // Id yang sama dua kali tetap satu janji.
    expect(await bulkCancelSessions([7, 8, 9, 10, 11, 8], BY_ADMIN)).toBe(5);

    expect(push.pushCancelled.mock.calls).toEqual([
      [
        [
          { row: row({ id: 7, status: SESSION_STATUS.BOOKED }), refundOwed: true },
          { row: row({ id: 8, status: SESSION_STATUS.PENDING }), refundOwed: false },
        ],
        BY_ADMIN,
      ],
    ]);
  });

  it('dibaca sebelum dibatalkan; sesudahnya semua sama-sama CANCELLED', async () => {
    repo.listSessionsByIds.mockResolvedValue([row({ id: 7, status: SESSION_STATUS.BOOKED })]);
    await bulkCancelSessions([7], BY_ADMIN);
    expect(repo.listSessionsByIds.mock.invocationCallOrder[0]).toBeLessThan(writes.cancelAppointment.mock.invocationCallOrder[0]);
  });

  it('menandai refund gagal: janjinya tetap dikabarkan batal', async () => {
    repo.listSessionsByIds.mockResolvedValue([row({ id: 7, status: SESSION_STATUS.BOOKED })]);
    refund.flagRefundOnCancel.mockRejectedValue(new Error('db'));
    await bulkCancelSessions([7], BY_ADMIN);
    expect(push.pushCancelled.mock.calls[0][0]).toEqual([{ row: row({ id: 7, status: SESSION_STATUS.BOOKED }), refundOwed: false }]);
  });

  it('barisnya gagal dibaca: tetap dibatalkan, tanpa kabar, dan dicatat', async () => {
    repo.listSessionsByIds.mockRejectedValue(new Error('basis data sibuk'));
    expect(await bulkCancelSessions([7], BY_ADMIN)).toBe(1);
    expect(push.pushCancelled).not.toHaveBeenCalled();
    expect(log.logging.error).toHaveBeenCalledTimes(1);
  });

  it('notifikasi belum dipasang: tidak ada bacaan tambahan', async () => {
    vapid.pushConfig.mockReturnValue(null);
    expect(await bulkCancelSessions([7], BY_ADMIN)).toBe(1);
    expect(repo.listSessionsByIds).not.toHaveBeenCalled();
    expect(push.pushCancelled).not.toHaveBeenCalled();
  });
});

describe('an AWAITING booking', () => {
  beforeEach(() => {
    approvalStore.findApproval.mockResolvedValue(record());
  });

  it('/approve by its psychologist is an approval, not a plain status write', async () => {
    await transitionSession({ actor: PSIKOLOG as never, sessionId: 7, target: SESSION_STATUS.BOOKED });

    expect(approval.approveAwaiting).toHaveBeenCalledWith({ actor: PSIKOLOG, actorWpUserId: 119, row: row(), approval: record() });
    expect(writes.setAppointmentStatus).not.toHaveBeenCalled();
  });

  it('/reject by a clinic admin is a rejection, with the reason', async () => {
    actAs(ADMIN, 24n);

    await transitionSession({
      actor: ADMIN as never,
      sessionId: 7,
      target: SESSION_STATUS.CANCELLED,
      reason: 'Jadwal bentrok',
      intent: 'reject',
    });

    expect(approval.rejectAwaiting).toHaveBeenCalledWith({
      actor: ADMIN,
      actorWpUserId: 24,
      row: row(),
      reason: 'Jadwal bentrok',
    });
    expect(writes.setAppointmentStatus).not.toHaveBeenCalled();
  });

  it('/reject by a receptionist is refused', async () => {
    actAs(RESEPSIONIS, 21n);

    await expect(
      transitionSession({
        actor: RESEPSIONIS as never,
        sessionId: 7,
        target: SESSION_STATUS.CANCELLED,
        reason: 'x',
        intent: 'reject',
      }),
    ).rejects.toMatchObject({ status: 403 });

    expect(approval.rejectAwaiting).not.toHaveBeenCalled();
  });

  it('/cancel cancels as before and puts the money on the refund list', async () => {
    actAs(RESEPSIONIS, 21n);

    await transitionSession({ actor: RESEPSIONIS as never, sessionId: 7, target: SESSION_STATUS.CANCELLED });

    expect(writes.setAppointmentStatus).toHaveBeenCalledWith(7, 0);
    expect(refund.flagRefundOnCancel).toHaveBeenCalledWith(7, {
      userId: 'u_resepsionis',
      wpUserId: 21,
      role: 'RECEPTIONIST',
    });
  });
});

describe('a BOOKED booking', () => {
  it('/reject is refused: a stale rejection must not cancel an approved, paid booking', async () => {
    repo.findSessionById.mockResolvedValue(row({ status: SESSION_STATUS.BOOKED }));

    await expect(
      transitionSession({
        actor: PSIKOLOG as never,
        sessionId: 7,
        target: SESSION_STATUS.CANCELLED,
        reason: 'basi',
        intent: 'reject',
      }),
    ).rejects.toMatchObject({ status: 400, code: 'invalid_transition' });

    expect(writes.setAppointmentStatus).not.toHaveBeenCalled();
    expect(approval.rejectAwaiting).not.toHaveBeenCalled();
    expect(refund.flagRefundOnCancel).not.toHaveBeenCalled();
  });

  it('a plain cancel (no intent) cancels it and puts a paid booking on the refund list', async () => {
    // Test booking 3431 (maintenance report 2026-12-07): approved, BOOKED, cancelled by its
    // psychologist — and the money was left with no refund flag.
    repo.findSessionById.mockResolvedValue(row({ status: SESSION_STATUS.BOOKED }));

    await transitionSession({ actor: PSIKOLOG as never, sessionId: 7, target: SESSION_STATUS.CANCELLED });

    expect(writes.setAppointmentStatus).toHaveBeenCalledWith(7, 0);
    expect(refund.flagRefundOnCancel).toHaveBeenCalledWith(7, { userId: 'u_psi', wpUserId: 119, role: 'PROFESSIONAL' });
    // Only after the cancel landed: a failed cancel must not put money on the list.
    expect(writes.setAppointmentStatus.mock.invocationCallOrder[0]).toBeLessThan(
      refund.flagRefundOnCancel.mock.invocationCallOrder[0],
    );
  });

  it('a cancel that the plugin refuses flags nothing', async () => {
    repo.findSessionById.mockResolvedValue(row({ status: SESSION_STATUS.BOOKED }));
    writes.setAppointmentStatus.mockRejectedValueOnce(new Error('plugin down'));

    await expect(
      transitionSession({ actor: PSIKOLOG as never, sessionId: 7, target: SESSION_STATUS.CANCELLED }),
    ).rejects.toThrow('plugin down');

    expect(refund.flagRefundOnCancel).not.toHaveBeenCalled();
  });
});

describe('a PENDING booking without a record', () => {
  it('"mark as paid" for a psychologist with the switch on queues it instead of booking it', async () => {
    actAs(ADMIN, 24n);
    settings.requiresApproval.mockResolvedValue(true);

    await transitionSession({ actor: ADMIN as never, sessionId: 7, target: SESSION_STATUS.BOOKED });

    expect(approval.holdForApproval).toHaveBeenCalledWith({ row: row(), paymentOrderId: null, actorId: 'u_admin' });
    expect(writes.setAppointmentStatus).not.toHaveBeenCalled();
  });

  it('"mark as paid" on a package session staff scheduled books it: staff sessions never wait for approval', async () => {
    actAs(ADMIN, 24n);
    settings.requiresApproval.mockResolvedValue(true);
    paket.findSessionByAppointment.mockResolvedValue({ id: 's1', origin: 'staff' });

    await transitionSession({ actor: ADMIN as never, sessionId: 7, target: SESSION_STATUS.BOOKED });

    expect(paket.findSessionByAppointment).toHaveBeenCalledWith(7);
    expect(approval.holdForApproval).not.toHaveBeenCalled();
    expect(writes.setAppointmentStatus).toHaveBeenCalledWith(7, 1);
  });

  it.each(['link', 'checkout'])('"mark as paid" on a package session from %s is still queued', async (origin) => {
    actAs(ADMIN, 24n);
    settings.requiresApproval.mockResolvedValue(true);
    paket.findSessionByAppointment.mockResolvedValue({ id: 's1', origin });

    await transitionSession({ actor: ADMIN as never, sessionId: 7, target: SESSION_STATUS.BOOKED });

    expect(approval.holdForApproval).toHaveBeenCalledTimes(1);
    expect(writes.setAppointmentStatus).not.toHaveBeenCalled();
  });

  it('"mark as paid" after the session started books it directly, switch or not', async () => {
    actAs(ADMIN, 24n);
    settings.requiresApproval.mockResolvedValue(true);
    repo.findSessionById.mockResolvedValue(row({ slotDate: '2020-01-01' }));

    await transitionSession({ actor: ADMIN as never, sessionId: 7, target: SESSION_STATUS.BOOKED });

    expect(approval.holdForApproval).not.toHaveBeenCalled();
    expect(writes.setAppointmentStatus).toHaveBeenCalledWith(7, 1);
  });

  it('"mark as paid" with the switch off books it exactly as before', async () => {
    actAs(ADMIN, 24n);

    await transitionSession({ actor: ADMIN as never, sessionId: 7, target: SESSION_STATUS.BOOKED });

    expect(writes.setAppointmentStatus).toHaveBeenCalledWith(7, 1);
    expect(approval.holdForApproval).not.toHaveBeenCalled();
  });

  it('/reject of an unpaid booking stays a plain cancel', async () => {
    actAs(ADMIN, 24n);

    await transitionSession({
      actor: ADMIN as never,
      sessionId: 7,
      target: SESSION_STATUS.CANCELLED,
      reason: 'x',
      intent: 'reject',
    });

    expect(writes.setAppointmentStatus).toHaveBeenCalledWith(7, 0);
    expect(approval.rejectAwaiting).not.toHaveBeenCalled();
    // Asked like every cancel; an unpaid booking has nothing to flag, which is its answer.
    expect(refund.flagRefundOnCancel).toHaveBeenCalledWith(7, { userId: 'u_admin', wpUserId: 24, role: 'CLINIC_ADMIN' });
  });
});

it.each(['REJECTED', 'CANCELLED'] as const)(
  '/approve on a PENDING booking whose record is %s is refused, not booked',
  async (state) => {
    approvalStore.findApproval.mockResolvedValue(record({ state, refundStatus: 'NEEDED' }));

    await expect(
      transitionSession({ actor: PSIKOLOG as never, sessionId: 7, target: SESSION_STATUS.BOOKED }),
    ).rejects.toMatchObject({ status: 409, code: 'approval_already_decided' });

    expect(writes.setAppointmentStatus).not.toHaveBeenCalled();
    expect(approval.holdForApproval).not.toHaveBeenCalled();
  },
);

describe('approved and still being confirmed (APPROVED record, PENDING booking)', () => {
  beforeEach(() => {
    approvalStore.findApproval.mockResolvedValue(record({ state: 'APPROVED', decidedBy: 'u_psi' }));
  });

  it.each([
    ['/cancel', undefined],
    ['/reject', 'reject' as const],
  ])('%s is refused with 409: cancelling now would drop the money unflagged', async (_label, intent) => {
    actAs(ADMIN, 24n);

    await expect(
      transitionSession({ actor: ADMIN as never, sessionId: 7, target: SESSION_STATUS.CANCELLED, reason: 'x', intent }),
    ).rejects.toMatchObject({ status: 409, code: 'approval_already_decided' });

    expect(writes.setAppointmentStatus).not.toHaveBeenCalled();
    expect(approval.rejectAwaiting).not.toHaveBeenCalled();
    expect(refund.flagRefundOnCancel).not.toHaveBeenCalled();
  });
});

it('an APPROVED record on a PENDING booking finishes the approval', async () => {
  approvalStore.findApproval.mockResolvedValue(record({ state: 'APPROVED', decidedBy: 'u_psi' }));

  await transitionSession({ actor: PSIKOLOG as never, sessionId: 7, target: SESSION_STATUS.BOOKED });

  expect(approval.completeApproval).toHaveBeenCalledWith(record({ state: 'APPROVED', decidedBy: 'u_psi' }));
  expect(writes.setAppointmentStatus).not.toHaveBeenCalled();
});

it('the answer carries the approval field', async () => {
  const s = await transitionSession({ actor: PSIKOLOG as never, sessionId: 7, target: SESSION_STATUS.BOOKED });
  expect(s).toHaveProperty('approval', null);
});

describe('invalidatePendingForOffDay', () => {
  it('leaves a paid booking that waits for its psychologist alone', async () => {
    repo.listSessions.mockResolvedValue({ items: [row({ id: 7 }), row({ id: 8 })], total: 2 });
    approvalStore.findApprovals.mockResolvedValue(new Map([[7, record()]]));

    expect(await invalidatePendingForOffDay(119, '2099-09-10')).toBe(1);

    expect(repo.setSessionStatusDirect).toHaveBeenCalledTimes(1);
    expect(repo.setSessionStatusDirect).toHaveBeenCalledWith(8, SESSION_STATUS.CANCELLED);
  });
});

describe('cancelling closes the open payment orders', () => {
  it('a staff cancel of a PENDING booking closes its orders', async () => {
    actAs(RESEPSIONIS, 21n);

    await transitionSession({ actor: RESEPSIONIS as never, sessionId: 7, target: SESSION_STATUS.CANCELLED });

    expect(closeOrders.closeOpenOrdersOnCancel).toHaveBeenCalledWith(7);
  });

  it('a transition that is not a cancel leaves the orders alone', async () => {
    actAs(ADMIN, 24n);

    await transitionSession({ actor: ADMIN as never, sessionId: 7, target: SESSION_STATUS.BOOKED });

    expect(closeOrders.closeOpenOrdersOnCancel).not.toHaveBeenCalled();
    expect(refund.flagRefundOnCancel).not.toHaveBeenCalled();
  });

  it('a bulk cancel closes the orders of each booking it cancelled, not of one that failed', async () => {
    writes.cancelAppointment.mockResolvedValueOnce({}).mockRejectedValueOnce(new Error('plugin')).mockResolvedValueOnce({});

    await bulkCancelSessions([7, 8, 9], BY_ADMIN);

    expect(closeOrders.closeOpenOrdersOnCancel.mock.calls).toEqual([[7], [9]]);
  });
});

describe('bulkCancelSessions', () => {
  it('skips a booking that is approved and still being confirmed, and counts it as not cancelled', async () => {
    approvalStore.findApprovals.mockResolvedValue(
      new Map([
        [7, record({ appointmentId: 7, state: 'APPROVED' })],
        [9, record({ appointmentId: 9, state: 'APPROVED' })],
      ]),
    );
    repo.listSessionsByIds.mockResolvedValue([
      row({ id: 7, status: SESSION_STATUS.PENDING }),
      row({ id: 9, status: SESSION_STATUS.BOOKED }),
    ]);

    expect(await bulkCancelSessions([7, 8, 9], BY_ADMIN)).toBe(2);

    expect(approvalStore.findApprovals).toHaveBeenCalledTimes(1);
    expect(approvalStore.findApprovals).toHaveBeenCalledWith([7, 8, 9]);
    expect(repo.listSessionsByIds).toHaveBeenCalledWith([7, 9]);
    // An approved booking that is BOOKED is an ordinary booking: it cancels.
    expect(writes.cancelAppointment.mock.calls).toEqual([[8], [9]]);
  });

  it('flags the refund of every booking it cancelled, not of one that failed', async () => {
    writes.cancelAppointment.mockResolvedValueOnce({}).mockRejectedValueOnce(new Error('plugin')).mockResolvedValueOnce({});

    expect(await bulkCancelSessions([7, 8, 9], BY_ADMIN)).toBe(2);

    expect(refund.flagRefundOnCancel.mock.calls).toEqual([
      [7, BY_ADMIN],
      [9, BY_ADMIN],
    ]);
  });

  it('a failed refund flag is logged and does not stop the batch', async () => {
    refund.flagRefundOnCancel.mockRejectedValueOnce(new Error('db')).mockResolvedValue(false);

    expect(await bulkCancelSessions([7, 8], BY_ADMIN)).toBe(2);

    expect(writes.cancelAppointment.mock.calls).toEqual([[7], [8]]);
    expect(log.logging.error).toHaveBeenCalledWith(
      'bulk cancel: flagging the refund failed',
      expect.any(Error),
      expect.objectContaining({ resourceId: '7' }),
    );
  });
});

describe('what a client sees', () => {
  /** The staff view, with everything a client must not read. */
  const STAFF_VIEW: ApprovalView = {
    state: 'REJECTED',
    requestedAt: '2026-09-01T00:00:00.000Z',
    decidedAt: '2026-09-02T00:00:00.000Z',
    decidedByName: 'Pamela Dewi',
    rejectReason: 'Di luar keahlian saya',
    refundStatus: 'NEEDED',
    refundedAt: null,
    refundedByName: null,
    refundNote: null,
    isOverdue: false,
    payment: { gateway: 'xendit', wcOrderId: 49863, expectedAmount: 350000, chargedAmount: 350000, chargedCurrency: 'IDR' },
  };
  const PUBLIC_KEYS = ['decidedAt', 'isOverdue', 'refundStatus', 'requestedAt', 'state'];

  beforeEach(() => {
    views.withApprovals.mockImplementation(async (rows: Array<Record<string, unknown>>) =>
      rows.map((r) => ({ ...r, approval: STAFF_VIEW })),
    );
    actAs(KLIEN, 522n);
  });

  it('getSession gives a client the public approval view only', async () => {
    const s = await getSession(KLIEN as never, 7);

    expect(Object.keys(s.approval!).sort()).toEqual(PUBLIC_KEYS);
    expect(s.approval).toEqual({
      state: 'REJECTED',
      requestedAt: '2026-09-01T00:00:00.000Z',
      decidedAt: '2026-09-02T00:00:00.000Z',
      refundStatus: 'NEEDED',
      isOverdue: false,
    });
  });

  it('listSessions does too', async () => {
    repo.listSessions.mockResolvedValue({ items: [row()], total: 1 });

    const page = await listSessions(KLIEN as never, {});

    expect(Object.keys(page.data[0].approval!).sort()).toEqual(PUBLIC_KEYS);
  });

  it("so does the answer to the client's own cancel", async () => {
    const s = await transitionSession({ actor: KLIEN as never, sessionId: 7, target: SESSION_STATUS.CANCELLED });

    expect(Object.keys(s.approval!).sort()).toEqual(PUBLIC_KEYS);
  });

  it('staff still get the whole view', async () => {
    actAs(PSIKOLOG, 119n);

    const s = await getSession(PSIKOLOG as never, 7);

    expect(s.approval).toEqual(STAFF_VIEW);
  });
});

// Paket sesi (fase 2): jalur ini kini bertanya "sesi paket?" — di tes ini selalu bukan.
vi.mock('@/services/packages/session-hooks', () => ({
  isPackageAppointmentSafe: async () => false,
  settlePackageSessionSafe: async () => null,
}));
