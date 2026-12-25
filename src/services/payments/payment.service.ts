import { calculateTax } from '@/services/billing/bill.service';
import type { BillDetail, BillScope } from '@/services/billing/bill.service';
import { toNum } from '@/lib/kc-num';
import { Prisma } from '@prisma/client';
import { idrFromUsd } from '@/repositories/wp/usd-price-marker';
import { createHmac, timingSafeEqual } from 'node:crypto';

export interface PaymentLineItem {
  name: string;
  price: number;
  /**
   * Harga dolar baris ini, kalau layanannya ber-harga-dolar (spec 2026-11-18 §2).
   *
   * Hadir pada SETIAP baris berarti order ini ditagih persis sejumlah itu: tanpa markup,
   * tanpa biaya tetap, tanpa baris pajak. `price` di sebelahnya lalu hanya cermin yang
   * boleh saja basi, jadi jangan dipakai memutuskan apa pun untuk order semacam itu.
   */
  priceUsd?: string | null;
}

export interface PaymentTaxLine {
  name: string;
  amount: number;
}

export interface ComputedAmount {
  expectedAmount: number;
  items: PaymentLineItem[];
  taxes: PaymentTaxLine[];
}

/** Round to a whole rupiah — IDR has no fractional subunit in practice. */
function toRupiah(n: number): number {
  return Math.round(n);
}

/**
 * Public/guest booking amount.
 *
 * Clinic- and doctor-scoped taxes now apply. They could not before: the booking lived
 * in the `appointments` shadow table under a Clinic cuid, and `wp_kc_tax` rows are
 * keyed on the numeric KiviCare clinic id, so every guest booking was charged global
 * taxes only. With one id space the scope ids pass straight through. Callers that
 * genuinely have no clinic still get the global set.
 */
/**
 * Rupiah yang berlaku untuk satu baris layanan.
 *
 * Untuk layanan ber-harga-dolar ia DITURUNKAN ULANG dari dolarnya pada kurs saat ini,
 * bukan dibaca dari `charges`: cermin rupiah itu baru ditulis ulang saat setelan klinik
 * disimpan, jadi di antara perubahan kurs dan penulisan itu ia bisa tertinggal.
 */
export function rupiahFor(
  charges: string | null,
  priceUsd: string | null,
  settings: { rate: Prisma.Decimal | null } | null,
): number {
  if (priceUsd !== null && settings?.rate != null) {
    return idrFromUsd(new Prisma.Decimal(priceUsd), settings.rate);
  }
  return toNum(charges ?? 0);
}

export async function computePublicAmount(service: {
  name: string;
  price: number | string;
  /** Harga dolar layanan ini, diteruskan apa adanya ke baris itemnya. */
  priceUsd?: string | null;
  /** `wp_kc_services.id` — lets a service-scoped tax match. */
  serviceId?: number;
  clinicId?: number;
  doctorId?: number;
}): Promise<ComputedAmount> {
  const price = toNum(service.price);
  const { total_tax, calculated_taxes } = await calculateTax({
    clinic_id: service.clinicId,
    doctor_id: service.doctorId,
    serviceItems: [
      { serviceId: service.serviceId ?? 0, service_name: service.name, price, quantity: 1 },
    ],
  });
  const taxes: PaymentTaxLine[] = calculated_taxes.map((t) => ({ name: t.tax_name, amount: toRupiah(t.tax_amount) }));
  return {
    expectedAmount: toRupiah(price + total_tax),
    // Kuncinya hanya muncul kalau layanannya memang ber-harga-dolar: baris layanan rupiah
    // tetap berbentuk persis seperti sebelumnya, di dalam kode maupun di kawat.
    items: [
      {
        name: service.name,
        price: toRupiah(price),
        ...(service.priceUsd ? { priceUsd: service.priceUsd } : {}),
      },
    ],
    taxes,
  };
}

/** Staff/session amount — the bill's own totals (already tax-inclusive) drive the WC order. */
export function computeSessionAmountFromBill(bill: BillDetail): ComputedAmount {
  const items: PaymentLineItem[] = bill.serviceItems.map((i) => ({
    name: i.service_name || 'Service',
    price: toRupiah(i.price * i.quantity),
  }));
  const taxes: PaymentTaxLine[] = bill.taxItems.map((t) => ({ name: t.tax_name, amount: toRupiah(t.tax_amount) }));
  return { expectedAmount: toRupiah(bill.total_amount), items, taxes };
}

/**
 * Constant-time HMAC-SHA256 verification for `sessions/payment-webhook`.
 * Deliberately a SEPARATE secret from WORDPRESS_WEBHOOK_SECRET/AUTH_SECRET —
 * see Global Constraints in the implementation plan.
 */
export function verifyPaymentWebhookSignature(rawBody: string, signature: string | null): boolean {
  const secret = process.env.PAYMENT_WEBHOOK_SECRET ?? '';
  if (!secret) {
    if (process.env.NODE_ENV === 'production') return false;
    return true; // dev-only fallback, mirrors src/lib/jobs/webhook-handler.ts
  }
  if (!signature) return false;

  const expected = createHmac('sha256', secret).update(rawBody).digest('hex');
  const a = Buffer.from(signature);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  try {
    return timingSafeEqual(a, b);
  } catch {
    return false;
  }
}

import { prisma } from '@/lib/db';
import type { PaymentOrder } from '@prisma/client';

export type PaymentSource = 'public' | 'session' | 'package';
export type PaymentStatus = 'pending' | 'paid' | 'failed' | 'expired' | 'cancelled';

export class AmountMismatchError extends Error {}
export class UnknownOrderError extends Error {}

export interface CreatePaymentOrderInput {
  source: PaymentSource;
  appointmentId?: string | null;
  billId?: string | null;
  encounterId?: string | null;
  packagePurchaseId?: string | null;
  wcOrderId: number;
  expectedAmount: number;
  gateway?: PaymentMethod;
  chargedAmount?: number | null;
  chargedCurrency?: string;
  fxRate?: number | null;
}

export async function createPaymentOrder(input: CreatePaymentOrderInput): Promise<PaymentOrder> {
  return prisma.paymentOrder.create({
    data: {
      source: input.source,
      appointmentId: input.appointmentId ?? null,
      billId: input.billId ?? null,
      encounterId: input.encounterId ?? null,
      // Hanya ditulis untuk order paket: bentuk baris booking/tagihan tetap persis seperti dulu.
      ...(input.packagePurchaseId ? { packagePurchaseId: input.packagePurchaseId } : {}),
      wcOrderId: input.wcOrderId,
      expectedAmount: input.expectedAmount,
      status: 'pending',
      gateway: input.gateway ?? 'xendit',
      chargedAmount: input.chargedAmount ?? input.expectedAmount, // null/undefined -> the rupiah figure
      chargedCurrency: input.chargedCurrency ?? 'IDR',
      fxRate: input.fxRate ?? null,
    },
  });
}

