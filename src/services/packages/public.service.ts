// src/services/packages/public.service.ts
/**
 * Paket di halaman booking publik (spec 2026-12-08 §3): yang aktif dan publik, dan hanya
 * kalau SEMUA layanannya masih bisa dipesan. Harga dan metode bayar dihitung seperti
 * layanan: dolar hanya untuk klinik internasional berkurs.
 */
import { Prisma } from '@prisma/client';
import { DEFAULT_TIMEZONE } from '@/lib/time';
import type { PaymentMethod } from '@/lib/wp-endpoint';
import { findPackageRow, listPackageRows } from '@/repositories/packages.repo';
import { PROFESSIONAL_STATUS, findDoctorById } from '@/repositories/wp/doctors.repo';
import { findMappingsByIds } from '@/repositories/wp/services.repo';
import { idrFromUsd } from '@/repositories/wp/usd-price-marker';
import { resolveClinicPaymentManyForDisplay } from '@/services/payments/clinic-payment.service';
import {
  XENDIT_ONLY,
  buildUsdQuote,
  notInternational,
  toUsdView,
  type ClinicPaymentSettings,
  type PublicUsdView,
} from '@/services/payments/intl-pricing';
import type { PublicDaySlots } from '@/services/public/public-catalog.service';
import { DEFAULT_SESSION_MINUTES } from './allocation';
import { lastSchedulableDate, validityLastDate } from './policy';
import { toViews, type PackageView } from './service';
import { packageSlotsForRange } from './slots';

export type PublicPackage = {
  id: string;
  clinicId: number;
  name: string;
  description: string | null;
  price: number;
  priceUsd: string | null;
  normalPrice: number;
  savings: number;
  validityDays: number | null;
  totalSessions: number;
  items: { id: string; serviceId: number; name: string; durationMinutes: number; quantity: number }[];
  paymentMethods: PaymentMethod[];
  usd: PublicUsdView | null;
};

/** Metode dan tampilan dolar satu baris order paket — persis yang nanti ditagih (tanpa pajak). */
export function packagePaymentDisplay(
  name: string,
  priceIdr: number,
  priceUsd: string | null,
  settings: ClinicPaymentSettings,
): { paymentMethods: PaymentMethod[]; usd: PublicUsdView | null } {
  if (!settings.methods.includes('paypal')) return { paymentMethods: [...XENDIT_ONLY], usd: null };
  const quote = buildUsdQuote([{ name, price: priceIdr, ...(priceUsd ? { priceUsd } : {}) }], [], settings);
  if (quote === null) return { paymentMethods: [...XENDIT_ONLY], usd: null };
  return { paymentMethods: [...settings.methods], usd: toUsdView(quote) };
}

function toPublic(v: PackageView, settings: ClinicPaymentSettings): PublicPackage {
  const price =
    v.priceUsd !== null && settings.rate !== null ? idrFromUsd(new Prisma.Decimal(v.priceUsd), settings.rate) : v.price;
  return {
    id: v.id,
    clinicId: v.clinicId,
    name: v.name,
    description: v.description,
    price,
    priceUsd: v.priceUsd,
    normalPrice: v.normalPrice,
    savings: v.savings,
    validityDays: v.validityDays,
    totalSessions: v.totalSessions,
    items: v.items.map((i) => ({
      id: i.id,
      serviceId: i.serviceId ?? 0,
      name: i.name,
      durationMinutes: i.durationMinutes ?? DEFAULT_SESSION_MINUTES,
      quantity: i.quantity,
    })),
    ...packagePaymentDisplay(v.name, price, v.priceUsd, settings),
  };
}

export async function listPublicPackages(professionalId: number, clinicId?: number): Promise<PublicPackage[] | null> {
  const doctor = await findDoctorById(BigInt(professionalId));
  if (!doctor || doctor.status !== PROFESSIONAL_STATUS.ACTIVE) return null;
  const rows = await listPackageRows({
    doctorId: BigInt(professionalId),
    clinicId: clinicId !== undefined ? BigInt(clinicId) : undefined,
    includeInactive: false,
  });
  const views = (await toViews(rows)).filter(
    (v) => v.isActive && v.isPublic && v.items.length > 0 && v.items.every((i) => i.available),
  );
  const settings = await resolveClinicPaymentManyForDisplay(views.map((v) => v.clinicId));
  return views.map((v) => toPublic(v, settings.get(v.clinicId) ?? notInternational(v.clinicId)));
}

export async function slotsForPackageItem(
  packageId: string,
  packageItemId: string,
  from: string,
  to: string,
  now: Date = new Date(),
): Promise<{ packageItemId: string; lastDate: string; days: PublicDaySlots[] } | null> {
  const row = await findPackageRow(packageId);
  if (!row || !row.isActive || !row.isPublic) return null;
  const item = row.items.find((i) => i.id === packageItemId);
  if (!item) return null;
  const m = (await findMappingsByIds([item.mappingId])).find((x) => x.id === item.mappingId);
  if (!m || !m.isActive || m.doctorId !== row.doctorId || m.clinicId !== row.clinicId || m.optionOf?.removed === true) {
    return null;
  }
  const doctor = await findDoctorById(row.doctorId);
  const tz = doctor?.timezone || DEFAULT_TIMEZONE;
  const lastDate = lastSchedulableDate(now, validityLastDate(now, row.validityDays, tz), tz);
  const days = await packageSlotsForRange(
    {
      doctorId: Number(row.doctorId),
      clinicId: Number(row.clinicId),
      serviceId: Number(m.serviceId),
      durationMinutes: m.durationMinutes ?? DEFAULT_SESSION_MINUTES,
    },
    { from, to, lastDate },
    now,
  );
  return { packageItemId, lastDate, days };
}
