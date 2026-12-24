/**
 * Pengingat masa berlaku (H-14, H-3) dan aturan completed. Spec 2026-12-18 §3.
 */
import { describe, expect, it } from 'vitest';
import { LEGACY_PAY_TOKEN_UNTIL, isFullyConsumed, isPayTokenExpired, reminderPlan, remainingSessions } from '@/services/packages/policy';

const NOW = new Date('2026-12-18T03:00:00Z');
const DAY = 86_400_000;
const at = (days: number) => new Date(NOW.getTime() + days * DAY);
const p = (expiresAt: Date | null, h14: Date | null = null, h3: Date | null = null) => ({
  expiresAt,
  reminder14SentAt: h14,
  reminder3SentAt: h3,
});

describe('reminderPlan', () => {
  it('tanpa masa berlaku, tanpa sisa kuota, atau sudah lewat: tidak ada', () => {
    expect(reminderPlan(p(null), 3, NOW)).toBeNull();
    expect(reminderPlan(p(at(10)), 0, NOW)).toBeNull();
    expect(reminderPlan(p(at(-1)), 3, NOW)).toBeNull();
  });
  it('lebih dari 14 hari: belum', () => {
    expect(reminderPlan(p(at(20)), 3, NOW)).toBeNull();
  });
  it('tepat 14 hari: H-14 saja', () => {
    expect(reminderPlan(p(at(14)), 3, NOW)).toEqual({ send: 'h14', mark: ['h14'] });
  });
  it('H-14 sudah terkirim, masih 10 hari: tidak ada', () => {
    expect(reminderPlan(p(at(10), NOW), 3, NOW)).toBeNull();
  });
  it('keduanya jatuh tempo bersamaan: hanya H-3 dikirim, keduanya ditandai', () => {
    expect(reminderPlan(p(at(2)), 1, NOW)).toEqual({ send: 'h3', mark: ['h14', 'h3'] });
  });
  it('H-14 sudah, 3 hari tersisa: H-3 saja', () => {
    expect(reminderPlan(p(at(3), at(-11)), 1, NOW)).toEqual({ send: 'h3', mark: ['h3'] });
  });
  it('keduanya sudah: tidak ada', () => {
    expect(reminderPlan(p(at(1), at(-13), at(-2)), 1, NOW)).toBeNull();
  });
  it('H-3 sudah terkirim tanpa tanda H-14: H-14 tidak menyusul', () => {
    expect(reminderPlan(p(at(2), null, at(-1)), 1, NOW)).toBeNull();
  });
});

describe('remainingSessions dan isFullyConsumed', () => {
  const item = (quantity: number, statuses: string[]) => ({ quantity, sessions: statuses.map((status) => ({ status })) });
  it('sisa = Σ max(0, quantity − sesi tidak returned)', () => {
    expect(remainingSessions([item(4, ['consumed', 'scheduled', 'returned']), item(1, [])])).toBe(3);
  });
  it('completed hanya bila setiap item punya consumed sebanyak quantity', () => {
    expect(isFullyConsumed([item(2, ['consumed', 'consumed']), item(1, ['consumed'])])).toBe(true);
    expect(isFullyConsumed([item(2, ['consumed', 'scheduled'])])).toBe(false);
    expect(isFullyConsumed([item(1, ['returned', 'consumed'])])).toBe(true);
    expect(isFullyConsumed([])).toBe(false);
    expect(isFullyConsumed([item(1, ['consumed']), item(1, [])])).toBe(false);
  });
});

describe('isPayTokenExpired (spec 2026-12-18 §5.3)', () => {
  it('lebih tua dari 7 hari: kedaluwarsa; tepat 7 hari: belum', () => {
    expect(isPayTokenExpired(new Date(NOW.getTime() - 7 * DAY - 1000), NOW)).toBe(true);
    expect(isPayTokenExpired(new Date(NOW.getTime() - 7 * DAY), NOW)).toBe(false);
  });
  it('token lama tanpa waktu terbit: berlaku sampai LEGACY_PAY_TOKEN_UNTIL', () => {
    expect(LEGACY_PAY_TOKEN_UNTIL.toISOString()).toBe('2027-01-15T00:00:00.000Z');
    expect(isPayTokenExpired(null, new Date('2027-01-14T23:59:59Z'))).toBe(false);
    expect(isPayTokenExpired(null, new Date('2027-01-15T00:00:00Z'))).toBe(true);
  });
});
