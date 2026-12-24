/**
 * Alokasi harga paket ke tiap sesi: proporsional, sisa pembulatan di sesi terakhir.
 * Spec: docs/superpowers/specs/2026-12-08-paket-sesi-design.md §1 "Sisa kuota dan alokasi"
 */
import { describe, expect, it } from 'vitest';
import { Prisma } from '@prisma/client';
import { allocate, fromMinor, purchasePricing, sessionAmount, toMinor, type PricingMapping } from '@/services/packages/allocation';
import { idrFromUsd } from '@/repositories/wp/usd-price-marker';
import { notInternational, type ClinicPaymentSettings } from '@/services/payments/intl-pricing';

const intl: ClinicPaymentSettings = {
  clinicId: 4,
  international: true,
  methods: ['xendit', 'paypal', 'card'],
  rate: new Prisma.Decimal(16000),
  markupPercent: new Prisma.Decimal(0),
  fixedFeeIdr: new Prisma.Decimal(0),
  source: { fxRate: 'clinic', markupPercent: 'default', fixedFeeIdr: 'default' },
  problems: [],
};

const sum = (rows: { allocatedMinor: number; allocatedLastMinor: number }[], qty: number[]) =>
  rows.reduce((s, r, i) => s + r.allocatedMinor * (qty[i] - 1) + (i === rows.length - 1 ? r.allocatedLastMinor : r.allocatedMinor), 0);

describe('allocate', () => {
  it('contoh spec: 1× Tes Rp300.000 + 3× Konseling Rp425.000, paket Rp1.500.000', () => {
    const rows = allocate(1_500_000, [
      { quantity: 1, normalMinor: 300_000 },
      { quantity: 3, normalMinor: 425_000 },
    ]);
    expect(rows).toEqual([
      { allocatedMinor: 285_714, allocatedLastMinor: 285_714 },
      { allocatedMinor: 404_761, allocatedLastMinor: 404_764 },
    ]);
    expect(sum(rows, [1, 3])).toBe(1_500_000);
  });

  it('semua layanan gratis: dibagi rata, sisa di sesi terakhir', () => {
    const rows = allocate(1000, [
      { quantity: 1, normalMinor: 0 },
      { quantity: 2, normalMinor: 0 },
    ]);
    expect(rows).toEqual([
      { allocatedMinor: 333, allocatedLastMinor: 333 },
      { allocatedMinor: 333, allocatedLastMinor: 334 },
    ]);
  });

  it('angka besar tidak kehilangan presisi (BigInt)', () => {
    const rows = allocate(99_000_000, [{ quantity: 20, normalMinor: 90_000_000 }]);
    expect(rows[0].allocatedMinor * 19 + rows[0].allocatedLastMinor).toBe(99_000_000);
  });
});

describe('satuan uang', () => {
  it('USD dalam sen, IDR dalam rupiah', () => {
    expect(toMinor('23.68', 'USD')).toBe(2368);
    expect(toMinor(new Prisma.Decimal('404761'), 'IDR')).toBe(404761);
    expect(fromMinor(2370, 'USD').toFixed(2)).toBe('23.70');
    expect(fromMinor(404764, 'IDR').toFixed(0)).toBe('404764');
  });
});

describe('sessionAmount', () => {
  const item = { quantity: 3, allocatedAmount: new Prisma.Decimal(404761), allocatedLast: new Prisma.Decimal(404764) };
  const biasa = (n: number) => Array.from({ length: n }, () => new Prisma.Decimal(404761));

  it('sesi hidup ke-quantity dari item terakhir menanggung sisa pembulatan', () => {
    expect(sessionAmount(item, true, biasa(2)).toFixed(0)).toBe('404764');
    expect(sessionAmount(item, true, biasa(1)).toFixed(0)).toBe('404761');
  });

  it('item yang bukan terakhir selalu allocatedAmount', () => {
    expect(sessionAmount(item, false, biasa(2)).toFixed(0)).toBe('404761');
  });

  it('sisa pembulatan tidak diberikan dua kali: penanggungnya masih hidup', () => {
    // A (biasa), B (biasa), C (penanggung sisa) terjadwal; A dikembalikan; D dijadwalkan.
    const hidup = [new Prisma.Decimal(404761), new Prisma.Decimal(404764)];
    expect(sessionAmount(item, true, hidup).toFixed(0)).toBe('404761');
  });
});