export async function getPaymentOrderByAppointment(appointmentId: string): Promise<PaymentOrder | null> {
  return prisma.paymentOrder.findFirst({ where: { appointmentId }, orderBy: { createdAt: 'desc' } });
}

export async function getPaymentOrderByBill(billId: string): Promise<PaymentOrder | null> {
  return prisma.paymentOrder.findFirst({ where: { billId }, orderBy: { createdAt: 'desc' } });
}

export async function getPaymentOrderByWcOrderId(wcOrderId: number): Promise<PaymentOrder | null> {
  return prisma.paymentOrder.findUnique({ where: { wcOrderId } });
}

export interface MarkPaidInput {
  wcOrderId: number;
  amountPaid: number;
  /** ISO 4217 code from the webhook. Omitted means IDR (pre-1.5.0 plugin). */
  currency?: string;
  transactionId: string;
  webhookPayload: unknown;
}

/** Guarded one-way transition pending -> paid. Returns null if already resolved (idempotent replay). */
/**
 * The statuses a payment can still turn into 'paid'. Not only 'pending': WooCommerce
 * completes payment even on an order we already closed (expired, cancelled, failed), and
 * the plugin reports it as payment.completed like any other. The money is in, so the
 * order must say so; what it means for the booking is the side effects' call.
 */
const CLAIMABLE_FOR_PAYMENT = ['pending', 'expired', 'cancelled', 'failed'] as const;

export async function markPaid(input: MarkPaidInput): Promise<PaymentOrder | null> {
  const order = await prisma.paymentOrder.findUnique({ where: { wcOrderId: input.wcOrderId } });
  if (!order) throw new UnknownOrderError(`No payment order for wcOrderId ${input.wcOrderId}`);
  if ((CLAIMABLE_FOR_PAYMENT as readonly string[]).includes(order.status)) {
    // A PayPal order is charged in USD, so comparing against the rupiah
    // expectedAmount would read 11.12 vs 200000 as a catastrophic mismatch and
    // leave a genuinely-paid appointment stuck in PENDING.
    const { chargedAmount, chargedCurrency } = chargedView(order);
    // The currency used for the comparison MUST agree with the comparand it's
    // compared against. `chargedView` falls back to `order.expectedAmount` —
    // a rupiah figure — whenever the row has no `chargedAmount` of its own.
    // If we let a webhook-reported non-IDR `input.currency` win in that case,
    // we'd compare a rupiah number against a dollar-scale amountPaid under a
    // ±0.01 tolerance, which always fails and wrongly leaves a paid order
    // PENDING. So only let `input.currency` override the stored currency when
    // the row actually recorded its own charge. Do NOT simplify this back to
    // `input.currency ?? chargedCurrency`.
    const hasOwnCharge = order.chargedAmount !== null;
    if (!hasOwnCharge && input.currency && input.currency !== chargedCurrency) {
      await logging.warn(
        'Payment webhook reported a currency for an order with no recorded charge — comparing under the stored currency',
        {
          metadata: {
            wcOrderId: input.wcOrderId,
            reportedCurrency: input.currency,
            storedCurrency: chargedCurrency,
          },
        },
      );
    }
    const currency = hasOwnCharge ? (input.currency ?? chargedCurrency) : chargedCurrency;
    const tolerance = currency === 'IDR' ? AMOUNT_TOLERANCE_RUPIAH : AMOUNT_TOLERANCE_MINOR_UNIT;
    const expected = currency === 'IDR' ? order.expectedAmount : chargedAmount;
    if (Math.abs(expected - input.amountPaid) > tolerance) {
      throw new AmountMismatchError(
        `Expected ${expected} ${currency} (±${tolerance}), got ${input.amountPaid}`,
      );
    }
  }

  const result = await prisma.paymentOrder.updateMany({
    where: { wcOrderId: input.wcOrderId, status: { in: [...CLAIMABLE_FOR_PAYMENT] } },
    data: {
      status: 'paid',
      transactionId: input.transactionId,
      paidAt: new Date(),
      webhookPayload: input.webhookPayload as any,
    },
  });
  if (result.count === 0) return null;
  return prisma.paymentOrder.findUnique({ where: { wcOrderId: input.wcOrderId } });
}

export async function markFailed(wcOrderId: number, webhookPayload: unknown): Promise<PaymentOrder | null> {
  const result = await prisma.paymentOrder.updateMany({
    where: { wcOrderId, status: 'pending' },
    data: { status: 'failed', webhookPayload: webhookPayload as any },
  });
  if (result.count === 0) return null;
  return prisma.paymentOrder.findUnique({ where: { wcOrderId } });
}

export async function markExpired(wcOrderId: number): Promise<PaymentOrder | null> {
  const result = await prisma.paymentOrder.updateMany({
    where: { wcOrderId, status: 'pending' },
    data: { status: 'expired' },
  });
  if (result.count === 0) return null;
  return prisma.paymentOrder.findUnique({ where: { wcOrderId } });
}

// Note: the `status` column also allows 'cancelled' (see Task 1's data model),
// reserved for a future out-of-band cancellation path (e.g. a guest cancelling
// their own PENDING appointment before paying). No route in this plan drives
// that transition yet, so no markCancelled() is defined until one does —
// avoids dead exported code (YAGNI).

