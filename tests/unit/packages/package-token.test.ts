import { describe, expect, it } from 'vitest';
import {
  SCHEDULE_TOKEN_RE,
  hashScheduleToken,
  readPackagePaymentToken,
  scheduleTokenFor,
  signPackagePaymentToken,
  verifyPackagePaymentToken,
} from '@/lib/public/package-token';
import { signAppointmentToken, verifyAppointmentIdToken } from '@/lib/public/appointment-token';

describe('token tautan paket', () => {
  it('32 byte base64url (43 karakter), stabil per pembelian, beda antar pembelian', () => {
    const a = scheduleTokenFor('clpaket0000000000000000001');
    expect(a).toMatch(SCHEDULE_TOKEN_RE);
    expect(Buffer.from(a, 'base64url')).toHaveLength(32);
    expect(scheduleTokenFor('clpaket0000000000000000001')).toBe(a);
    expect(scheduleTokenFor('clpaket0000000000000000002')).not.toBe(a);
  });
  it('yang disimpan hanya sha256 hex', () => {
    expect(hashScheduleToken('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  });
});

describe('token pembayaran paket', () => {
  it('bolak-balik ke id pembelian', () => {
    expect(verifyPackagePaymentToken(signPackagePaymentToken('clpaket0000000000000000001'))).toBe('clpaket0000000000000000001');
  });
  it('token janji temu bukan token paket, dan sebaliknya', () => {
    expect(verifyPackagePaymentToken(signAppointmentToken(7712))).toBeNull();
    expect(verifyAppointmentIdToken(signPackagePaymentToken('clpaket0000000000000000001'))).toBeNull();
  });
  it('tanda tangan palsu ditolak', () => {
    const t = signPackagePaymentToken('clpaket0000000000000000001');
    expect(verifyPackagePaymentToken(t.slice(0, -2) + 'xx')).toBeNull();
  });
});

describe('token pembayaran paket — waktu terbit (fase 3)', () => {
  const ID = 'clpaket0000000000000000001';
  it('membawa waktu terbit dalam detik', () => {
    const t = signPackagePaymentToken(ID, new Date('2026-12-18T03:00:00.900Z'));
    expect(readPackagePaymentToken(t)).toEqual({ purchaseId: ID, issuedAt: new Date('2026-12-18T03:00:00Z') });
    expect(verifyPackagePaymentToken(t)).toBe(ID);
  });
  it('token lama (sebelum fase 3) terbaca tanpa waktu terbit', () => {
    expect(readPackagePaymentToken(signAppointmentToken(`pkg:${ID}`))).toEqual({ purchaseId: ID, issuedAt: null });
  });
  it('waktu terbit bukan angka, atau bagian tambahan: ditolak', () => {
    expect(readPackagePaymentToken(signAppointmentToken(`pkg:${ID}:abc`))).toBeNull();
    expect(readPackagePaymentToken(signAppointmentToken(`pkg:${ID}:1:2`))).toBeNull();
  });
});
