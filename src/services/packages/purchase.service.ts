// src/services/packages/purchase.service.ts
/**
 * Klien membeli paket (spec 2026-12-08 §3, POST /api/v1/public/package-purchases).
 *
 * Urutannya penting:
 *   1. semua penolakan lebih dulu (paket, isi, bentrok antarjadwal, setiap slot), sebelum
 *      apa pun ditulis;
 *   2. pasien (resolvePatient, sama dengan booking publik);
 *   3. pembelian pending_payment + salinan item + alokasi;
 *   4. janji PENDING satu per satu lewat plugin, masing-masing dicatat sebagai sesi checkout.
 *      Kalau satu gagal (termasuk recordSession yang melempar karena deadlock atau appointmentId
 *      ganda), semua yang sudah dibuat dibatalkan dan pembelian menjadi cancelled; rollback
 *      sendiri tidak pernah melempar, supaya galat asal tidak tertutup;
 *   5. job pelepasan tak-dibayar.
 */
import { DEFAULT_TIMEZONE } from '@/lib/time';
import { logging } from '@/lib/logging';
import { signAppointmentToken } from '@/lib/public/appointment-token';
import { signPackagePaymentToken } from '@/lib/public/package-token';
import { isWpSlotTaken, type PaymentMethod } from '@/lib/wp-endpoint';
import { findPackageRow, type PackageRow } from '@/repositories/packages.repo';
import {
  PURCHASE_STATUS,
  SESSION_QUOTA_STATUS,
  cancelPendingPurchase,
  findPurchase,
  insertPurchase,
  recordSession,
  resolveSession,
} from '@/repositories/package-purchases.repo';
import { createAppointment } from '@/repositories/wp/appointments.write';
import { PROFESSIONAL_STATUS, findDoctorById } from '@/repositories/wp/doctors.repo';
import { findMappingsByIds, type ClinicServiceRow } from '@/repositories/wp/services.repo';
import { formatUsd } from '@/repositories/wp/usd-price-marker';
import { resolveClinicPayment, resolveClinicPaymentForDisplay } from '@/services/payments/clinic-payment.service';
import type { PublicUsdView } from '@/services/payments/intl-pricing';
import { resolvePatient } from '@/services/public/public-booking.service';
import { DEFAULT_SESSION_MINUTES, purchasePricing } from './allocation';
import { cancelPackageAppointment } from './appointments';
import type { PackageError } from './errors';
import { lastSchedulableDate, validityLastDate } from './policy';
import { packagePaymentDisplay } from './public.service';
import type { CreatePurchaseInput } from './public-validation';
import { checkPackageSlot, hhmmss, plusMinutes, slotProblem } from './slots';
import { schedulePackageUnpaidCancel } from './unpaid';
import { purchaseView, type PurchaseSessionView, type PurchaseView } from './view';

/**
 * Sesi di respons checkout. Hanya sesi awal (origin 'checkout') yang membawa token janji temu untuk nomor
 * register FE (spec 2026-12-18 §5b).
 */
export type CreatedSessionView = PurchaseSessionView & { appointmentToken?: string };

export type PurchaseCreated = Omit<PurchaseView, 'sessions'> & {
  sessions: CreatedSessionView[];
  paymentToken: string;
  paymentMethods: PaymentMethod[];
  usd: PublicUsdView | null;
};

const NOT_FOUND: PackageError = {
  _tag: 'not_found',
  code: 'package_not_found',
  message: 'Paket tidak ditemukan atau tidak lagi ditawarkan',
};

type Planned = {
  index: number;
  packageItemId: string;
  mappingId: bigint;
  mapping: ClinicServiceRow;
  date: string;
  start: string;
  end: string;
};

function usable(m: ClinicServiceRow | undefined, pkg: { doctorId: bigint; clinicId: bigint }): m is ClinicServiceRow {
  return !!m && m.isActive && m.doctorId === pkg.doctorId && m.clinicId === pkg.clinicId && m.optionOf?.removed !== true;
}

