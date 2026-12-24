import { describe, expect, it } from 'vitest';
import {
  SCHEDULE_TOKEN_RE,
  hashScheduleToken,
  readPackagePaymentToken,
  scheduleTokenFor,
  signPackagePaymentToken,
  verifyPackagePaymentToken,
} from '@/lib/public/package-token';
import { signAppointmentToken, verifyAppointmentIdToken, verifyAppointmentToken } from '@/lib/public/appointment-token';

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
    const i = t.indexOf('.') + 1;
    expect(verifyPackagePaymentToken(t.slice(0, i) + (t[i] === 'A' ? 'B' : 'A') + t.slice(i + 1))).toBeNull();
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
  // Token baru yang dirakit tangan: tanda tangan sah atas `pkg:<id>:<waktu>`, waktu ditempel sesudahnya.
  const forge = (time: string) => {
    const sig = signAppointmentToken(`pkg:${ID}:${time}`).split('.')[1];
    return `${Buffer.from(`pkg:${ID}`).toString('base64url')}.${sig}${time}`;
  };
  it('waktu terbit bukan angka, berawalan nol, atau lebih dari 12 digit: ditolak', () => {
    expect(readPackagePaymentToken(forge('1'))).not.toBeNull();
    for (const time of ['abc', '1:2', '01', '1234567890123']) expect(readPackagePaymentToken(forge(time))).toBeNull();
  });
  it('FE yang live membaca id pembelian dari segmen pertama (PaketApi::idDariToken)', () => {
    const t = signPackagePaymentToken(ID);
    expect(t).toMatch(/^[A-Za-z0-9_-]{8,80}\.[A-Za-z0-9_-]{16,128}$/);
    const raw = Buffer.from(t.split('.')[0], 'base64url').toString('utf8');
    expect(raw.startsWith('pkg:')).toBe(true);
    expect(raw.slice(4)).toMatch(/^[a-z0-9]{10,40}$/);
    expect(raw.slice(4)).toBe(ID);
  });
  it('mengubah digit waktu mana pun membatalkan token', () => {
    const t = signPackagePaymentToken(ID, new Date('2026-12-18T03:00:00Z'));
    const start = t.indexOf('.') + 1 + 43;
    expect(t.slice(start)).toBe('1797562800');
    for (let i = start; i < t.length; i++) {
      for (const d of '0123456789') {
        if (d !== t[i]) expect(readPackagePaymentToken(t.slice(0, i) + d + t.slice(i + 1))).toBeNull();
      }
    }
  });
  it('token baru yang digit waktunya dibuang tidak diterima sebagai token lama', () => {
    const t = signPackagePaymentToken(ID);
    expect(readPackagePaymentToken(t.slice(0, t.indexOf('.') + 1 + 43))).toBeNull();
  });
  it('segmen pertama harus base64url kanonis', () => {
    const [head, sig] = signAppointmentToken(`pkg:${ID}`).split('.');
    expect(readPackagePaymentToken(`${head}=.${sig}`)).toBeNull();
  });
  it('token janji temu bukan token paket; token paket baru ditolak verifyAppointmentToken', () => {
    expect(readPackagePaymentToken(signAppointmentToken(7712))).toBeNull();
    expect(verifyAppointmentToken(signPackagePaymentToken(ID))).toBeNull();
  });
});