import { signAppointmentToken } from '@/lib/public/appointment-token';
import {
  createWcOrder,
  getWcOrderStatus,
  type CreateWcOrderResult,
  type PaymentMethod,
  type WcCharge,
} from '@/lib/wp-endpoint';
import { jobs } from '@/lib/jobs/client';
import { getBill } from '@/services/billing/bill.service';
import { logging } from '@/lib/logging';
import { APPOINTMENT_STATUS } from '@/repositories/wp/appointments.repo';
import { cancelAppointment, setAppointmentStatus } from '@/repositories/wp/appointments.write';
import { listServicesForDoctor } from '@/repositories/wp/services.repo';
import { SESSION_STATUS, findSessionById } from '@/repositories/wp/sessions.repo';
import { getPublicAppUrl } from '@/lib/public-url';
import { syncSessionReminders } from '@/services/session/reminder-schedule';
import { APPROVAL_STATE, findApproval, findWpUserContact } from '@/services/approval/store';
import {
  completeApproval,
  holdForApproval,
  publicApprovalFor,
  shouldHoldForApproval,
  type PublicApprovalView,
} from '@/services/approval/service';
import { resolveClinicPayment } from '@/services/payments/clinic-payment.service';
import { recordPaidAfterCancel } from '@/services/payments/paid-after-cancel';
import { pushBillPaid, pushPaidBooking } from '@/services/push/events';
import { scheduleTokenFor, signPackagePaymentToken } from '@/lib/public/package-token';
import { claimPackagePayment, findPaidOrderForPurchase, findPurchase, releasePackagePaymentClaim } from '@/repositories/package-purchases.repo';
import { formatUsd } from '@/repositories/wp/usd-price-marker';
import { applyPaidSideEffectsPackage } from '@/services/packages/paid.service';
import { cancelPurchaseIfUnpaid } from '@/services/packages/unpaid';
import { isPackageAppointment } from '@/repositories/package-purchases.repo';
import {
  amountToCents,
  gateUsdPayment,
  notInternational,
  toCharge,
  type ClinicPaymentSettings,
  type UsdQuote,
} from '@/services/payments/intl-pricing';
import {
  ChargeMismatchError,
  DiscountNotSupportedError,
  PaidByPackageError,
  PaymentMethodNotAllowedError,
  PaypalRateMissingError,
  ServiceNotOfferedError,
} from '@/services/payments/payment-errors';

export class AppointmentNotFoundError extends Error {}
export class AppointmentNotPendingError extends Error {}
export class PaymentAlreadyInitiatedError extends Error {}

const AUTO_CANCEL_MS = 60 * 60 * 1000; // 1 hour — see Global Constraints
const VERIFY_FALLBACK_MS = 2 * 60 * 1000; // 2 minutes — see Global Constraints

/** Multi-item/multi-tax bills can differ by a rupiah or two between
 *  Σround(line) and round(Σline) — tolerate a small drift rather than
 *  rejecting a genuinely-correct payment. */
const AMOUNT_TOLERANCE_RUPIAH = 2;

/** One cent. USD is charged to 2 decimals, so anything beyond this is a real mismatch. */
const AMOUNT_TOLERANCE_MINOR_UNIT = 0.01;

export interface PaymentStatusView {
  status: PaymentStatus;
  /** Always integer rupiah — the app's own source of truth. */
  expectedAmount: number;
  /** What the payer was billed, in `chargedCurrency`. */
  chargedAmount: number;
  chargedCurrency: string;
  /**
   * Public bookings only: the psychologist-approval state when the booking waits for (or
   * was decided by) its psychologist. Null otherwise; absent on staff bill payments.
   */
  approval?: PublicApprovalView | null;
}

/**
 * What the payer was actually billed, for display.
 *
 * `chargedAmount` is NULL on rows written before the column existed. Those are
 * all Xendit orders in rupiah, where `expectedAmount` already is the charge, so
 * that is the fallback. Prisma hands back a `Decimal` object rather than a
 * number, which is why this goes through `toNum` instead of a cast.
 */
export function chargedView(order: PaymentOrder): { chargedAmount: number; chargedCurrency: string } {
  return {
    chargedAmount: order.chargedAmount === null ? order.expectedAmount : toNum(order.chargedAmount),
    chargedCurrency: order.chargedCurrency || 'IDR',
  };
}

/** A USD order's quote and the `charge` built from it. */
interface UsdCharge {
  quote: UsdQuote;
  charge: WcCharge;
}

/**
 * The payment gate for paypal/card (spec §2), run before any WooCommerce order exists.
 * The settings read itself may throw PaymentSettingsUnavailableError (503, retryable).
 */
function gateUsdCharge(items: PaymentLineItem[], taxes: PaymentTaxLine[], settings: ClinicPaymentSettings): UsdCharge {
  const gate = gateUsdPayment(items, taxes, settings);
  if (gate.ok === false) {
    if (gate.reason === 'rate_missing') {
      throw new PaypalRateMissingError(`Clinic ${settings.clinicId} is international but has no usable FX rate`);
    }
    throw new PaymentMethodNotAllowedError(`Clinic ${settings.clinicId} does not take USD payment for this order`);
  }
  return { quote: gate.quote, charge: toCharge(gate.quote) };
}

/**
 * Backstop for version skew: an older plugin ignores `charge` and converts on its own.
 * If what WooCommerce will charge differs from the quote, cancel that order now (the
 * existing auto-cancel job — there is no direct cancel route) and write NO
 * payment_orders row: a row would let the resulting payment.expired cancel the
 * appointment, and a retry would then hit payment_already_initiated.
 */
async function assertChargedAsQuoted(wcOrder: CreateWcOrderResult, quote: UsdQuote): Promise<void> {
  // The currency counts too: a charge of the right number in another currency (an
  // older plugin falling back to rupiah) is not the quote.
  const chargedAsQuoted =
    wcOrder.chargedCurrency === 'USD' && amountToCents(wcOrder.chargedAmount ?? -1) === quote.totalCents;
  if (chargedAsQuoted) return;
  // The cancel is scheduled FIRST and the log line comes second, so a failing log
  // write can never stand between a mis-priced order and its cancellation.
  // Defensive only: jobs.enqueue (src/lib/jobs/client.ts) swallows its own failures
  // today, so this catch is not expected to run. It stays so a future client that does
  // reject still ends in ChargeMismatchError rather than a bare 500.
  try {
    await jobs.enqueue({
      hook: 'praktiqu_payment_auto_cancel',
      runAt: new Date(),
      args: { wcOrderId: wcOrder.orderId },
    });
  } catch (err) {
    await logging.error('Could not enqueue the cancel for a mis-charged WooCommerce order', err, {
      metadata: { wcOrderId: wcOrder.orderId },
    });
  }
  // A mis-priced order is being thrown away and nobody would otherwise know it happened
  // (the route maps the error to a plain 502).
  await logging.error('Charged amount differs from the USD quote — WooCommerce order cancel scheduled', undefined, {
    metadata: {
      wcOrderId: wcOrder.orderId,
      chargedAmount: wcOrder.chargedAmount,
      chargedCurrency: wcOrder.chargedCurrency,
      quotedTotalUsd: quote.totalUsd,
    },
  });
  throw new ChargeMismatchError(
    `WooCommerce order ${wcOrder.orderId} charges ${wcOrder.chargedAmount} ${wcOrder.chargedCurrency}, quoted ${quote.totalUsd} USD`,
  );
}