function planSessions(input: CreatePurchaseInput, pkg: PackageRow, mappings: Map<string, ClinicServiceRow>): Planned[] {
  const items = new Map(pkg.items.map((i) => [i.id, i]));
  const counts = new Map<string, number>();
  const errors: Record<string, string[]> = {};
  const planned: Planned[] = [];

  input.sessions.forEach((s, index) => {
    const item = items.get(s.packageItemId);
    if (!item) {
      errors[`sessions.${index}.packageItemId`] = ['Layanan ini bukan bagian dari paket'];
      return;
    }
    const m = mappings.get(item.mappingId.toString())!;
    const n = (counts.get(item.id) ?? 0) + 1;
    counts.set(item.id, n);
    if (n > item.quantity) {
      errors[`sessions.${index}.packageItemId`] = [`Paket ini hanya berisi ${item.quantity} sesi ${m.name}`];
      return;
    }
    const start = hhmmss(s.startTime);
    planned.push({
      index,
      packageItemId: item.id,
      mappingId: item.mappingId,
      mapping: m,
      date: s.date,
      start,
      end: plusMinutes(start, m.durationMinutes ?? DEFAULT_SESSION_MINUTES),
    });
  });

  for (let i = 0; i < planned.length; i++) {
    for (let j = i + 1; j < planned.length; j++) {
      const a = planned[i];
      const b = planned[j];
      if (a.date === b.date && a.start < b.end && b.start < a.end) {
        errors[`sessions.${b.index}.startTime`] = ['Jadwal ini bertabrakan dengan sesi lain di paket ini'];
      }
    }
  }
  if (Object.keys(errors).length > 0) throw { _tag: 'validation', errors } satisfies PackageError;
  return planned;
}

async function rollback(
  purchaseId: string,
  written: Array<{ appointmentId: number; sessionId: string | null }>,
  now: Date,
): Promise<void> {
  for (const w of written) {
    try {
      await cancelPackageAppointment(w.appointmentId, null, now);
    } catch (err) {
      await logging.error('package: janji checkout gagal dibatalkan saat rollback', err, {
        resource: 'session',
        resourceId: String(w.appointmentId),
      });
    }
    if (w.sessionId) {
      try {
        await resolveSession(w.sessionId, SESSION_QUOTA_STATUS.RETURNED, now);
      } catch (err) {
        await logging.error('package: sesi checkout gagal dikembalikan saat rollback', err, {
          resource: 'session',
          resourceId: w.sessionId,
        });
      }
    }
  }
  try {
    await cancelPendingPurchase(purchaseId, 'checkout_failed', now);
  } catch (err) {
    // Jangan menutupi galat asal checkout; rekonsiliasi per jam membatalkan pembelian pending yang lewat TTL.
    await logging.error('package: pembelian gagal dibatalkan saat rollback', err, {
      resource: 'package_purchase',
      resourceId: purchaseId,
    });
  }
}

export async function purchaseCreatedView(purchaseId: string, now: Date = new Date()): Promise<PurchaseCreated | null> {
  const purchase = await findPurchase(purchaseId);
  if (!purchase) return null;
  const view = await purchaseView(purchase, now);
  const priceUsd = purchase.currency === 'USD' && purchase.priceUsd !== null ? formatUsd(purchase.priceUsd) : null;
  const display = packagePaymentDisplay(
    purchase.packageName,
    purchase.price,
    priceUsd,
    await resolveClinicPaymentForDisplay(Number(purchase.clinicId)),
  );
  // Replay Idempotency-Key bisa datang lama setelah sesi lain dijadwalkan lewat tautan atau staf.
  const fromCheckout = new Set(
    purchase.items.flatMap((i) => i.sessions).filter((s) => s.origin === 'checkout').map((s) => Number(s.appointmentId)),
  );
  return {
    ...view,
    // Token deterministik (signAppointmentToken), jadi replay Idempotency-Key memberi token yang sama.
    sessions: view.sessions.map((s) =>
      fromCheckout.has(s.appointmentId) ? { ...s, appointmentToken: signAppointmentToken(s.appointmentId) } : s,
    ),
    paymentToken: signPackagePaymentToken(purchase.id),
    ...display,
  };
}

/**
 * Menulis pembelian + janji PENDING-nya dan mengembalikan id pembelian. Sesudah ini kembali,
 * pembelian SUDAH tersimpan: pemanggil harus mencatat idnya (kunci idempotensi) sebelum
 * membangun respons lewat purchaseCreatedView, supaya kegagalan membangun respons tidak
 * membuat kiriman ulang menggandakan pembelian.
 */