/** PRNG kecil yang bisa diulang (mulberry32): kegagalan selalu bisa direproduksi dari seed-nya. */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe('sessionAmount — properti (spec 2026-12-18 §5.2)', () => {
  it('500 pembelian acak × 80 langkah jadwal/kembali/pakai: Σ sesi hidup ≤ harga, dan = harga saat kuota penuh', () => {
    for (let seed = 1; seed <= 500; seed++) {
      const r = rng(seed);
      const int = (lo: number, hi: number) => lo + Math.floor(r() * (hi - lo + 1));
      const n = int(1, 4);
      const inputs = Array.from({ length: n }, () => ({ quantity: int(1, 5), normalMinor: int(0, 3) * 150_000 + int(0, 99_999) }));
      const total = int(1, 5_000_000);
      const alloc = allocate(total, inputs);
      const items = inputs.map((it, i) => ({
        quantity: it.quantity,
        allocatedAmount: new Prisma.Decimal(alloc[i].allocatedMinor),
        allocatedLast: new Prisma.Decimal(alloc[i].allocatedLastMinor),
      }));
      type S = { item: number; amount: Prisma.Decimal; status: 'scheduled' | 'consumed' | 'returned' };
      const sessions: S[] = [];
      const live = (i: number) => sessions.filter((s) => s.item === i && s.status !== 'returned');
      const sum = () =>
        sessions.filter((s) => s.status !== 'returned').reduce((acc, s) => acc.add(s.amount), new Prisma.Decimal(0));
      const schedule = (i: number) =>
        sessions.push({ item: i, status: 'scheduled', amount: sessionAmount(items[i], i === n - 1, live(i).map((s) => s.amount)) });

      for (let step = 0; step < 80; step++) {
        const op = r();
        if (op < 0.55) {
          const i = int(0, n - 1);
          if (live(i).length < items[i].quantity) schedule(i);
        } else {
          const open = sessions.filter((s) => s.status === 'scheduled');
          if (open.length > 0) open[int(0, open.length - 1)].status = op < 0.8 ? 'returned' : 'consumed';
        }
        expect(sum().lte(total), `seed ${seed}, langkah ${step}`).toBe(true);
      }
      for (let i = 0; i < n; i++) while (live(i).length < items[i].quantity) schedule(i);
      expect(sum().toNumber(), `seed ${seed}: kuota penuh`).toBe(total);
    }
  });
});

const mapping = (id: number, charges: string, priceUsd: string | null, duration = 60): PricingMapping => ({
  id: BigInt(id), serviceId: BigInt(id + 1000), name: `Layanan ${id}`, durationMinutes: duration, charges, priceUsd,
});

describe('purchasePricing', () => {
  const items = [
    { mappingId: 1n, quantity: 1, sortOrder: 0 },
    { mappingId: 2n, quantity: 3, sortOrder: 1 },
  ];

  it('klinik biasa: rupiah, salinan nama/durasi/harga normal', () => {
    const p = purchasePricing(
      { price: 1_500_000, priceUsd: null, items },
      new Map([['1', mapping(1, '300000', null, 90)], ['2', mapping(2, '425000', null)]]),
      notInternational(4),
    );
    expect(p.currency).toBe('IDR');
    expect(p.price).toBe(1_500_000);
    expect(p.priceUsd).toBeNull();
    expect(p.items.map((i) => [i.serviceName, i.durationMinutes, i.quantity, i.normalPrice.toFixed(0), i.allocatedAmount.toFixed(0), i.allocatedLast.toFixed(0), i.sortOrder])).toEqual([
      ['Layanan 1', 90, 1, '300000', '285714', '285714', 0],
      ['Layanan 2', 60, 3, '425000', '404761', '404764', 1],
    ]);
  });

  it('klinik internasional berkurs, harga dolar: alokasi dalam sen dari harga dolar layanan', () => {
    const p = purchasePricing(
      { price: 1_440_000, priceUsd: new Prisma.Decimal('90.00'), items },
      new Map([['1', mapping(1, '320000', '20.00')], ['2', mapping(2, '400000', '25.00')]]),
      intl,
    );
    expect(p.currency).toBe('USD');
    expect(p.priceUsd!.toFixed(2)).toBe('90.00');
    expect(p.price).toBe(idrFromUsd(new Prisma.Decimal('90.00'), new Prisma.Decimal(16000)));
    expect(p.items.map((i) => [i.allocatedAmount.toFixed(2), i.allocatedLast.toFixed(2)])).toEqual([
      ['18.94', '18.94'],
      ['23.68', '23.70'],
    ]);
  });

  it('harga dolar tapi klinik tidak lagi internasional: kembali ke rupiah', () => {
    const p = purchasePricing(
      { price: 1_440_000, priceUsd: new Prisma.Decimal('90.00'), items },
      new Map([['1', mapping(1, '320000', '20.00')], ['2', mapping(2, '400000', '25.00')]]),
      notInternational(4),
    );
    expect(p.currency).toBe('IDR');
    expect(p.price).toBe(1_440_000);
    expect(p.priceUsd).toBeNull();
  });
});