/**
 * The staff-bill gate. Discounts are not supported in USD: the WooCommerce lines are the
 * bill's gross service and tax lines while expectedAmount is the net total, so a USD
 * quote of a discounted bill would overcharge without any error. A clinic id of 0 or
 * null is not international.
 */
/**
 * Pasangkan harga dolar layanan ke baris-baris tagihan.
 *
 * Sisi rupiah tagihan sudah terbit dan tidak disentuh: yang dicari di sini hanya apakah
 * tiap baris menunjuk layanan yang harganya ditetapkan dalam dolar. Harga satu baris
 * adalah harga dolar layanan dikali kuantitasnya — tagihan staf boleh berisi 2 sesi.
 *
 * Satu baris saja yang layanannya tidak ber-harga-dolar membuat SELURUH tagihan kembali
 * ke jalur konversi (`isUsdDirect`), jadi tidak ada tagihan yang setengah dikonversi.
 */
async function withBillUsdPrices(bill: BillDetail, items: PaymentLineItem[]): Promise<PaymentLineItem[]> {
  const doctorId = bill.doctor?.id;
  const clinicId = bill.clinic?.id;
  if (!doctorId || !clinicId) return items;

  const offered = await listServicesForDoctor({ doctorId: BigInt(doctorId), clinicId: BigInt(clinicId) });
  const usdByService = new Map<number, string>();
  for (const s of offered) {
    if (s.priceUsd != null) usdByService.set(Number(s.serviceId), s.priceUsd);
  }
  if (usdByService.size === 0) return items;

  // `items` dibangun dari `bill.serviceItems` dengan urutan yang sama, satu lawan satu.
  return items.map((item, i) => {
    const raw = bill.serviceItems[i];
    const unit = usdByService.get(Number(raw?.serviceId ?? 0));
    if (unit === undefined) return item;
    const qty = Number(raw?.quantity ?? 1) || 1;
    return { ...item, priceUsd: new Prisma.Decimal(unit).mul(qty).toFixed(2) };
  });
}

async function gateSessionUsdCharge(bill: BillDetail, items: PaymentLineItem[], taxes: PaymentTaxLine[]): Promise<UsdCharge> {
  if (bill.discount > 0) throw new DiscountNotSupportedError(`Bill ${bill.id} has a discount; pay it with Xendit`);
  const settings = bill.clinic?.id ? await resolveClinicPayment(bill.clinic.id) : notInternational(0);
  return gateUsdCharge(await withBillUsdPrices(bill, items), taxes, settings);
}

export async function initiatePublicPayment(
  appointmentId: number,
  method: PaymentMethod = 'xendit',
): Promise<{ checkoutUrl: string; chargedAmount: number; chargedCurrency: string }> {
  const appt = await findSessionById(appointmentId);
  if (!appt) throw new AppointmentNotFoundError();
  if (appt.status !== SESSION_STATUS.PENDING) throw new AppointmentNotPendingError();
  // Paket sesi: token janji ini juga beredar untuk sesi paket. Galat pencarian sengaja merambat
  // (seperti di ensureSessionPayment), jangan gagal-terbuka ke tagihan terpisah.
  if (await isPackageAppointment(appointmentId)) {
    throw new PaidByPackageError(`Appointment ${appointmentId} belongs to a session package`);
  }

  const orderKey = String(appointmentId);
  const existing = await getPaymentOrderByAppointment(orderKey);
  if (existing && existing.status === 'pending') throw new PaymentAlreadyInitiatedError();

  // The charge is the doctor's own price for the service, from the mapping — the same
  // number the booking page quoted. KiviCare keeps the service ids in `visit_type`; a
  // public booking carries exactly one.
  const serviceId = appt.serviceIds[0];
  const offered = serviceId
    ? await listServicesForDoctor({
        doctorId: BigInt(appt.professionalId),
        clinicId: BigInt(appt.clinicId),
      })
    : [];
  const mapping = offered.find((s) => Number(s.serviceId) === serviceId);

  // No mapping means no price, and that is a refusal, not Rp 0. The booking holds only
  // the catalogue id, so it loses its mapping when the service is renamed or
  // recategorised after booking (updateService repoints the mapping at another catalogue
  // row) or deactivated. This used to charge 0 for a line called "Service".
  if (!mapping) {
    await logging.warn('Public payment refused: the booked service has no active mapping', {
      resource: 'appointment',
      resourceId: String(appointmentId),
      metadata: { serviceId: serviceId ?? null, doctorId: appt.professionalId, clinicId: appt.clinicId },
    });
    throw new ServiceNotOfferedError(
      `Appointment ${appointmentId}: service ${serviceId ?? 'none'} has no active mapping ` +
        `for professional ${appt.professionalId} at clinic ${appt.clinicId}`,
    );
  }

  // Layanan ber-harga-dolar butuh setelan kliniknya APA PUN metodenya: rupiahnya
  // diturunkan dari kurs, jadi klien Xendit pun tidak bisa dihargai tanpa membacanya.
  // Layanan rupiah pada pembayaran Xendit tetap tidak membacanya sama sekali — satu
  // galat basis data di sana tidak boleh menggagalkan pembayaran yang tidak memerlukannya.
  const priceUsd = mapping.priceUsd ?? null;
  const settings = method !== 'xendit' || priceUsd !== null ? await resolveClinicPayment(appt.clinicId) : null;

  const { expectedAmount, items, taxes } = await computePublicAmount({
    name: mapping.name,
    price: rupiahFor(mapping.charges, priceUsd, settings),
    priceUsd,
    serviceId,
    clinicId: appt.clinicId,
    doctorId: appt.professionalId,
  });

  const usd: UsdCharge | null = method === 'xendit' || settings === null ? null : gateUsdCharge(items, taxes, settings);

  const token = signAppointmentToken(appointmentId);
  const wcOrder = await createWcOrder({
    source: 'public',
    appointmentId: orderKey,
    customerName: appt.clientName || 'Guest',
    customerEmail: appt.clientEmail,
    items,
    taxes,
    returnUrl: `${getPublicAppUrl()}/book/payment/success?appt=${token}`,
    cancelUrl: `${getPublicAppUrl()}/book/payment/cancel?appt=${token}`,
    method,
    ...(usd ? { charge: usd.charge } : {}),
  });
  if (usd) await assertChargedAsQuoted(wcOrder, usd.quote);

  await createPaymentOrder({
    source: 'public',
    appointmentId: orderKey,
    wcOrderId: wcOrder.orderId,
    expectedAmount: usd ? usd.quote.expectedIdr : expectedAmount,
    gateway: method,
    chargedAmount: wcOrder.chargedAmount,
    chargedCurrency: wcOrder.chargedCurrency,
    fxRate: usd ? Number(usd.quote.effectiveFxRate) : wcOrder.fxRate,
  });
  await jobs.enqueue({
    hook: 'praktiqu_payment_auto_cancel',
    runAt: new Date(Date.now() + AUTO_CANCEL_MS),
    args: { wcOrderId: wcOrder.orderId },
  });

  return {
    checkoutUrl: wcOrder.checkoutUrl,
    chargedAmount: wcOrder.chargedAmount ?? expectedAmount,
    chargedCurrency: wcOrder.chargedCurrency,
  };
}

