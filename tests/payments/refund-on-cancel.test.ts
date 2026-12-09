/**
 * A paid booking that is cancelled goes on the refund list.
 *
 * Maintenance report 2026-12-07: test booking 3431 was paid, approved, then cancelled by
 * its psychologist — the appointment went to status 0 and session_approvals kept
 * refundStatus NONE. Only a booking still waiting for approval was ever flagged. Policy
 * (decided 2026-12-07): every cancellation of a paid booking is flagged, the client's own
 * included, and the clinic admin is mailed unless they cancelled it themself.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const db = vi.hoisted(() => ({ prisma: { paymentOrder: { findFirst: vi.fn() } } }));
vi.mock('@/lib/db', () => db);

const sessions = vi.hoisted(() => ({ findSessionById: vi.fn() }));
vi.mock('@/repositories/wp/sessions.repo', async (orig) => ({
  ...(await orig<typeof import('@/repositories/wp/sessions.repo')>()),
  findSessionById: (...a: unknown[]) => sessions.findSessionById(...a),
}));

const clinics = vi.hoisted(() => ({ findClinicById: vi.fn() }));
vi.mock('@/repositories/wp/clinics.repo', async (orig) => ({
  ...(await orig<typeof import('@/repositories/wp/clinics.repo')>()),
  findClinicById: (...a: unknown[]) => clinics.findClinicById(...a),
}));

const email = vi.hoisted(() => ({ sendEmail: vi.fn() }));
vi.mock('@/lib/email', async (orig) => ({
  ...(await orig<typeof import('@/lib/email')>()),
  sendEmail: (...a: unknown[]) => email.sendEmail(...a),
}));

const log = vi.hoisted(() => ({
  logging: { audit: vi.fn(), warn: vi.fn(), error: vi.fn(), activity: vi.fn(), system: vi.fn() },
}));
vi.mock('@/lib/logging', () => log);

const store = vi.hoisted(() => ({
  findApproval: vi.fn(),
  cancelApproved: vi.fn(),
  recordRefundNeeded: vi.fn(),
  paymentOrdersByIds: vi.fn(),
  findWpUserContact: vi.fn(),
}));
vi.mock('@/services/approval/store', async (orig) => ({
  ...(await orig<typeof import('@/services/approval/store')>()),
  findApproval: (...a: unknown[]) => store.findApproval(...a),
  cancelApproved: (...a: unknown[]) => store.cancelApproved(...a),
  recordRefundNeeded: (...a: unknown[]) => store.recordRefundNeeded(...a),
  paymentOrdersByIds: (...a: unknown[]) => store.paymentOrdersByIds(...a),
  findWpUserContact: (...a: unknown[]) => store.findWpUserContact(...a),
}));

const approval = vi.hoisted(() => ({ closeOnCancel: vi.fn() }));
vi.mock('@/services/approval/service', () => approval);

import { SESSION_STATUS } from '@/repositories/wp/sessions.repo';
import type { ApprovalRecord } from '@/services/approval/store';
import {
  CLIENT_CANCELLER,
  buildRefundOnCancelEmail,
  flagRefundOnCancel,
  type Canceller,
} from '@/services/payments/refund-on-cancel';

const APPT = 3431;
const CLINIC = 45;
const DOCTOR = 120;
const ADMIN_WP = 24;
const NOW = new Date('2026-12-07T05:00:00Z');

const PSIKOLOG: Canceller = { userId: 'u_psi', wpUserId: DOCTOR, role: 'PROFESSIONAL' };
const CLINIC_ADMIN: Canceller = { userId: 'u_admin', wpUserId: ADMIN_WP, role: 'CLINIC_ADMIN' };

function sessionRow() {
  return {
    id: APPT,
    clinicId: CLINIC,
    professionalId: DOCTOR,
    clientId: 461,
    professionalName: 'Psikolog Uji',
    clientName: 'Klien Uji',
    clientEmail: 'klien@uji.test',
    slotDate: '2026-12-08',
    startTime: '10:00:00',
    endTime: '11:00:00',
    timezone: 'Asia/Jakarta',
    status: SESSION_STATUS.CANCELLED,
    serviceIds: [7],
    description: null,
    createdAt: new Date('2026-12-01T00:00:00Z'),
  } as never;
}

function record(over: Partial<ApprovalRecord> = {}): ApprovalRecord {
  return {
    appointmentId: APPT,
    doctorWpUserId: DOCTOR,
    clinicId: CLINIC,
    paymentOrderId: 'po_3431',
    state: 'APPROVED',
    requestedAt: NOW,
    decidedAt: NOW,
    decidedBy: 'u_psi',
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

const PAID = {
  id: 'po_3431',
  gateway: 'xendit',
  wcOrderId: 49913,
  transactionId: 'tx',
  expectedAmount: 10000,
  chargedAmount: null,
  chargedCurrency: 'IDR',
};

beforeEach(() => {
  vi.clearAllMocks();
  approval.closeOnCancel.mockResolvedValue(false);
  store.findApproval.mockResolvedValue(null);
  store.cancelApproved.mockResolvedValue(true);
  store.recordRefundNeeded.mockResolvedValue(true);
  store.paymentOrdersByIds.mockResolvedValue(new Map([['po_3431', PAID]]));
  store.findWpUserContact.mockResolvedValue({ email: 'admin@klinik.test', name: 'Admin Klinik' });
  db.prisma.paymentOrder.findFirst.mockResolvedValue(null);
  sessions.findSessionById.mockResolvedValue(sessionRow());
  clinics.findClinicById.mockResolvedValue({
    id: BigInt(CLINIC),
    name: 'Klinik 45',
    email: 'klinik@klinik.test',
    clinicAdminId: BigInt(ADMIN_WP),
  });
  email.sendEmail.mockResolvedValue({ ok: true });
});

describe('which cancelled bookings owe a refund', () => {
  it('waiting for its psychologist: closes the record through closeOnCancel', async () => {
    approval.closeOnCancel.mockResolvedValue(true);
    store.findApproval.mockResolvedValue(record({ state: 'CANCELLED', refundStatus: 'NEEDED' }));

    expect(await flagRefundOnCancel(APPT, PSIKOLOG, NOW)).toBe(true);

    expect(approval.closeOnCancel).toHaveBeenCalledWith(APPT, 'u_psi', NOW);
    expect(store.cancelApproved).not.toHaveBeenCalled();
    expect(store.recordRefundNeeded).not.toHaveBeenCalled();
  });

  it('approved and booked (booking 3431): APPROVED → CANCELLED with the refund NEEDED, by the canceller', async () => {
    store.findApproval.mockResolvedValue(record());

    expect(await flagRefundOnCancel(APPT, PSIKOLOG, NOW)).toBe(true);

    expect(store.cancelApproved).toHaveBeenCalledWith(APPT, NOW, 'u_psi');
    expect(store.recordRefundNeeded).not.toHaveBeenCalled();
    expect(log.logging.audit).toHaveBeenCalledWith(
      'session.cancelled_paid',
      expect.objectContaining({
        userId: 'u_psi',
        resourceId: String(APPT),
        metadata: expect.objectContaining({ via: 'approved', cancelledBy: 'PROFESSIONAL', paymentOrderId: 'po_3431' }),
      }),
    );
  });

  it('approved by hand-marked payment (no order) still owes the refund', async () => {
    store.findApproval.mockResolvedValue(record({ paymentOrderId: null }));

    expect(await flagRefundOnCancel(APPT, PSIKOLOG, NOW)).toBe(true);

    const sent = email.sendEmail.mock.calls[0][0];
    expect(sent.text).toContain('ditandai lunas oleh staf');
  });

  it('no approval record but a paid order (switch off): a CANCELLED record that owes the refund', async () => {
    db.prisma.paymentOrder.findFirst.mockResolvedValue({ id: 'po_3431', status: 'paid' });

    expect(await flagRefundOnCancel(APPT, PSIKOLOG, NOW)).toBe(true);

    expect(db.prisma.paymentOrder.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { appointmentId: String(APPT), status: 'paid' } }),
    );
    expect(store.recordRefundNeeded).toHaveBeenCalledWith({
      appointmentId: APPT,
      doctorWpUserId: DOCTOR,
      clinicId: CLINIC,
      paymentOrderId: 'po_3431',
      now: NOW,
    });
  });

  it('no approval record and no paid order: unpaid, nothing to flag', async () => {
    expect(await flagRefundOnCancel(APPT, PSIKOLOG, NOW)).toBe(false);

    expect(store.recordRefundNeeded).not.toHaveBeenCalled();
    expect(log.logging.audit).not.toHaveBeenCalled();
    expect(email.sendEmail).not.toHaveBeenCalled();
  });

  it.each([
    ['already owed (rejected)', record({ state: 'REJECTED', refundStatus: 'NEEDED' })],
    ['already refunded', record({ state: 'CANCELLED', refundStatus: 'DONE' })],
    ['still AWAITING (closeOnCancel lost a race)', record({ state: 'AWAITING' })],
  ])('a record that is %s is left alone', async (_label, rec) => {
    store.findApproval.mockResolvedValue(rec);

    expect(await flagRefundOnCancel(APPT, PSIKOLOG, NOW)).toBe(false);

    expect(store.cancelApproved).not.toHaveBeenCalled();
    expect(store.recordRefundNeeded).not.toHaveBeenCalled();
    expect(email.sendEmail).not.toHaveBeenCalled();
  });

  it('a second call (the record already moved) writes no second audit row or mail', async () => {
    store.findApproval.mockResolvedValue(record());
    store.cancelApproved.mockResolvedValue(false);

    expect(await flagRefundOnCancel(APPT, PSIKOLOG, NOW)).toBe(false);

    expect(log.logging.audit).not.toHaveBeenCalled();
    expect(email.sendEmail).not.toHaveBeenCalled();
  });

  it('a paid order whose refund a late payment already recorded: no second mail', async () => {
    db.prisma.paymentOrder.findFirst.mockResolvedValue({ id: 'po_3431', status: 'paid' });
    store.recordRefundNeeded.mockResolvedValue(false);

    expect(await flagRefundOnCancel(APPT, PSIKOLOG, NOW)).toBe(false);
    expect(email.sendEmail).not.toHaveBeenCalled();
  });
});

describe('telling the clinic', () => {
  beforeEach(() => {
    store.findApproval.mockResolvedValue(record());
  });

  it('mails the clinic admin when the psychologist cancelled', async () => {
    await flagRefundOnCancel(APPT, PSIKOLOG, NOW);

    expect(email.sendEmail).toHaveBeenCalledTimes(1);
    const sent = email.sendEmail.mock.calls[0][0];
    expect(sent.to).toBe('admin@klinik.test');
    expect(sent.template).toBe('refund-on-cancel');
    expect(sent.subject).toContain('perlu refund');
    expect(sent.text).toContain('dibatalkan oleh psikolog');
    expect(sent.text).toContain('Rp 10.000');
    expect(sent.text).toContain('#49913');
    expect(sent.text).toContain('/dashboard/persetujuan?tab=refund');
  });

  it("says so when it was the client's own cancel", async () => {
    await flagRefundOnCancel(APPT, CLIENT_CANCELLER, NOW);

    expect(email.sendEmail.mock.calls[0][0].text).toContain('dibatalkan oleh klien sendiri');
  });

  it('does not mail the clinic admin about their own cancel; the record and audit stand', async () => {
    expect(await flagRefundOnCancel(APPT, CLINIC_ADMIN, NOW)).toBe(true);

    expect(store.cancelApproved).toHaveBeenCalled();
    expect(log.logging.audit).toHaveBeenCalledTimes(1);
    expect(email.sendEmail).not.toHaveBeenCalled();
  });

  it('a failed mail is logged and does not undo the flag', async () => {
    email.sendEmail.mockRejectedValue(new Error('smtp down'));

    expect(await flagRefundOnCancel(APPT, PSIKOLOG, NOW)).toBe(true);

    expect(log.logging.error).toHaveBeenCalledWith(
      'Refund on cancel: the mail to the clinic failed',
      expect.any(Error),
      expect.objectContaining({ resourceId: String(APPT) }),
    );
  });

  it('with nobody to mail, the gap is logged', async () => {
    clinics.findClinicById.mockResolvedValue({ id: 45n, name: 'Klinik 45', email: '', clinicAdminId: 0n });

    expect(await flagRefundOnCancel(APPT, PSIKOLOG, NOW)).toBe(true);

    expect(email.sendEmail).not.toHaveBeenCalled();
    expect(log.logging.warn).toHaveBeenCalled();
  });

  it('writes the record before the audit row and the mail', async () => {
    const calls: string[] = [];
    store.cancelApproved.mockImplementation(async () => (calls.push('record'), true));
    log.logging.audit.mockImplementation(async () => void calls.push('audit'));
    email.sendEmail.mockImplementation(async () => (calls.push('mail'), { ok: true }));

    await flagRefundOnCancel(APPT, PSIKOLOG, NOW);

    expect(calls).toEqual(['record', 'audit', 'mail']);
  });
});

describe('the mail', () => {
  it('shows a USD charge with its rupiah figure', () => {
    const built = buildRefundOnCancelEmail(
      sessionRow(),
      PSIKOLOG,
      { ...PAID, gateway: 'paypal', chargedCurrency: 'USD', chargedAmount: 25, expectedAmount: 400000 },
      'Admin',
    );
    expect(built.text).toContain('USD 25.00 (Rp 400.000)');
  });

  it('escapes the client name in the html', () => {
    const row = { ...(sessionRow() as object), clientName: '<b>x</b>' } as never;
    expect(buildRefundOnCancelEmail(row, PSIKOLOG, null, 'Admin').html).not.toContain('<b>x</b>');
  });
});

// Paket sesi (fase 2): jalur ini kini bertanya "sesi paket?" — di tes ini selalu bukan.
vi.mock('@/services/packages/session-hooks', () => ({
  isPackageAppointmentSafe: async () => false,
  settlePackageSessionSafe: async () => null,
}));
