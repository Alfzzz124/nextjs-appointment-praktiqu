// src/services/packages/view.ts
/**
 * Tampilan satu pembelian untuk klien: dipakai jawaban checkout, status pembayaran, email
 * lunas, dan halaman tautan /paket/<token> (spec 2026-12-08 §3, §4).
 */
import { DEFAULT_TIMEZONE } from '@/lib/time';
import {
  PURCHASE_STATUS,
  SESSION_QUOTA_STATUS,
  type PurchaseRow,
  type SessionQuotaStatus,
} from '@/repositories/package-purchases.repo';
import { findDoctorById } from '@/repositories/wp/doctors.repo';
import { findMappingsByIds } from '@/repositories/wp/services.repo';
import { SESSION_STATUS, listSessionsByIds, type SessionStatus } from '@/repositories/wp/sessions.repo';
import { formatUsd } from '@/repositories/wp/usd-price-marker';
import { publicApprovalView, type PublicApprovalView } from '@/services/approval/service';
import { localDate } from '@/services/booking/booking-policy';
import { PACKAGE_CANCEL_CUTOFF_MINUTES, isBeforeCancelCutoff, lastSchedulableDate } from './policy';

export type PurchaseItemView = {
  id: string;
  serviceName: string;
  durationMinutes: number;
  quantity: number;
  remaining: number;
  /** Layanannya masih bisa dijadwalkan (aktif, milik psikolog dan klinik pembelian). */
  available: boolean;
};

export type PurchaseSessionView = {
  appointmentId: number;
  purchaseItemId: string;
  serviceName: string;
  date: string | null;
  startTime: string | null;
  status: SessionQuotaStatus;
  appointmentStatus: SessionStatus | null;
  approval: PublicApprovalView | null;
  cancellable: boolean;
};

export type PurchaseView = {
  id: string;
  status: 'pending_payment' | 'active' | 'completed' | 'expired' | 'cancelled';
  packageName: string;
  professionalName: string;
  /** wp user id psikolog (= doctorId pembelian), untuk register FE (spec 2026-12-18 §5b). */
  professionalId: number;
  clinicId: number;
  currency: 'IDR' | 'USD';
  price: number;
  priceUsd: string | null;
  validityDays: number | null;
  purchasedAt: string | null;
  expiresAt: string | null;
  /** Tanggal terakhir yang boleh dijadwalkan; null kalau pembelian belum/tidak lagi aktif. */
  lastDate: string | null;
  canSchedule: boolean;
  cancelCutoffHours: number;
  items: PurchaseItemView[];
  sessions: PurchaseSessionView[];
};

export function professionalNameOf(
  d: { firstName: string | null; lastName: string | null; displayName: string } | null,
): string {
  if (!d) return '';
  return [d.firstName, d.lastName].filter(Boolean).join(' ').trim() || d.displayName;
}

export async function purchaseView(purchase: PurchaseRow, now: Date = new Date()): Promise<PurchaseView> {
  const doctor = await findDoctorById(purchase.doctorId);
  const tz = doctor?.timezone || DEFAULT_TIMEZONE;
  const mappings = new Map(
    (await findMappingsByIds(purchase.items.map((i) => i.mappingId))).map((m) => [m.id.toString(), m]),
  );
  const pairs = purchase.items.flatMap((item) => item.sessions.map((session) => ({ item, session })));
  const rows = new Map(
    (pairs.length > 0 ? await listSessionsByIds(pairs.map((p) => Number(p.session.appointmentId))) : []).map((r) => [r.id, r]),
  );
  const active = purchase.status === PURCHASE_STATUS.ACTIVE;
  const lastDate = active
    ? lastSchedulableDate(now, purchase.expiresAt ? localDate(purchase.expiresAt, tz) : null, tz)
    : null;

  const items: PurchaseItemView[] = purchase.items.map((item) => {
    const m = mappings.get(item.mappingId.toString());
    const used = item.sessions.filter((s) => s.status !== SESSION_QUOTA_STATUS.RETURNED).length;
    return {
      id: item.id,
      serviceName: item.serviceName,
      durationMinutes: item.durationMinutes,
      quantity: item.quantity,
      remaining: Math.max(0, item.quantity - used),
      available:
        !!m && m.isActive && m.doctorId === purchase.doctorId && m.clinicId === purchase.clinicId && m.optionOf?.removed !== true,
    };
  });

  const sessions: PurchaseSessionView[] = [];
  for (const { item, session } of pairs) {
    const id = Number(session.appointmentId);
    const row = rows.get(id) ?? null;
    const approval = row ? await publicApprovalView(row, now) : null;
    const open = row?.status === SESSION_STATUS.PENDING || row?.status === SESSION_STATUS.BOOKED;
    // Disetujui dan sedang dikonfirmasi: setiap jalur batal menolak keadaan ini.
    const confirming = row?.status === SESSION_STATUS.PENDING && approval?.state === 'APPROVED';
    sessions.push({
      appointmentId: id,
      purchaseItemId: item.id,
      serviceName: item.serviceName,
      date: row?.slotDate ?? null,
      startTime: row?.startTime ? row.startTime.slice(0, 5) : null,
      status: session.status as SessionQuotaStatus,
      appointmentStatus: row?.status ?? null,
      approval,
      cancellable:
        session.status === SESSION_QUOTA_STATUS.SCHEDULED &&
        open &&
        !confirming &&
        !!row?.slotDate &&
        !!row?.startTime &&
        isBeforeCancelCutoff(row.slotDate, row.startTime, now, row.timezone || tz),
    });
  }
  sessions.sort((a, b) =>
    `${a.date ?? '9999-99-99'} ${a.startTime ?? ''}`.localeCompare(`${b.date ?? '9999-99-99'} ${b.startTime ?? ''}`),
  );

  const today = localDate(now, tz);
  return {
    id: purchase.id,
    status: purchase.status as PurchaseView['status'],
    packageName: purchase.packageName,
    professionalName: professionalNameOf(doctor),
    professionalId: Number(purchase.doctorId),
    clinicId: Number(purchase.clinicId),
    currency: purchase.currency === 'USD' ? 'USD' : 'IDR',
    price: purchase.price,
    priceUsd: purchase.priceUsd === null ? null : formatUsd(purchase.priceUsd),
    validityDays: purchase.validityDays,
    purchasedAt: purchase.purchasedAt ? purchase.purchasedAt.toISOString() : null,
    expiresAt: purchase.expiresAt ? purchase.expiresAt.toISOString() : null,
    lastDate,
    canSchedule: active && lastDate !== null && lastDate >= today && items.some((i) => i.remaining > 0 && i.available),
    cancelCutoffHours: PACKAGE_CANCEL_CUTOFF_MINUTES / 60,
    items,
    sessions,
  };
}