export interface PaidSideEffectOptions {
  /**
   * True only for the call whose markPaid turned the order paid. The status poll and the
   * crash self-heal re-apply side effects to any paid order, including one paid normally
   * whose booking staff cancelled afterwards — that is not a payment after cancellation.
   * A session bill is announced on this too: nothing else tells its payment from a replay.
   */
  justPaid?: boolean;
}

export async function applyPaidSideEffectsPublic(
  order: PaymentOrder,
  opts: PaidSideEffectOptions = {},
): Promise<void> {
  if (!order.appointmentId) return;

  // Confirming goes through the plugin, and it is the `payment` argument that makes the
  // plugin fire `kc_appointment_payment_completed` — KiviCare's own post-payment hook and
  // the one its booking mail to patient, professional and clinic listens on. A bare
  // status change reaches only `kc_appointment_status_update`, whose sole listener mails
  // check-in/check-out, so paid bookings went out unannounced until 1.8.1. No telemed
  // link is created on this path. Re-entering with an already-BOOKED appointment is the
  // idempotent case and stops here; two callers that both get past this read are settled
  // by the plugin, which claims PENDING → BOOKED with a conditional UPDATE and mails once.
  const appt = await findSessionById(Number(order.appointmentId));
  if (!appt) return;
  // The money came in after the booking was cancelled. The booking is not revived — its
  // slot may be someone else's by now — so the payment goes on the refund list instead of
  // vanishing, as it used to.
  if (appt.status === SESSION_STATUS.CANCELLED) {
    if (opts.justPaid) await recordPaidAfterCancel(appt, order);
    return;
  }
  if (appt.status !== SESSION_STATUS.PENDING) return;

  // A psychologist who approves their own bookings (spec 2026-10-19): the booking stays
  // PENDING — slot held, no confirmation yet — and joins their queue instead of being
  // booked here, unless the session has already started (shouldHoldForApproval). A record
  // that already exists means a repeated webhook or poll; an APPROVED one on a PENDING
  // booking is an approval that died before the plugin.
  const approval = await findApproval(appt.id);
  if (approval) {
    if (approval.state === APPROVAL_STATE.APPROVED) await completeApproval(approval);
    return;
  }
  const free = Number(order.expectedAmount) === 0;
  if (await shouldHoldForApproval(appt)) {
    await jobs.cancel({ hook: 'praktiqu_payment_auto_cancel', args: { wcOrderId: order.wcOrderId } });
    const held = await holdForApproval({ row: appt, paymentOrderId: order.id });
    if (held) void pushPaidBooking(appt, { awaitingApproval: true, free });
    return;
  }

  const res = await setAppointmentStatus(Number(order.appointmentId), APPOINTMENT_STATUS.BOOKED, {
    gateway: order.gateway,
    wcOrderId: order.wcOrderId,
    transactionId: order.transactionId,
  });
  await jobs.cancel({ hook: 'praktiqu_payment_auto_cancel', args: { wcOrderId: order.wcOrderId } });

  // Guest bookings never pass through `transitionSession`, so this is the only hook
  // point that would ever schedule reminders for a publicly-booked session.
  const booked = await findSessionById(Number(order.appointmentId));
  if (booked) await syncSessionReminders(booked);
  // Of a webhook and a poll arriving together, only the one whose write moved the booking.
  if (res?.payment_confirmed) void pushPaidBooking(booked ?? appt, { awaitingApproval: false, free });
}

/** KiviCare encounter status: 1 = open, 0 = closed. */
const ENCOUNTER_CLOSED = 0;

/**
 * Settle a bill: close the encounter, check the appointment out, mark the bill paid.
 *
 * Deliberately NOT wrapped in `prisma.$transaction`. Every table it touches —
 * `wp_kc_bills`, `wp_kc_patient_encounters`, `wp_kc_appointments` — is MyISAM, which
 * has no transactions. The old wrapper compiled, ran, and guaranteed nothing; keeping
 * it would only make the code look safe. Atomicity is replaced by ordering plus
 * re-runnability.
 *
 * **The order matters and is the actual fix.** The bill's `paid` flag is written LAST,
 * because it doubles as the "everything succeeded" marker that the guard above reads.
 * The old code wrote it FIRST: a failure between that write and the encounter update
 * left the bill paid with the encounter still open, and the guard then short-circuited
 * every retry — so the inconsistency was permanent. Now a failure anywhere leaves the
 * bill unpaid, and the next `ensurePaidSideEffectsApplied` redoes the lot.
 *
 * The two downstream writes are absolute sets, not increments, so repeating them is
 * harmless — which is what makes the retry safe.
 *
 * Returns true when it changed something, so the caller only cancels the auto-cancel
 * job on a run that did real work.
 */
async function markBillPaid(billId: string, encounterId: string | null): Promise<boolean> {
  const bill = await prisma.kcBill.findUnique({ where: { id: BigInt(billId) } });
  if (!bill) return false;

  const encId = encounterId ? BigInt(encounterId) : bill.encounterId;
  const encounter = await prisma.kcPatientEncounter.findUnique({
    where: { id: encId },
    select: { status: true },
  });

  // Fully settled already — the common case on a repeat status poll. Checked against
  // the encounter too, not just the bill, so a row left half-applied by the previous
  // ordering is detected and repaired below rather than declared done.
  if (bill.paymentStatus === 'paid' && encounter?.status === ENCOUNTER_CLOSED) return false;

  await prisma.kcPatientEncounter.update({
    where: { id: encId },
    data: { status: ENCOUNTER_CLOSED },
  });

  if (bill.appointmentId) {
    await prisma.kcAppointment.updateMany({
      where: { id: bill.appointmentId },
      data: { status: APPOINTMENT_STATUS.CHECK_OUT },
    });
  }

  // Last: this is the marker the guard reads.
  await prisma.kcBill.update({
    where: { id: BigInt(billId) },
    data: { paymentStatus: 'paid' },
  });

  return true;
}

