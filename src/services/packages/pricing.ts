/**
 * Harga paket: harga normal isinya, hematnya, dan penulisan harga rupiah/dolar.
 *
 * Murni (tanpa I/O). Aturan dolar sama dengan `priceWrite` di service-catalog/service.ts:
 * dolar hanya untuk klinik internasional berkurs, dan rupiahnya diturunkan dari kurs.
 * Spec: docs/superpowers/specs/2026-12-08-paket-sesi-design.md §2
 */
import { Prisma } from '@prisma/client';
import { formatUsd, idrFromUsd, parseUsdInput } from '@/repositories/wp/usd-price-marker';
import type { ClinicPaymentSettings } from '@/services/payments/intl-pricing';
import type { PackageError } from './errors';

/**
 * `charges` mapping KiviCare adalah varchar bebas: "Rp 250.000" atau "-" ada di produksi.
 * Yang bukan angka bulat polos dibaca sebagai "tidak ada harga", bukan NaN.
 */
export function chargesToIdr(raw: string | null): number | null {
  if (raw === null) return null;
  const t = raw.trim();
  if (!/^\d+(\.\d+)?$/.test(t)) return null;
  return Math.round(Number(t));
}

export type PricedItem = { quantity: number; price: number | null; priceUsd: string | null };

export function normalPriceIdr(items: PricedItem[]): number {
  return items.reduce((sum, it) => sum + it.quantity * (it.price ?? 0), 0);
}

/** Null kalau ada item tanpa harga dolar: menjumlah sebagian akan menampilkan angka yang salah. */
export function normalPriceUsd(items: PricedItem[]): string | null {
  if (items.length === 0 || items.some((it) => it.priceUsd === null)) return null;
  const total = items.reduce(
    (sum, it) => sum.add(new Prisma.Decimal(it.priceUsd!).mul(it.quantity)),
    new Prisma.Decimal(0),
  );
  return formatUsd(total);
}

export function savingsIdr(packagePrice: number, normal: number): number {
  return Math.max(0, normal - packagePrice);
}

export function savingsUsd(packageUsd: string | null, normalUsd: string | null): string | null {
  if (packageUsd === null || normalUsd === null) return null;
  const diff = new Prisma.Decimal(normalUsd).sub(new Prisma.Decimal(packageUsd));
  return formatUsd(diff.isNegative() ? new Prisma.Decimal(0) : diff);
}

/**
 * Rupiah, atau dolar untuk klinik internasional berkurs. Selain itu ditolak: menyimpan
 * angka 90 sebagai Rp 90 adalah kesalahan yang baru ketahuan saat ada yang membayar.
 */
export function packagePriceWrite(
  input: { price?: number; priceUsd?: string },
  settings: ClinicPaymentSettings,
): { price: number; priceUsd: Prisma.Decimal | null } {
  if (input.priceUsd !== undefined) {
    if (!settings.international) {
      throw {
        _tag: 'unprocessable',
        code: 'usd_price_not_allowed',
        field: 'priceUsd',
        message: 'Klinik ini bukan klinik internasional, jadi harga paketnya dalam rupiah',
      } satisfies PackageError;
    }
    if (settings.rate === null) {
      throw {
        _tag: 'unprocessable',
        code: 'fx_rate_required',
        field: 'priceUsd',
        message: 'Klinik ini belum punya kurs yang bisa dipakai, jadi harga dolar belum bisa disimpan',
      } satisfies PackageError;
    }
    const usd = parseUsdInput(input.priceUsd)!;
    return { price: idrFromUsd(usd, settings.rate), priceUsd: usd };
  }
  return { price: input.price ?? 0, priceUsd: null };
}
