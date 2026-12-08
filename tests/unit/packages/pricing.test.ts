// tests/unit/packages/pricing.test.ts
/**
 * Harga normal, hemat, dan penulisan harga paket (rupiah atau dolar).
 *
 * Spec: docs/superpowers/specs/2026-12-08-paket-sesi-design.md §2
 */
import { describe, expect, it } from 'vitest';
import { Prisma } from '@prisma/client';
import {
  chargesToIdr,
  normalPriceIdr,
  normalPriceUsd,
  packagePriceWrite,
  savingsIdr,
  savingsUsd,
} from '@/services/packages/pricing';
import { isPackageError } from '@/services/packages/errors';
import { notInternational, type ClinicPaymentSettings } from '@/services/payments/intl-pricing';

const intl = (rate: string | null): ClinicPaymentSettings => ({
  clinicId: 44,
  international: true,
  methods: rate === null ? ['xendit'] : ['xendit', 'paypal', 'card'],
  rate: rate === null ? null : new Prisma.Decimal(rate),
  markupPercent: new Prisma.Decimal('10'),
  fixedFeeIdr: new Prisma.Decimal('0'),
  source: { fxRate: rate === null ? null : 'clinic', markupPercent: 'clinic', fixedFeeIdr: 'default' },
  problems: [],
});

describe('chargesToIdr', () => {
  it.each([
    ['425000', 425000],
    [' 300000 ', 300000],
    ['0', 0],
    ['', null],
    ['Rp 250.000', null],
    [null, null],
  ])('%s → %s', (raw, want) => {
    expect(chargesToIdr(raw as string | null)).toBe(want);
  });
});

describe('harga normal dan hemat', () => {
  const items = [
    { quantity: 1, price: 300000, priceUsd: '18.00' },
    { quantity: 3, price: 425000, priceUsd: '25.50' },
  ];

  it('rupiah: Σ harga × jumlah', () => {
    expect(normalPriceIdr(items)).toBe(1575000);
  });

  it('rupiah: harga kosong dihitung 0', () => {
    expect(normalPriceIdr([{ quantity: 2, price: null, priceUsd: null }])).toBe(0);
  });

  it('dolar: hanya kalau semua item berharga dolar', () => {
    expect(normalPriceUsd(items)).toBe('94.50');
    expect(normalPriceUsd([...items, { quantity: 1, price: 1, priceUsd: null }])).toBeNull();
  });

  it('hemat tidak pernah negatif', () => {
    expect(savingsIdr(1500000, 1575000)).toBe(75000);
    expect(savingsIdr(2000000, 1575000)).toBe(0);
    expect(savingsUsd('90.00', '94.50')).toBe('4.50');
    expect(savingsUsd('99.00', '94.50')).toBe('0.00');
    expect(savingsUsd(null, '94.50')).toBeNull();
    expect(savingsUsd('90.00', null)).toBeNull();
  });
});

describe('packagePriceWrite', () => {
  it('rupiah disimpan apa adanya tanpa dolar', () => {
    expect(packagePriceWrite({ price: 1500000 }, notInternational(4))).toEqual({ price: 1500000, priceUsd: null });
  });

  it('dolar di klinik internasional berkurs: rupiah diturunkan dari kurs', () => {
    const r = packagePriceWrite({ priceUsd: '90.00' }, intl('16500'));
    expect(r.price).toBe(1485000);
    expect(r.priceUsd?.toFixed(2)).toBe('90.00');
  });

  it('dolar di klinik bukan internasional ditolak', () => {
    try {
      packagePriceWrite({ priceUsd: '90.00' }, notInternational(4));
      throw new Error('tidak menolak');
    } catch (e) {
      expect(isPackageError(e)).toBe(true);
      expect(e).toMatchObject({ _tag: 'unprocessable', code: 'usd_price_not_allowed', field: 'priceUsd' });
    }
  });

  it('dolar di klinik internasional tanpa kurs ditolak', () => {
    expect(() => packagePriceWrite({ priceUsd: '90.00' }, intl(null))).toThrow();
    try {
      packagePriceWrite({ priceUsd: '90.00' }, intl(null));
    } catch (e) {
      expect(e).toMatchObject({ _tag: 'unprocessable', code: 'fx_rate_required' });
    }
  });
});