export async function applyPaidSideEffectsSession(order: PaymentOrder, opts: PaidSideEffectOptions = {}): Promise<void> {
  if (!order.billId) return;
  const applied = await markBillPaid(order.billId, order.encounterId);
  // Also when staff had already settled the bill by hand: the money did just come in.
  if (opts.justPaid) void pushBillPaid(Number(order.billId));
  if (!applied) return; // already applied — nothing left to do
  await jobs.cancel({ hook: 'praktiqu_payment_auto_cancel', args: { wcOrderId: order.wcOrderId } });
}

/**
 * Idempotently (re-)apply paid side effects for an order already marked
 * 'paid'. Closes a crash-window gap: if the process died between markPaid's
 * guarded write and the side-effect call, a later read of this order would
 * otherwise never retry the (now cheap, guard-first) side effect.
 */
async function ensurePaidSideEffectsApplied(order: PaymentOrder): Promise<void> {
  if (order.status !== 'paid') return;
  if (order.source === 'public') await applyPaidSideEffectsPublic(order);
  else if (order.source === 'package') await applyPaidSideEffectsPackage(order);
  else await applyPaidSideEffectsSession(order);
}

export async function cancelIfStillPending(order: PaymentOrder): Promise<void> {
  if (order.source === 'package') {
    // Pembelian paket yang order-nya gagal/kedaluwarsa dilepas seluruhnya (spec 2026-12-08 §3).
    if (order.packagePurchaseId) await cancelPurchaseIfUnpaid(order.packagePurchaseId, 'payment_failed');
    return;
  }
  if (order.source === 'public' && order.appointmentId) {
    const appt = await findSessionById(Number(order.appointmentId));
    // Only an unpaid, unconfirmed booking is released. A BOOKED appointment means the
    // payment landed after all, and cancelling it here would drop a paid session.
    // A booking with an approval record is PAID and waits for its psychologist — paid
    // through another order of the same booking, or marked paid by staff. An older order
    // expiring must not release it.
    if (appt && appt.status === SESSION_STATUS.PENDING && !(await findApproval(appt.id))) {
      await cancelAppointment(Number(order.appointmentId));
    }
  }
  // Session/staff flow: an expired unpaid bill simply stays unpaid — staff
  // bookings don't hold a slot the way public PENDING appointments do.
}

async function reconcileIfStale(order: PaymentOrder): Promise<PaymentOrder> {
  return (await verifyOrder(order)).order;
}

/**
 * Terapkan lagi efek samping order lunas, atau tanyakan order pending ke WooCommerce. `money`: 'in' =
 * uangnya masuk (order paid, atau WC bilang lunas walau nominalnya beda dan order dibiarkan pending);
 * 'not_in' = WC menjawab belum lunas; 'unknown' = WC tidak ditanya.
 */
async function verifyOrder(
  order: PaymentOrder,
  opts?: { timeoutMs: number },
): Promise<{ order: PaymentOrder; money: 'in' | 'not_in' | 'unknown' }> {
  if (order.status === 'paid') {
    await ensurePaidSideEffectsApplied(order);
    return { order, money: 'in' };
  }
  if (order.status !== 'pending') return { order, money: 'unknown' };
  if (Date.now() - order.createdAt.getTime() < VERIFY_FALLBACK_MS) return { order, money: 'unknown' };

  const wcStatus = await (opts ? getWcOrderStatus(order.wcOrderId, opts) : getWcOrderStatus(order.wcOrderId));
  if (wcStatus.isPaid) {
    let updated: PaymentOrder | null;
    try {
      updated = await markPaid({
        wcOrderId: order.wcOrderId,
        amountPaid: wcStatus.amount,
        currency: wcStatus.currency,
        transactionId: wcStatus.transactionId ?? '',
        webhookPayload: { source: 'verify-fallback', wcStatus },
      });
    } catch (err) {
      if (err instanceof AmountMismatchError) {
        await logging.error('Verify-fallback amount mismatch — leaving order pending for manual review', err, {
          metadata: {
            wcOrderId: order.wcOrderId,
            expectedAmount: order.expectedAmount,
            chargedCurrency: chargedView(order).chargedCurrency,
            wcAmount: wcStatus.amount,
            wcCurrency: wcStatus.currency,
          },
        });
        return { order, money: 'in' };
      }
      throw err;
    }
    if (!updated) return { order, money: 'in' };
    if (updated.source === 'public') await applyPaidSideEffectsPublic(updated, { justPaid: true });
    else if (updated.source === 'package') await applyPaidSideEffectsPackage(updated, { justPaid: true });
    else await applyPaidSideEffectsSession(updated, { justPaid: true });
    return { order: updated, money: 'in' };
  }
  if (wcStatus.status === 'cancelled' || wcStatus.status === 'failed') {
    const updated = await markFailed(order.wcOrderId, { source: 'verify-fallback', wcStatus });
    if (updated) await cancelIfStillPending(updated);
    return { order: updated ?? order, money: 'not_in' };
  }
  return { order, money: 'not_in' };
}

export async function checkPublicPaymentStatus(appointmentId: number): Promise<PaymentStatusView> {
  const order = await getPaymentOrderByAppointment(String(appointmentId));
  if (!order) throw new UnknownOrderError('No payment found for this appointment');
  const reconciled = await reconcileIfStale(order);
  return {
    status: reconciled.status as PaymentStatus,
    expectedAmount: reconciled.expectedAmount,
    ...chargedView(reconciled),
    // Paid but waiting for the psychologist: the FE says so instead of "confirmed".
    approval: await publicApprovalFor(appointmentId),
  };
}

export async function checkSessionPaymentStatus(billId: string): Promise<PaymentStatusView> {
  const order = await getPaymentOrderByBill(billId);
  if (!order) throw new UnknownOrderError('No payment found for this bill');
  const reconciled = await reconcileIfStale(order);
  return {
    status: reconciled.status as PaymentStatus,
    expectedAmount: reconciled.expectedAmount,
    ...chargedView(reconciled),
  };
}

