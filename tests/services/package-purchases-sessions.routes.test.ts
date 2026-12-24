/**
 * Rute Janji Manual dari kuota dan slot staf (spec 2026-12-18 §2): validasi, Idempotency-Key
 * (replay, kunci dipakai ulang, masih berjalan), dan pemetaan galat.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ServiceScope } from '@/services/service-catalog/scope';
import { callRoute, type Role } from '../helpers/staff-request';

vi.mock('@/services/service-catalog/scope', async (orig) => ({
  ...(await orig<typeof import('@/services/service-catalog/scope')>()),
  scopeForRequest: vi.fn(),
}));
const svc = vi.hoisted(() => ({ scheduleByStaff: vi.fn(), staffSlots: vi.fn(), findStaffSessionAt: vi.fn() }));
vi.mock('@/services/packages/staff-sessions.service', () => svc);
const staff = vi.hoisted(() => ({ getStaffPurchase: vi.fn() }));
vi.mock('@/services/packages/staff.service', () => staff);
const idem = vi.hoisted(() => ({ claimIdempotencyKey: vi.fn(), completeIdempotencyKey: vi.fn(), releaseIdempotencyKey: vi.fn() }));
vi.mock('@/services/public/booking-idempotency.service', async (orig) => ({
  ...(await orig<typeof import('@/services/public/booking-idempotency.service')>()),
  ...idem,
}));

import { scopeForRequest } from '@/services/service-catalog/scope';
import { fingerprintOf } from '@/services/public/booking-idempotency.service';
import { signAppointmentToken, verifyAppointmentIdToken } from '@/lib/public/appointment-token';
import * as sessionsRoute from '@/app/api/v1/package-purchases/[id]/sessions/route';
import * as slotsRoute from '@/app/api/v1/package-purchases/[id]/slots/route';

const PUR = 'clpembelian000000000000001';
const ITEM = 'clpitem0000000000000000001';
const SCOPE: ServiceScope = { clinicId: 4n, doctorId: null, empty: false };
const BODY = { purchaseItemId: ITEM, date: '2026-12-22', startTime: '10:00' };
const PARSED = { ...BODY, outsideSchedule: false };

const post = (role: Role | null, body: unknown, headers: Record<string, string> = {}) =>
  callRoute(sessionsRoute.POST, { method: 'POST', path: `/api/v1/package-purchases/${PUR}/sessions`, role, body, headers, params: { id: PUR } });

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(scopeForRequest).mockResolvedValue({ scope: SCOPE });
  svc.scheduleByStaff.mockResolvedValue({ appointmentId: 950 });
  staff.getStaffPurchase.mockResolvedValue({ id: PUR });
  idem.claimIdempotencyKey.mockResolvedValue({ kind: 'claimed' });
  idem.completeIdempotencyKey.mockResolvedValue(undefined);
  idem.releaseIdempotencyKey.mockResolvedValue(undefined);
});

describe('POST …/sessions', () => {
  it('tanpa Authorization: 401', async () => {
    expect((await post(null, BODY)).status).toBe(401);
  });

  it.each<Role>(['RECEPTIONIST', 'PROFESSIONAL', 'CLINIC_ADMIN', 'SUPER_ADMIN'])('%s tanpa kunci: 201 { data: { appointmentId, purchase } }', async (role) => {
    const res = await post(role, BODY);
    expect(res.status).toBe(201);
    expect(res.json).toEqual({ data: { appointmentId: 950, appointmentToken: signAppointmentToken(950), purchase: { id: PUR } } });
    expect(svc.scheduleByStaff).toHaveBeenCalledWith(PUR, SCOPE, expect.objectContaining({ role }), PARSED);
    expect(idem.claimIdempotencyKey).not.toHaveBeenCalled();
  });

  it('dengan kunci: diklaim dengan awalan paket-staf dan sidik badan, lalu dicatat dengan appointmentId', async () => {
    const res = await post('RECEPTIONIST', BODY, { 'Idempotency-Key': 'abc-123' });
    expect(res.status).toBe(201);
    expect(idem.claimIdempotencyKey).toHaveBeenCalledWith(`paket-staf:${PUR}:abc-123`, fingerprintOf(PARSED), expect.any(Function));
    expect(idem.completeIdempotencyKey).toHaveBeenCalledWith(`paket-staf:${PUR}:abc-123`, 950);
  });

  it('replay: 200 dengan janji yang sama, service tidak dipanggil lagi', async () => {
    idem.claimIdempotencyKey.mockResolvedValue({ kind: 'replay', appointmentId: 950 });
    const res = await post('RECEPTIONIST', BODY, { 'Idempotency-Key': 'abc-123' });
    expect(res.status).toBe(200);
    expect(res.json).toEqual({ data: { appointmentId: 950, appointmentToken: signAppointmentToken(950), purchase: { id: PUR } } });
    expect(svc.scheduleByStaff).not.toHaveBeenCalled();
  });

  it('kunci untuk badan lain: 422 idempotency_key_reused; masih berjalan: 409 booking_in_progress + Retry-After', async () => {
    idem.claimIdempotencyKey.mockResolvedValueOnce({ kind: 'fingerprint_mismatch' });
    expect((await post('RECEPTIONIST', BODY, { 'Idempotency-Key': 'k' })).json.code).toBe('idempotency_key_reused');
    idem.claimIdempotencyKey.mockResolvedValueOnce({ kind: 'in_progress' });
    const res = await post('RECEPTIONIST', BODY, { 'Idempotency-Key': 'k' });
    expect(res.status).toBe(409);
    expect(res.json.code).toBe('booking_in_progress');
    expect(res.headers.get('Retry-After')).toBe('2');
  });

  it('kunci > 128 karakter: 400 invalid_idempotency_key', async () => {
    const res = await post('RECEPTIONIST', BODY, { 'Idempotency-Key': 'x'.repeat(129) });
    expect(res.status).toBe(400);
    expect(res.json.code).toBe('invalid_idempotency_key');
  });

  it.each(['pàket', 'a\tb'])('kunci di luar ASCII cetak (%j): 400 invalid_idempotency_key', async (key) => {
    const res = await post('RECEPTIONIST', BODY, { 'Idempotency-Key': key });
    expect(res.status).toBe(400);
    expect(res.json.code).toBe('invalid_idempotency_key');
    expect(idem.claimIdempotencyKey).not.toHaveBeenCalled();
  });

  it('service menolak: kunci dilepas dan galatnya dipetakan (409 quota_exhausted)', async () => {
    svc.scheduleByStaff.mockRejectedValue({ _tag: 'conflict', code: 'quota_exhausted', message: 'Kuota habis' });
    const res = await post('RECEPTIONIST', BODY, { 'Idempotency-Key': 'abc' });
    expect(res.status).toBe(409);
    expect(res.json.code).toBe('quota_exhausted');
    expect(idem.releaseIdempotencyKey).toHaveBeenCalledWith(`paket-staf:${PUR}:abc`);
  });

  it('galat slot membawa info sesi di tingkat atas', async () => {
    svc.scheduleByStaff.mockRejectedValue({
      _tag: 'unprocessable', code: 'slot_in_past', message: 'x', extra: { purchaseItemId: ITEM, date: '2026-12-22', startTime: '10:00' },
    });
    const res = await post('RECEPTIONIST', BODY);
    expect(res.status).toBe(422);
    expect(res.json).toMatchObject({ code: 'slot_in_past', purchaseItemId: ITEM, date: '2026-12-22', startTime: '10:00' });
  });

  it('token janji temu bisa diverifikasi seperti token booking publik (nomor register, spec §5b)', async () => {
    const res = await post('RECEPTIONIST', BODY);
    expect(verifyAppointmentIdToken(res.json.data.appointmentToken)).toBe(950);
  });

  it('catatan ≤ 1000 diteruskan apa adanya', async () => {
    await post('RECEPTIONIST', { ...BODY, notes: '  sesi daring  ' });
    expect(svc.scheduleByStaff).toHaveBeenCalledWith(PUR, SCOPE, expect.anything(), { ...PARSED, notes: '  sesi daring  ' });
  });

  it.each([[{}], [{ ...BODY, date: '22-12-2026' }], [{ ...BODY, outsideSchedule: 'ya' }], [{ ...BODY, extra: 1 }], [{ ...BODY, date: '2027-02-30' }], [{ ...BODY, startTime: '10:75' }], [{ ...BODY, startTime: '25:00' }], [{ ...BODY, notes: 'x'.repeat(1001) }]])('badan %j: 422 validation_failed', async (body) => {
    const res = await post('RECEPTIONIST', body);
    expect(res.status).toBe(422);
    expect(res.json.code).toBe('validation_failed');
    expect(svc.scheduleByStaff).not.toHaveBeenCalled();
  });

  it('sesi tersimpan tapi rincian gagal dibangun: 503 purchase_view_failed', async () => {
    staff.getStaffPurchase.mockRejectedValue(new Error('db down'));
    const res = await post('RECEPTIONIST', BODY);
    expect(res.status).toBe(503);
    expect(res.json.code).toBe('purchase_view_failed');
  });
});

describe('GET …/slots', () => {
  const get = (qs: string) =>
    callRoute(slotsRoute.GET, { method: 'GET', path: `/api/v1/package-purchases/${PUR}/slots?${qs}`, role: 'RECEPTIONIST', params: { id: PUR } });

  it('200 { data }', async () => {
    svc.staffSlots.mockResolvedValue({ purchaseItemId: ITEM, lastDate: '2027-02-16', days: [] });
    const res = await get(`purchaseItemId=${ITEM}&from=2026-12-20&to=2026-12-31`);
    expect(res.status).toBe(200);
    expect(res.json).toEqual({ data: { purchaseItemId: ITEM, lastDate: '2027-02-16', days: [] } });
    expect(svc.staffSlots).toHaveBeenCalledWith(PUR, SCOPE, ITEM, '2026-12-20', '2026-12-31');
  });

  it('item tidak sah: 400 invalid_item; rentang > 31 hari: 400 invalid_range', async () => {
    expect((await get('purchaseItemId=X&from=2026-12-20&to=2026-12-31')).json.code).toBe('invalid_item');
    expect((await get(`purchaseItemId=${ITEM}&from=2026-12-01&to=2027-01-31`)).json.code).toBe('invalid_range');
  });
});
