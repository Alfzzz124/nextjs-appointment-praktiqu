// src/services/packages/staff-view.ts
/**
 * Tampilan pembelian paket untuk staf (menu "Paket Klien", spec 2026-12-18 §2): pembeli, psikolog,
 * klinik, sisa kuota per item, refund, dan — di rincian — sesi-sesinya. Pembacaan WP dibatch per
 * halaman dan berurutan (max_user_connections kecil di produksi). Bentuknya kontrak FE.
 */
import { DEFAULT_TIMEZONE } from '@/lib/time';
import {
  PURCHASE_STATUS,
  SESSION_QUOTA_STATUS,
  type PurchaseRefundStatus,
  type PurchaseRow,
  type PurchaseStatus,
  type SessionOrigin,
  type SessionQuotaStatus,
} from '@/repositories/package-purchases.repo';
import { findClinicById, type WpClinic } from '@/repositories/wp/clinics.repo';
import { findDoctorById, type WpDoctor } from '@/repositories/wp/doctors.repo';
import { findPatientsByIds, type WpPatient } from '@/repositories/wp/patients.repo';
import { findMappingsByIds, type ClinicServiceRow } from '@/repositories/wp/services.repo';
import { listSessionsByIds, type SessionStatus } from '@/repositories/wp/sessions.repo';
import { formatUsd } from '@/repositories/wp/usd-price-marker';
import { findApprovals, findWpUserContact } from '@/services/approval/store';
import { localDate } from '@/services/booking/booking-policy';
import { lastSchedulableDate } from './policy';
import { awaitingApprovalIds, keptAmounts, moneyString, purchaseCurrency, refundAmountFor } from './refund';
import { professionalNameOf } from './view';

export type StaffPurchaseItem = {
  id: string;
  serviceName: string;
  durationMinutes: number;
  quantity: number;
  used: number;
  remaining: number;
  available: boolean;
};

export type StaffPurchaseRow = {
  id: string;
  buyer: { patientId: number; name: string; email: string; mobile: string | null };
  packageId: string;
  packageName: string;
  professional: { id: number; name: string };
  clinic: { id: number; name: string };
  status: PurchaseStatus;
  createdAt: string;
  purchasedAt: string | null;
  expiresAt: string | null;
  cancelledAt: string | null;
  cancelReason: string | null;
  currency: 'IDR' | 'USD';
  price: number;
  priceUsd: string | null;
  items: StaffPurchaseItem[];
  totalSessions: number;
  remainingSessions: number;
  refundStatus: PurchaseRefundStatus;
  refundAmount: string | null;
};

export type StaffPurchaseSession = {
  appointmentId: number;
  purchaseItemId: string;
  serviceName: string;
  date: string | null;
  startTime: string | null;
  appointmentStatus: SessionStatus | null;
  quotaStatus: SessionQuotaStatus;
  origin: SessionOrigin;
  amount: string;
  createdAt: string;
  resolvedAt: string | null;
};

export type StaffPurchaseDetail = StaffPurchaseRow & {
  sessions: StaffPurchaseSession[];
  refund: {
    status: PurchaseRefundStatus;
    amount: string | null;
    note: string | null;
    refundedAt: string | null;
    closedBy: { id: number; name: string } | null;
  };
  refundPreview: string | null;
  lastDate: string | null;
};

type Lookups = {
  patients: Map<string, WpPatient>;
  doctors: Map<string, WpDoctor | null>;
  clinics: Map<string, WpClinic | null>;
  mappings: Map<string, ClinicServiceRow>;
};

const uniq = (xs: bigint[]): bigint[] => [...new Set(xs.map(String))].map((s) => BigInt(s));

/** Layanan item masih bisa dijadwalkan: ada, aktif, bukan opsi yang dihapus, dan tetap milik psikolog/klinik pembelian. */
export function mappingUsable(
  m: ClinicServiceRow | undefined,
  p: { doctorId: bigint; clinicId: bigint },
): m is ClinicServiceRow {
  return !!m && m.isActive && m.doctorId === p.doctorId && m.clinicId === p.clinicId && m.optionOf?.removed !== true;
}

async function lookups(purchases: PurchaseRow[]): Promise<Lookups> {
  const patients = new Map(
    (await findPatientsByIds(uniq(purchases.map((p) => p.patientId)))).map((p) => [p.id.toString(), p] as const),
  );
  const doctors = new Map<string, WpDoctor | null>();
  for (const id of uniq(purchases.map((p) => p.doctorId))) doctors.set(id.toString(), await findDoctorById(id));
  const clinics = new Map<string, WpClinic | null>();
  for (const id of uniq(purchases.map((p) => p.clinicId))) clinics.set(id.toString(), await findClinicById(id));
  const mappings = new Map(
    (await findMappingsByIds(uniq(purchases.flatMap((p) => p.items.map((i) => i.mappingId))))).map(
      (m) => [m.id.toString(), m] as const,
    ),
  );
  return { patients, doctors, clinics, mappings };
}

function buyerName(p: WpPatient | undefined): string {
  if (!p) return '';
  return [p.firstName, p.lastName].filter(Boolean).join(' ').trim() || p.displayName;
}