/**
 * `scope` is the caller's bill row scope (`billScopeFor`; null = SUPER_ADMIN). It is
 * checked by loading the bill first, before the existing-order shortcut — that branch
 * answers with the order's status and amount, so checking only on the create path
 * would still disclose another clinic's payment. Out of scope is a 404 from getBill.
 */
export async function ensureSessionPayment(
  billId: string,
  method: PaymentMethod = 'xendit',
  scope: BillScope | null = null,
): Promise<{ checkoutUrl: string | null; status: PaymentStatus; expectedAmount: number; chargedAmount: number; chargedCurrency: string }> {
  const bill = await getBill(Number(billId), scope);

  // Paket sesi (spec 2026-12-08 §5): galat pencarian sengaja merambat (500), jangan gagal-terbuka ke order WooCommerce. Janji yang memakai kuota paket sudah lunas lewat pembeliannya.
  const packageAppointment = bill.patientEncounter.appointmentId;
  if (packageAppointment !== null && (await isPackageAppointment(packageAppointment))) {
    throw new PaidByPackageError(`Bill ${billId} belongs to package appointment ${packageAppointment}`);
  }

  const existing = await getPaymentOrderByBill(billId);
  if (existing) {
    const reconciled = await reconcileIfStale(existing);
    if (reconciled.status !== 'failed' && reconciled.status !== 'expired' && reconciled.status !== 'cancelled') {
      return {
        checkoutUrl: null,
        status: reconciled.status as PaymentStatus,
        expectedAmount: reconciled.expectedAmount,
        ...chargedView(reconciled),
      };
    }
    // failed/expired/cancelled — fall through and create a fresh order.
  }

  const { expectedAmount, items, taxes } = computeSessionAmountFromBill(bill);
  const usd: UsdCharge | null = method === 'xendit' ? null : await gateSessionUsdCharge(bill, items, taxes);
  const patientUser = await prisma.kcUser.findUnique({
    where: { id: BigInt(bill.patient.id) },
    select: { displayName: true, userEmail: true },
  });

  const wcOrder = await createWcOrder({
    source: 'session',
    billId,
    encounterId: String(bill.patientEncounter.id),
    customerName: patientUser?.displayName ?? 'Patient',
    customerEmail: patientUser?.userEmail ?? '',
    items,
    taxes,
    returnUrl: `${getPublicAppUrl()}/staff/bills/${billId}/payment-success`,
    cancelUrl: `${getPublicAppUrl()}/staff/bills/${billId}/payment-cancel`,
    method,
    ...(usd ? { charge: usd.charge } : {}),
  });
  if (usd) await assertChargedAsQuoted(wcOrder, usd.quote);

  await createPaymentOrder({
    source: 'session',
    billId,
    encounterId: String(bill.patientEncounter.id),
    wcOrderId: wcOrder.orderId,
    expectedAmount,
    gateway: method,
    chargedAmount: wcOrder.chargedAmount,
    chargedCurrency: wcOrder.chargedCurrency,
    fxRate: usd ? Number(usd.quote.effectiveFxRate) : wcOrder.fxRate,
  });
  await jobs.enqueue({
    hook: 'praktiqu_payment_auto_cancel',
    runAt: new Date(Date.now() + AUTO_CANCEL_MS),
    args: { wcOrderId: wcOrder.orderId },
  });

  return {
    checkoutUrl: wcOrder.checkoutUrl,
    status: 'pending',
    expectedAmount,
    chargedAmount: wcOrder.chargedAmount ?? expectedAmount,
    chargedCurrency: wcOrder.chargedCurrency,
  };
}

/* ------------------------------------------------------------------ */
/* Paket sesi (spec 2026-12-08 §3)                                     */
/* ------------------------------------------------------------------ */

export class PurchaseNotFoundError extends Error {}
export class PurchaseNotPendingError extends Error {}

export async function getPaymentOrderByPurchase(purchaseId: string): Promise<PaymentOrder | null> {
  return prisma.paymentOrder.findFirst({ where: { packagePurchaseId: purchaseId }, orderBy: { createdAt: 'desc' } });
}

/**
 * Satu order WooCommerce untuk satu pembelian paket: satu baris bernama paket, tanpa pajak.
 * Pemilihan metode dan dolar sama dengan initiatePublicPayment: pembelian USD ditagih tepat
 * harga dolarnya; rupiahnya diturunkan dari kurs saat ini.
 *
 * Dua permintaan bersamaan (spec 2026-12-18 §5.1): klaim di bawah kunci baris pembelian
 * (claimPackagePayment) membiarkan satu saja lewat; yang kalah mendapat PaymentAlreadyInitiatedError.
 * Order WooCommerce dibuat di luar transaksi. Klaim dilepas setelah baris payment_orders tercatat
 * (order pending itu yang menahan pembukaan berikutnya) atau setelah gagal (supaya kiriman ulang bisa).
 */
export async function initiatePackagePayment(
  purchaseId: string,
  method: PaymentMethod = 'xendit',
  now: Date = new Date(),
): Promise<{ checkoutUrl: string; chargedAmount: number; chargedCurrency: string }> {
  const purchase = await findPurchase(purchaseId);
  if (!purchase) throw new PurchaseNotFoundError();
  if (purchase.status !== 'pending_payment') throw new PurchaseNotPendingError();

  const claim = await claimPackagePayment(purchaseId, now);
  if ('reason' in claim) {
    if (claim.reason === 'not_found') throw new PurchaseNotFoundError();
    if (claim.reason === 'not_pending') throw new PurchaseNotPendingError();
    throw new PaymentAlreadyInitiatedError();
  }

  try {
    const clinicId = Number(purchase.clinicId);
    const priceUsd = purchase.currency === 'USD' && purchase.priceUsd !== null ? formatUsd(purchase.priceUsd) : null;
    const settings = method !== 'xendit' || priceUsd !== null ? await resolveClinicPayment(clinicId) : null;
    const price =
      priceUsd !== null && settings?.rate != null ? idrFromUsd(new Prisma.Decimal(priceUsd), settings.rate) : purchase.price;
    const items: PaymentLineItem[] = [{ name: purchase.packageName, price, ...(priceUsd ? { priceUsd } : {}) }];
    const taxes: PaymentTaxLine[] = [];
    const usd: UsdCharge | null = method === 'xendit' || settings === null ? null : gateUsdCharge(items, taxes, settings);

    const contact = await findWpUserContact(Number(purchase.patientId));
    const token = signPackagePaymentToken(purchaseId, now);
    const wcOrder = await createWcOrder({
      source: 'package',
      packagePurchaseId: purchaseId,
      customerName: contact?.name || 'Klien',
      customerEmail: contact?.email ?? '',
      items,
      taxes,
      returnUrl: `${getPublicAppUrl()}/book/paket/success?pt=${token}`,
      cancelUrl: `${getPublicAppUrl()}/book/paket/cancel?pt=${token}`,
      method,
      ...(usd ? { charge: usd.charge } : {}),
    });
    if (usd) await assertChargedAsQuoted(wcOrder, usd.quote);

    await createPaymentOrder({
      source: 'package',
      packagePurchaseId: purchaseId,
      wcOrderId: wcOrder.orderId,
      expectedAmount: usd ? usd.quote.expectedIdr : price,
      gateway: method,
      chargedAmount: wcOrder.chargedAmount,
      chargedCurrency: wcOrder.chargedCurrency,
      fxRate: usd ? Number(usd.quote.effectiveFxRate) : wcOrder.fxRate,
    });
    await jobs.enqueue({
      hook: 'praktiqu_payment_auto_cancel',
      runAt: new Date(Date.now() + AUTO_CANCEL_MS),
      args: { wcOrderId: wcOrder.orderId },
    });

    return {
      checkoutUrl: wcOrder.checkoutUrl,
      chargedAmount: wcOrder.chargedAmount ?? price,
      chargedCurrency: wcOrder.chargedCurrency,
    };
  } finally {
    await releasePackagePaymentClaim(claim.key, claim.token).catch((err) =>
      logging.error('package: klaim checkout gagal dilepas (basi sendiri setelah 6 menit)', err, {
        resource: 'package_purchase',
        resourceId: purchaseId,
      }),
    );
  }
}

