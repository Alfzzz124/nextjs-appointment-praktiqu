/**
 * Batas waktu pembatalan, masa berlaku, dan batas tanggal penjadwalan paket.
 * Spec: docs/superpowers/specs/2026-12-08-paket-sesi-design.md §1, §4
 */
import { describe, expect, it } from 'vitest';
import {
  PACKAGE_CANCEL_CUTOFF_MINUTES,
  expiresAtFor,
  isBeforeCancelCutoff,
  lastSchedulableDate,
  validityLastDate,
} from '@/services/packages/policy';
import { MAX_ADVANCE_DAYS } from '@/services/booking/booking-policy';

describe('isBeforeCancelCutoff', () => {
  it('batasnya 24 jam, satu konstanta', () => {
    expect(PACKAGE_CANCEL_CUTOFF_MINUTES).toBe(1440);
  });
  it('lebih dari 24 jam sebelum mulai: boleh', () => {
    expect(isBeforeCancelCutoff('2026-12-10', '10:00:00', new Date('2026-12-09T09:59:00+07:00'))).toBe(true);
  });
  it('tepat 24 jam sebelum mulai: sudah lewat batas', () => {
    expect(isBeforeCancelCutoff('2026-12-10', '10:00:00', new Date('2026-12-09T10:00:00+07:00'))).toBe(false);
  });
  it('kurang dari 24 jam: lewat batas', () => {
    expect(isBeforeCancelCutoff('2026-12-10', '10:00', new Date('2026-12-09T10:01:00+07:00'))).toBe(false);
  });
});

describe('masa berlaku', () => {
  it('hari terakhir = tanggal lokal klinik saat lunas + masa berlaku', () => {
    // 20:00Z = 03:00 WIB tanggal 9.
    expect(validityLastDate(new Date('2026-12-08T20:00:00Z'), 90)).toBe('2027-03-09');
  });
  it('tanpa masa berlaku: null', () => {
    expect(validityLastDate(new Date('2026-12-08T20:00:00Z'), null)).toBeNull();
    expect(expiresAtFor(new Date('2026-12-08T20:00:00Z'), null)).toBeNull();
  });
  it('expiresAt = akhir hari terakhir, zona klinik', () => {
    expect(expiresAtFor(new Date('2026-12-08T03:00:00Z'), 1)!.toISOString()).toBe('2026-12-09T16:59:59.999Z');
  });
});

describe('lastSchedulableDate', () => {
  const now = new Date('2026-12-08T03:00:00Z'); // 10:00 WIB
  it('batas pemesanan publik 60 hari menang atas masa berlaku yang lebih panjang', () => {
    expect(MAX_ADVANCE_DAYS).toBe(60);
    expect(lastSchedulableDate(now, '2027-03-08')).toBe('2027-02-06');
  });
  it('masa berlaku yang lebih pendek menang', () => {
    expect(lastSchedulableDate(now, '2026-12-20')).toBe('2026-12-20');
  });
  it('tanpa masa berlaku: batas pemesanan publik', () => {
    expect(lastSchedulableDate(now, null)).toBe('2027-02-06');
  });
});