export async function createPackagePurchase(input: CreatePurchaseInput, now: Date = new Date()): Promise<{ purchaseId: string }> {
  const pkg = await findPackageRow(input.packageId);
  if (!pkg || !pkg.isActive || !pkg.isPublic || Number(pkg.clinicId) !== input.clinicId) throw NOT_FOUND;
  const doctor = await findDoctorById(pkg.doctorId);
  if (!doctor || doctor.status !== PROFESSIONAL_STATUS.ACTIVE) throw NOT_FOUND;
  const mappings = new Map(
    (await findMappingsByIds(pkg.items.map((i) => i.mappingId))).map((m) => [m.id.toString(), m]),
  );
  if (pkg.items.length === 0 || pkg.items.some((i) => !usable(mappings.get(i.mappingId.toString()), pkg))) throw NOT_FOUND;

  const planned = planSessions(input, pkg, mappings);
  const tz = doctor.timezone || DEFAULT_TIMEZONE;
  const lastDate = lastSchedulableDate(now, validityLastDate(now, pkg.validityDays, tz), tz);
  for (const p of planned) {
    const verdict = await checkPackageSlot(
      {
        doctorId: Number(pkg.doctorId),
        clinicId: input.clinicId,
        serviceId: Number(p.mapping.serviceId),
        durationMinutes: p.mapping.durationMinutes ?? DEFAULT_SESSION_MINUTES,
      },
      { date: p.date, startTime: p.start, lastDate, timeZone: tz },
      now,
    );
    if (verdict !== 'ok') {
      throw slotProblem(verdict, { packageItemId: p.packageItemId, date: p.date, startTime: p.start.slice(0, 5) });
    }
  }

  const patientId = await resolvePatient(
    { clientName: input.clientName, clientEmail: input.clientEmail, clientMobile: input.clientMobile, locale: input.locale },
    input.clinicId,
  );
  const pricing = purchasePricing(pkg, mappings, await resolveClinicPayment(input.clinicId));
  const purchase = await insertPurchase(
    {
      packageId: pkg.id,
      patientId: BigInt(patientId),
      doctorId: pkg.doctorId,
      clinicId: pkg.clinicId,
      packageName: pkg.name,
      price: pricing.price,
      priceUsd: pricing.priceUsd,
      currency: pricing.currency,
      validityDays: pkg.validityDays,
    },
    pricing.items,
  );

  const written: Array<{ appointmentId: number; sessionId: string | null }> = [];
  let current: Planned | null = null;
  try {
    for (const p of planned) {
      current = p;
      const item = purchase.items.find((i) => i.mappingId === p.mappingId)!;
      // PENDING: KiviCare menahan email "booked" sampai lunas, sama seperti booking publik.
      const created = await createAppointment({
        clinicId: input.clinicId,
        doctorId: Number(pkg.doctorId),
        patientId,
        startDate: p.date,
        startTime: p.start,
        endDate: p.date,
        endTime: p.end,
        description: input.notes,
        serviceIds: [Number(p.mapping.serviceId)],
      });
      written.push({ appointmentId: created.id, sessionId: null });
      const rec = await recordSession({
        purchaseItemId: item.id,
        appointmentId: created.id,
        origin: 'checkout',
        openStatuses: [PURCHASE_STATUS.PENDING_PAYMENT],
      });
      if (!rec.ok) {
        throw { _tag: 'conflict', code: 'quota_exhausted', message: 'Kuota sesi untuk layanan ini sudah habis.' } satisfies PackageError;
      }
      written[written.length - 1].sessionId = rec.session.id;
    }
  } catch (err) {
    await rollback(purchase.id, written, now);
    if (isWpSlotTaken(err) && current) {
      throw slotProblem('taken', { packageItemId: current.packageItemId, date: current.date, startTime: current.start.slice(0, 5) });
    }
    throw err;
  }

  await schedulePackageUnpaidCancel(purchase.id, now);
  // Pembelian sudah tersimpan; audit hanya catatan, tidak boleh membuatnya tampak gagal.
  try {
    await logging.audit('package_purchase.created', {
      userId: null,
      resource: 'package_purchase',
      resourceId: purchase.id,
      action: 'package_purchase.created',
      metadata: { packageId: pkg.id, patientId, scheduled: planned.length, currency: pricing.currency },
    });
  } catch (err) {
    await logging.error('package: audit pembelian gagal dicatat (pembelian sudah tersimpan)', err, {
      resource: 'package_purchase',
      resourceId: purchase.id,
    });
  }
  return { purchaseId: purchase.id };
}