export interface PackagePaymentStatusView extends PaymentStatusView {
  purchaseStatus: string;
  /** Token tautan /paket/<token>, hanya setelah pembelian aktif (dipakai halaman kembali FE). */
  scheduleToken: string | null;
}

export async function checkPackagePaymentStatus(purchaseId: string): Promise<PackagePaymentStatusView> {
  const order = await getPaymentOrderByPurchase(purchaseId);
  if (!order) throw new UnknownOrderError('No payment found for this package purchase');
  const reconciled = await reconcileIfStale(order);
  const purchase = await findPurchase(purchaseId);
  const open = !!purchase && ['active', 'completed', 'expired'].includes(purchase.status);
  return {
    status: reconciled.status as PaymentStatus,
    expectedAmount: reconciled.expectedAmount,
    ...chargedView(reconciled),
    purchaseStatus: purchase?.status ?? 'cancelled',
    scheduleToken: open ? scheduleTokenFor(purchaseId) : null,
  };
}

/**
 * Order paket yang masih menunggu di WooCommerce setelah selama ini dianggap tidak pernah dibayar. Jauh
 * di atas batal otomatis plugin (1 jam), jadi hanya order yang job batalnya hilang yang sampai ke sini.
 */
const PACKAGE_ORDER_GIVE_UP_MS = 24 * 60 * 60 * 1000;
/** Dipanggil berurutan di rekonsiliasi per jam: satu order yang menggantung tidak boleh menahan sisanya. */
const RECOVERY_WC_TIMEOUT_MS = 20_000;

/**
 * none      = tidak ada order hidup (mis. checkout sedang dibuka), atau pembeliannya keburu berubah.
 * activated = uangnya masuk dan pembeliannya sekarang aktif.
 * released  = tidak dibayar; order ditutup dan pembeliannya dibatalkan.
 * waiting   = belum dibayar, masih boleh ditunggu.
 * stuck     = uangnya masuk tapi pembeliannya tidak bisa diaktifkan (dicatat sebagai error di sini).
 */
export type PackagePaymentRecovery = 'none' | 'activated' | 'released' | 'waiting' | 'stuck';

/**
 * Pembelian pending_payment yang batal-tak-dibayarnya ditolak karena ada order: webhook lunasnya hilang,
 * atau efek sampingnya gagal sesudah order `paid`. Jalurnya sama dengan checkPackagePaymentStatus
 * (verifikasi ke WooCommerce, lalu efek samping), ditambah batas akhir untuk order yang tidak pernah
 * dibayar. Kalau klien tetap membayar order yang sudah ditutup di sini, uangnya tercatat sebagai
 * dibayar-setelah-batal. Melempar bila WooCommerce atau DB gagal: tanpa jawaban, tidak ada yang dibatalkan.
 */
export async function recoverStalePackagePayment(purchaseId: string, now: Date = new Date()): Promise<PackagePaymentRecovery> {
  // Order lunas lebih dulu: bisa ada order lebih baru yang masih pending.
  const order =
    (await findPaidOrderForPurchase(purchaseId)) ??
    (await prisma.paymentOrder.findFirst({ where: { packagePurchaseId: purchaseId, status: 'pending' }, orderBy: { createdAt: 'desc' } }));
  if (!order) return 'none';

  const stuck = async (err?: unknown): Promise<PackagePaymentRecovery> => {
    await logging.error('package: pembayaran pembelian sudah masuk tapi pembeliannya tidak bisa diaktifkan — periksa manual', err, {
      resource: 'package_purchase',
      resourceId: purchaseId,
      metadata: { wcOrderId: order.wcOrderId, paymentOrderId: order.id },
    });
    return 'stuck';
  };

  let verified: Awaited<ReturnType<typeof verifyOrder>>;
  try {
    verified = await verifyOrder(order, { timeoutMs: RECOVERY_WC_TIMEOUT_MS });
  } catch (err) {
    // Order lunas dan pembelian masih pending: efek sampingnya yang gagal, bukan pengecekannya.
    const paid = order.status === 'paid' || (await findPaidOrderForPurchase(purchaseId)) !== null;
    if (paid && (await findPurchase(purchaseId))?.status === 'pending_payment') return stuck(err);
    throw err;
  }

  if (
    verified.money === 'not_in' &&
    verified.order.status === 'pending' &&
    now.getTime() - order.createdAt.getTime() >= PACKAGE_ORDER_GIVE_UP_MS
  ) {
    // markExpired hanya dari pending: webhook lunas yang datang bersamaan menang.
    const expired = await markExpired(order.wcOrderId);
    if (expired) await cancelIfStillPending(expired);
  }

  const status = (await findPurchase(purchaseId))?.status;
  if (status === 'pending_payment') return verified.money === 'in' ? stuck() : 'waiting';
  if (status === 'cancelled') return verified.money === 'in' ? 'none' : 'released';
  return status === undefined ? 'none' : 'activated';
}