function rowOf(p: PurchaseRow, l: Lookups): StaffPurchaseRow {
  const currency = purchaseCurrency(p);
  const items: StaffPurchaseItem[] = p.items.map((i) => {
    const used = i.sessions.filter((s) => s.status !== SESSION_QUOTA_STATUS.RETURNED).length;
    return {
      id: i.id,
      serviceName: i.serviceName,
      durationMinutes: i.durationMinutes,
      quantity: i.quantity,
      used,
      remaining: Math.max(0, i.quantity - used),
      available: mappingUsable(l.mappings.get(i.mappingId.toString()), p),
    };
  });
  const patient = l.patients.get(p.patientId.toString());
  return {
    id: p.id,
    buyer: {
      patientId: Number(p.patientId),
      name: buyerName(patient),
      email: patient?.email ?? '',
      mobile: patient?.mobileNumber ?? null,
    },
    packageId: p.packageId,
    packageName: p.packageName,
    professional: { id: Number(p.doctorId), name: professionalNameOf(l.doctors.get(p.doctorId.toString()) ?? null) },
    clinic: { id: Number(p.clinicId), name: l.clinics.get(p.clinicId.toString())?.name ?? '' },
    status: p.status as PurchaseStatus,
    createdAt: p.createdAt.toISOString(),
    purchasedAt: p.purchasedAt ? p.purchasedAt.toISOString() : null,
    expiresAt: p.expiresAt ? p.expiresAt.toISOString() : null,
    cancelledAt: p.cancelledAt ? p.cancelledAt.toISOString() : null,
    cancelReason: p.cancelReason,
    currency,
    price: p.price,
    priceUsd: p.priceUsd === null ? null : formatUsd(p.priceUsd),
    items,
    totalSessions: items.reduce((n, i) => n + i.quantity, 0),
    remainingSessions: items.reduce((n, i) => n + i.remaining, 0),
    refundStatus: p.refundStatus as PurchaseRefundStatus,
    refundAmount: moneyString(p.refundAmount, currency),
  };
}

export async function staffRows(purchases: PurchaseRow[]): Promise<StaffPurchaseRow[]> {
  if (purchases.length === 0) return [];
  const l = await lookups(purchases);
  return purchases.map((p) => rowOf(p, l));
}

export async function staffDetail(p: PurchaseRow, now: Date = new Date()): Promise<StaffPurchaseDetail> {
  const l = await lookups([p]);
  const row = rowOf(p, l);
  const pairs = p.items.flatMap((item) => item.sessions.map((session) => ({ item, session })));
  const appts = new Map(
    (pairs.length > 0 ? await listSessionsByIds(pairs.map((x) => Number(x.session.appointmentId))) : []).map(
      (r) => [r.id, r] as const,
    ),
  );
  const sessions: StaffPurchaseSession[] = pairs.map(({ item, session }) => {
    const r = appts.get(Number(session.appointmentId));
    return {
      appointmentId: Number(session.appointmentId),
      purchaseItemId: item.id,
      serviceName: item.serviceName,
      date: r?.slotDate ?? null,
      startTime: r?.startTime ? r.startTime.slice(0, 5) : null,
      appointmentStatus: r?.status ?? null,
      quotaStatus: session.status as SessionQuotaStatus,
      origin: session.origin as SessionOrigin,
      amount: moneyString(session.amount, row.currency) ?? '0',
      createdAt: session.createdAt.toISOString(),
      resolvedAt: session.resolvedAt ? session.resolvedAt.toISOString() : null,
    };
  });
  sessions.sort((a, b) =>
    `${a.date ?? '9999-99-99'} ${a.startTime ?? ''}`.localeCompare(`${b.date ?? '9999-99-99'} ${b.startTime ?? ''}`),
  );

  const tz = l.doctors.get(p.doctorId.toString())?.timezone || DEFAULT_TIMEZONE;
  const active = p.status === PURCHASE_STATUS.ACTIVE;
  const scheduledIds = pairs
    .filter((x) => x.session.status === SESSION_QUOTA_STATUS.SCHEDULED)
    .map((x) => Number(x.session.appointmentId));
  const awaiting = active ? awaitingApprovalIds(await findApprovals(scheduledIds), now) : new Set<number>();
  const closer = p.refundClosedBy !== null ? await findWpUserContact(Number(p.refundClosedBy)) : null;
  return {
    ...row,
    sessions,
    refund: {
      status: row.refundStatus,
      amount: row.refundAmount,
      note: p.refundNote,
      refundedAt: p.refundedAt ? p.refundedAt.toISOString() : null,
      closedBy: p.refundClosedBy !== null ? { id: Number(p.refundClosedBy), name: closer?.name ?? '' } : null,
    },
    refundPreview: active ? moneyString(refundAmountFor(p, keptAmounts(p, appts, awaiting, now)), row.currency) : null,
    lastDate: active ? lastSchedulableDate(now, p.expiresAt ? localDate(p.expiresAt, tz) : null, tz) : null,
  };
}
