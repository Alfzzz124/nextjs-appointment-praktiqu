// tests/unit/packages/refund-exclusion.test.ts
/**
 * Sesi paket dikecualikan dari refund-saat-batal (spec 2026-12-08 §4): uangnya melekat pada
 * pembelian, bukan pada janji. Termasuk penolakan persetujuan.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const db = vi.hoisted(() => ({ prisma: { sessionApproval: { updateMany: vi.fn() }, paymentOrder: { findFirst: vi.fn() } } }));
vi.mock('@/lib/db', () => db);
const hooks = vi.hoisted(() => ({ isPackageAppointmentSafe: vi.fn(), settlePackageSessionSafe: vi.fn() }));
vi.mock('@/services/packages/session-hooks', () => hooks);
const approval = vi.hoisted(() => ({ closeOnCancel: vi.fn() }));
vi.mock('@/services/approval/service', () => approval);
const email = vi.hoisted(() => ({ sendEmail: vi.fn() }));
vi.mock('@/lib/email', () => email);
const log = vi.hoisted(() => ({ logging: { audit: vi.fn(), error: vi.fn(), warn: vi.fn() } }));
vi.mock('@/lib/logging', () => log);

import { cancelApproved, claimDecision } from '@/services/approval/store';
import { CLIENT_CANCELLER, flagRefundOnCancel } from '@/services/payments/refund-on-cancel';
import { buildClientAwaitingEmail, buildClientRejectedEmail } from '@/services/approval/emails';

const NOW = new Date('2026-12-09T03:00:00Z');

beforeEach(() => {
  vi.clearAllMocks();
  db.prisma.sessionApproval.updateMany.mockResolvedValue({ count: 1 });
});

describe('store', () => {
  it('penolakan biasa: refund NEEDED (tidak berubah)', async () => {
    await claimDecision(7, { state: 'REJECTED', decidedBy: 'u', decidedAt: NOW, rejectReason: 'x' });
    expect(db.prisma.sessionApproval.updateMany.mock.calls[0][0].data.refundStatus).toBe('NEEDED');
  });
  it('penolakan sesi paket: refund NONE', async () => {
    await claimDecision(7, { state: 'REJECTED', decidedBy: 'u', decidedAt: NOW, rejectReason: 'x' }, { refundOwed: false });
    expect(db.prisma.sessionApproval.updateMany.mock.calls[0][0].data.refundStatus).toBe('NONE');
  });
  it('cancelApproved untuk sesi paket: refund NONE', async () => {
    await cancelApproved(7, NOW, null, false);
    expect(db.prisma.sessionApproval.updateMany.mock.calls[0][0].data.refundStatus).toBe('NONE');
    await cancelApproved(8, NOW);
    expect(db.prisma.sessionApproval.updateMany.mock.calls[1][0].data.refundStatus).toBe('NEEDED');
  });
});

describe('flagRefundOnCancel', () => {
  it('sesi paket: permintaan persetujuan ditutup tanpa refund, tidak ada yang disurati', async () => {
    hooks.isPackageAppointmentSafe.mockResolvedValue(true);
    expect(await flagRefundOnCancel(7, CLIENT_CANCELLER, NOW)).toBe(false);
    expect(approval.closeOnCancel).toHaveBeenCalledWith(7, null, NOW, false);
    expect(db.prisma.paymentOrder.findFirst).not.toHaveBeenCalled();
    expect(email.sendEmail).not.toHaveBeenCalled();
  });
});

describe('email klien', () => {
  const facts = {
    clientName: 'Ada', professionalName: 'Dianda', serviceName: 'Konseling',
    startsAtUtc: new Date('2026-12-10T03:00:00Z'), timezone: 'Asia/Jakarta',
  };
  it('menunggu persetujuan, sesi paket: tidak menjanjikan refund', () => {
    const id = buildClientAwaitingEmail(facts, 'id', { paket: true });
    expect(id.text).toContain('kembali ke kuota paket Anda');
    expect(id.text).not.toContain('mengembalikan dana');
    const en = buildClientAwaitingEmail(facts, 'en', { paket: true });
    expect(en.text).toContain('goes back to your package');
    expect(en.text).not.toContain('refund');
  });
  it('menunggu persetujuan, booking biasa: kalimat lama tetap', () => {
    expect(buildClientAwaitingEmail(facts, 'id').text).toContain('klinik akan mengembalikan dana Anda');
  });
  it('ditolak, sesi paket: kuota kembali, tanpa refund', () => {
    const r = buildClientRejectedEmail({ ...facts, clinicName: 'Klinik Sehat', clinicEmail: 'a@k.test', clinicPhone: null }, 'id', { paket: true });
    expect(r.text).toContain('Sesi ini kembali ke kuota paket Anda');
    expect(r.text).not.toContain('dikembalikan oleh');
    expect(r.text).toContain('Klinik Sehat');
  });
});
