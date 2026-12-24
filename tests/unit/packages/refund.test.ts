/**
 * Refund batal staf (spec 2026-12-18 §2): harga − nilai sesi yang memakai kuota. Sesi consumed dan
 * sesi scheduled yang sudah mulai dihitung terpakai; sesi yang belum mulai dan sesi returned tidak.
 */
import { describe, expect, it } from 'vitest';
import { Prisma } from '@prisma/client';
import type { SessionStatus } from '@/repositories/wp/sessions.repo';
import {
  awaitingApprovalIds, keptAmounts, moneyString, purchaseCurrency, refundAmountFor, sessionStarted, sessionUsesQuota,
} from '@/services/packages/refund';

const NOW = new Date('2026-12-18T03:00:00Z'); // 10:00 WIB
const d = (v: string) => new Prisma.Decimal(v);
const ses = (appointmentId: number, status: string, amount: string) => ({ appointmentId: BigInt(appointmentId), status, amount: d(amount) });
const row = (slotDate: string | null, startTime: string | null, status: SessionStatus = 'BOOKED') => ({ slotDate, startTime, timezone: 'Asia/Jakarta', status });
const NONE = new Set<number>();

describe('sessionStarted', () => {
  it('tepat pada jam mulai atau sesudahnya: sudah mulai; semenit sebelumnya: belum', () => {
    expect(sessionStarted(row('2026-12-18', '10:00:00'), NOW)).toBe(true);
    expect(sessionStarted(row('2026-12-17', '15:00:00'), NOW)).toBe(true);
    expect(sessionStarted(row('2026-12-18', '10:01:00'), NOW)).toBe(false);
  });
  it('jam mulai dibaca di zona waktu janji, bukan Asia/Jakarta', () => {
    // 11:00 WIT = 02:00Z (sudah lewat); bila dibaca sebagai WIB = 04:00Z (belum).
    expect(sessionStarted({ ...row('2026-12-18', '11:00:00'), timezone: 'Asia/Jayapura' }, NOW)).toBe(true);
  });
  it('tanpa janji, tanggal, atau jam: belum mulai', () => {
    expect(sessionStarted(undefined, NOW)).toBe(false);
    expect(sessionStarted(row(null, '10:00:00'), NOW)).toBe(false);
    expect(sessionStarted(row('2026-12-18', null), NOW)).toBe(false);
  });
});

describe('sessionUsesQuota: sesi yang tetap terpakai saat staf membatalkan', () => {
  const past = ['2026-12-17', '09:00:00'] as const;
  const future = ['2026-12-22', '10:00:00'] as const;
  const uses = (quota: string, r: ReturnType<typeof row> | undefined, awaiting = false) => sessionUsesQuota(quota, r, awaiting, NOW);

  it('consumed selalu terpakai; returned tidak pernah', () => {
    expect(uses('consumed', undefined)).toBe(true);
    expect(uses('returned', row(...past, 'CHECK_OUT'))).toBe(false);
  });
  it('CHECK_IN / CHECK_OUT terpakai berapa pun jamnya', () => {
    expect(uses('scheduled', row(...future, 'CHECK_IN'))).toBe(true);
    expect(uses('scheduled', row(...future, 'CHECK_OUT'))).toBe(true);
    expect(uses('scheduled', row(...past, 'CHECK_IN'))).toBe(true);
  });
  it('sudah mulai: terpakai, kecuali masih menunggu persetujuan psikolog', () => {
    expect(uses('scheduled', row(...past, 'BOOKED'))).toBe(true);
    expect(uses('scheduled', row(...past, 'CANCELLED'))).toBe(true);
    expect(uses('scheduled', row(...past, 'PENDING'), true)).toBe(false);
  });
  it('janji yang masih PENDING tidak pernah terpakai, apa pun jamnya dan dengan atau tanpa catatan persetujuan', () => {
    expect(uses('scheduled', row(...past, 'PENDING'))).toBe(false);
    expect(uses('scheduled', row(...past, 'PENDING'), true)).toBe(false);
    expect(uses('scheduled', row(...future, 'PENDING'))).toBe(false);
  });
  it('catatan AWAITING yang tertinggal diabaikan bila janjinya sudah BOOKED (dikonfirmasi dari dasbor KiviCare)', () => {
    expect(uses('scheduled', row(...past, 'BOOKED'), true)).toBe(true);
    expect(uses('scheduled', row(...past, 'CANCELLED'), true)).toBe(false);
  });
  it('belum mulai atau janjinya hilang: tidak terpakai', () => {
    expect(uses('scheduled', row(...future, 'BOOKED'))).toBe(false);
    expect(uses('scheduled', undefined)).toBe(false);
  });
});

describe('awaitingApprovalIds: menunggu persetujuan pada saat tertentu', () => {
  const at = NOW;
  const ms = (n: number) => new Date(NOW.getTime() + n);
  it('AWAITING, atau baru diputuskan pada/sesudah saat itu (ditutup oleh pembatalannya sendiri)', () => {
    const ids = awaitingApprovalIds(new Map([
      [1, { state: 'AWAITING', decidedAt: null }],
      [2, { state: 'CANCELLED', decidedAt: at }],
      [3, { state: 'REJECTED', decidedAt: ms(60_000) }],
      [4, { state: 'APPROVED', decidedAt: ms(-1) }],
      [5, { state: 'APPROVED', decidedAt: ms(60_000) }], // disusulkan karena janjinya sudah BOOKED
    ]), at);
    expect([...ids]).toEqual([1, 2, 3]);
  });
});

describe('refund IDR', () => {
  const p = {
    currency: 'IDR', price: 1_500_000, priceUsd: null,
    items: [{ sessions: [ses(901, 'consumed', '375000'), ses(902, 'scheduled', '375000'), ses(903, 'scheduled', '375000'), ses(904, 'returned', '375000')] }],
  };
  const rows = new Map([
    [902, row('2026-12-17', '09:00:00')], // sudah lewat, belum check-out
    [903, row('2026-12-22', '10:00:00')], // akan datang
  ]);

  it('consumed dan sesi yang sudah mulai dihitung terpakai; yang akan datang dan returned tidak', () => {
    const kept = keptAmounts(p, rows, NONE, NOW);
    expect(kept.map((k) => k.toFixed(0))).toEqual(['375000', '375000']);
    expect(refundAmountFor(p, kept).toFixed(0)).toBe('750000');
  });

  it('tanpa sesi terpakai: harga penuh; tidak pernah negatif', () => {
    expect(refundAmountFor(p, []).toFixed(0)).toBe('1500000');
    expect(refundAmountFor(p, [d('2000000')]).toFixed(0)).toBe('0');
  });
});

describe('refund USD (dalam sen, mata uang pembelian)', () => {
  const p = { currency: 'USD', price: 1_600_000, priceUsd: d('100.00'), items: [] };
  it('100.00 − 33.33 = 66.67', () => {
    expect(purchaseCurrency(p)).toBe('USD');
    expect(refundAmountFor(p, [d('33.33')]).toFixed(2)).toBe('66.67');
  });
  it('USD tanpa priceUsd diperlakukan rupiah', () => {
    expect(purchaseCurrency({ currency: 'USD', priceUsd: null })).toBe('IDR');
  });
});

describe('moneyString', () => {
  it('IDR bulat, USD dua desimal, null tetap null', () => {
    expect(moneyString(d('1500000'), 'IDR')).toBe('1500000');
    expect(moneyString(d('23.6'), 'USD')).toBe('23.60');
    expect(moneyString(null, 'IDR')).toBeNull();
  });
});
