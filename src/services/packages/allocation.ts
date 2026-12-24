// src/services/packages/allocation.ts
/**
 * Harga paket dibagi ke tiap sesi (spec 2026-12-08 §1). Murni.
 *
 * Nilai per sesi = floor(harga normal × harga paket ÷ total harga normal), dalam satuan
 * terkecil (rupiah, atau sen untuk pembelian USD). Seluruh sisa pembulatan ditaruh di
 * `allocatedLast` item terakhir, supaya jumlah semua sesi PERSIS harga paket. BigInt,
 * karena harga × harga rupiah melewati Number.MAX_SAFE_INTEGER.
 */
import { Prisma } from '@prisma/client';
import { idrFromUsd } from '@/repositories/wp/usd-price-marker';
import type { ClinicPaymentSettings } from '@/services/payments/intl-pricing';
import { chargesToIdr } from './pricing';

export type PurchaseCurrency = 'IDR' | 'USD';
export type AllocationInput = { quantity: number; normalMinor: number };
export type AllocationRow = { allocatedMinor: number; allocatedLastMinor: number };

/** Durasi bila mapping tidak menyebutnya — sama dengan booking publik. */
export const DEFAULT_SESSION_MINUTES = 30;

export function allocate(totalMinor: number, items: AllocationInput[]): AllocationRow[] {
  if (items.length === 0) return [];
  const total = BigInt(totalMinor);
  const sessions = BigInt(items.reduce((s, i) => s + i.quantity, 0));
  const sumNormal = items.reduce((s, i) => s + BigInt(i.normalMinor) * BigInt(i.quantity), BigInt(0));
  const per = items.map((i) => (sumNormal === BigInt(0) ? total / sessions : (BigInt(i.normalMinor) * total) / sumNormal));
  const used = per.reduce((s, p, idx) => s + p * BigInt(items[idx].quantity), BigInt(0));
  const rest = total - used;
  return per.map((p, idx) => ({
    allocatedMinor: Number(p),
    allocatedLastMinor: Number(idx === items.length - 1 ? p + rest : p),
  }));
}

export function toMinor(amount: Prisma.Decimal | number | string, currency: PurchaseCurrency): number {
  const d = new Prisma.Decimal(amount);
  return (currency === 'USD' ? d.mul(100) : d).toDecimalPlaces(0, Prisma.Decimal.ROUND_HALF_UP).toNumber();
}

export function fromMinor(minor: number, currency: PurchaseCurrency): Prisma.Decimal {
  return currency === 'USD' ? new Prisma.Decimal(minor).div(100) : new Prisma.Decimal(minor);
}

/**
 * Nilai sesi yang baru dicatat (spec 2026-12-18 §5.2). `liveAmounts` = nilai sesi item ini yang TIDAK
 * returned, sebelum sesi ini masuk. Sisa pembulatan (`allocatedLast`) hanya untuk sesi hidup ke-quantity
 * dari item terakhir, dan hanya kalau belum ada sesi hidup lain yang menanggungnya — misalnya ketika
 * sesi biasa dikembalikan sementara penanggung sisa masih terjadwal. Dengan begitu Σ sesi hidup satu
 * pembelian tidak pernah melebihi harga paket, dan sama persis dengannya saat kuota penuh.
 */
export function sessionAmount(
  item: { quantity: number; allocatedAmount: Prisma.Decimal; allocatedLast: Prisma.Decimal },
  isLastItem: boolean,
  liveAmounts: Prisma.Decimal[],
): Prisma.Decimal {
  if (!isLastItem || liveAmounts.length + 1 !== item.quantity) return item.allocatedAmount;
  if (item.allocatedLast.equals(item.allocatedAmount)) return item.allocatedAmount;
  return liveAmounts.some((a) => a.equals(item.allocatedLast)) ? item.allocatedAmount : item.allocatedLast;
}

export type PricingMapping = {
  id: bigint;
  serviceId: bigint;
  name: string;
  durationMinutes: number | null;
  charges: string | null;
  priceUsd: string | null;
};

export type PricingPackage = {
  price: number;
  priceUsd: Prisma.Decimal | null;
  items: { mappingId: bigint; quantity: number; sortOrder: number }[];
};

export type PurchaseItemSnapshot = {
  mappingId: bigint;
  serviceId: bigint;
  serviceName: string;
  durationMinutes: number;
  quantity: number;
  normalPrice: Prisma.Decimal;
  allocatedAmount: Prisma.Decimal;
  allocatedLast: Prisma.Decimal;
  sortOrder: number;
};

export type PurchasePricing = {
  currency: PurchaseCurrency;
  /** Rupiah yang ditagih (diturunkan dari dolar untuk pembelian USD). */
  price: number;
  priceUsd: Prisma.Decimal | null;
  items: PurchaseItemSnapshot[];
};

/**
 * Salinan harga untuk satu pembelian. Dolar hanya kalau paketnya berharga dolar DAN klinik
 * masih internasional berkurs; selain itu rupiah dari harga paket yang tersimpan.
 * `mappings` dikunci `mappingId.toString()` dan harus memuat setiap item.
 */
export function purchasePricing(
  pkg: PricingPackage,
  mappings: Map<string, PricingMapping>,
  settings: ClinicPaymentSettings,
): PurchasePricing {
  const usd = pkg.priceUsd !== null && settings.international && settings.rate !== null;
  const currency: PurchaseCurrency = usd ? 'USD' : 'IDR';
  const ordered = [...pkg.items].sort((a, b) => a.sortOrder - b.sortOrder);
  const rows = ordered.map((it) => {
    const m = mappings.get(it.mappingId.toString());
    if (!m) throw new Error(`purchasePricing: mapping ${it.mappingId} tidak ada`);
    return { it, m };
  });
  const normals = rows.map(({ m }) => {
    const idr = chargesToIdr(m.charges) ?? 0;
    if (!usd) return idr;
    if (m.priceUsd !== null) return toMinor(m.priceUsd, 'USD');
    return toMinor(new Prisma.Decimal(idr).div(settings.rate!), 'USD');
  });
  const totalMinor = usd ? toMinor(pkg.priceUsd!, 'USD') : pkg.price;
  const alloc = allocate(totalMinor, rows.map(({ it }, i) => ({ quantity: it.quantity, normalMinor: normals[i] })));
  return {
    currency,
    price: usd ? idrFromUsd(pkg.priceUsd!, settings.rate!) : pkg.price,
    priceUsd: usd ? pkg.priceUsd : null,
    items: rows.map(({ it, m }, i) => ({
      mappingId: it.mappingId,
      serviceId: m.serviceId,
      serviceName: m.name,
      durationMinutes: m.durationMinutes ?? DEFAULT_SESSION_MINUTES,
      quantity: it.quantity,
      normalPrice: fromMinor(normals[i], currency),
      allocatedAmount: fromMinor(alloc[i].allocatedMinor, currency),
      allocatedLast: fromMinor(alloc[i].allocatedLastMinor, currency),
      sortOrder: i,
    })),
  };
}
