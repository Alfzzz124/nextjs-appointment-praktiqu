// src/services/packages/link.service.ts
/**
 * Tautan penjadwalan /paket/<token> (spec 2026-12-08 §4). Tanpa login, seperti tautan
 * persetujuan lewat email: pemegang token adalah pembeli paket.
 *
 *   - Token asing, pembelian cancelled, atau belum dibayar → 404.
 *   - expired/completed bisa dibaca tapi tidak bisa menjadwalkan.
 *   - Menjadwalkan: slot diperiksa seperti booking publik dan ≤ expires_at; janji dibuat lewat
 *     plugin, dicatat dalam transaksi berkunci, lalu diproses seperti janji lunas.
 *   - Membatalkan: hanya sebelum jam mulai − 24 jam; sesudahnya 409 past_cancel_cutoff.
 */
import { DEFAULT_TIMEZONE } from '@/lib/time';
import { SCHEDULE_TOKEN_RE, hashScheduleToken } from '@/lib/public/package-token';
import { isWpSlotTaken } from '@/lib/wp-endpoint';
import {
  PURCHASE_STATUS,
  SESSION_QUOTA_STATUS,
  findPaidOrderForPurchase,
  findPurchase,
  findPurchaseByTokenHash,
  recordSession,
  type PurchaseRow,
} from '@/repositories/package-purchases.repo';
import { createAppointment } from '@/repositories/wp/appointments.write';
import { findDoctorById } from '@/repositories/wp/doctors.repo';
import { findMappingsByIds, type ClinicServiceRow } from '@/repositories/wp/services.repo';
import { SESSION_STATUS, findSessionById } from '@/repositories/wp/sessions.repo';
import { isBeingConfirmed } from '@/services/approval/service';
import { findApproval } from '@/services/approval/store';
import { localDate } from '@/services/booking/booking-policy';
import type { PublicDaySlots } from '@/services/public/public-catalog.service';
import { cancelPackageAppointment, confirmPackageAppointment } from './appointments';
import type { PackageError } from './errors';
import { isBeforeCancelCutoff, lastSchedulableDate } from './policy';
import { settlePackageSession } from './session-hooks';
import { checkPackageSlot, hhmmss, packageSlotsForRange, plusMinutes, slotProblem } from './slots';
import type { LinkSessionInput } from './public-validation';
import { purchaseView, type PurchaseView } from './view';

const PURCHASE_NOT_FOUND: PackageError = {
  _tag: 'not_found',
  code: 'purchase_not_found',
  message: 'Tautan paket tidak dikenal atau sudah tidak berlaku',
};
const NOT_ACTIVE: PackageError = {
  _tag: 'conflict',
  code: 'purchase_not_active',
  message: 'Paket ini tidak bisa dijadwalkan lagi.',
};
const QUOTA: PackageError = {
  _tag: 'conflict',
  code: 'quota_exhausted',
  message: 'Kuota sesi untuk layanan ini sudah habis.',
};
const NOT_CANCELLABLE: PackageError = {
  _tag: 'conflict',
  code: 'not_cancellable',
  message: 'Sesi ini tidak bisa dibatalkan lagi. Hubungi klinik.',
};
const PAST_CUTOFF: PackageError = {
  _tag: 'conflict',
  code: 'past_cancel_cutoff',
  message: 'Batas pembatalan sudah lewat (24 jam sebelum sesi). Hubungi klinik.',
};

export async function purchaseForToken(token: string): Promise<PurchaseRow | null> {
  if (!SCHEDULE_TOKEN_RE.test(token)) return null;
  const p = await findPurchaseByTokenHash(hashScheduleToken(token));
  if (!p || p.status === PURCHASE_STATUS.CANCELLED || p.status === PURCHASE_STATUS.PENDING_PAYMENT) return null;
  return p;
}

async function lastDateFor(purchase: PurchaseRow, now: Date): Promise<{ tz: string; lastDate: string }> {
  const doctor = await findDoctorById(purchase.doctorId);
  const tz = doctor?.timezone || DEFAULT_TIMEZONE;
  return { tz, lastDate: lastSchedulableDate(now, purchase.expiresAt ? localDate(purchase.expiresAt, tz) : null, tz) };
}

async function usableMapping(purchase: PurchaseRow, mappingId: bigint): Promise<ClinicServiceRow | null> {
  const m = (await findMappingsByIds([mappingId])).find((x) => x.id === mappingId);
  return m && m.isActive && m.doctorId === purchase.doctorId && m.clinicId === purchase.clinicId && m.optionOf?.removed !== true
    ? m
    : null;
}

async function freshView(purchase: PurchaseRow, now: Date): Promise<PurchaseView> {
  return purchaseView((await findPurchase(purchase.id)) ?? purchase, now);
}

export async function linkView(token: string, now: Date = new Date()): Promise<PurchaseView | null> {
  const p = await purchaseForToken(token);
  return p ? purchaseView(p, now) : null;
}

export async function linkSlots(
  token: string,
  purchaseItemId: string,
  from: string,
  to: string,
  now: Date = new Date(),
): Promise<{ purchaseItemId: string; lastDate: string | null; days: PublicDaySlots[] } | null> {
  const p = await purchaseForToken(token);
  if (!p) return null;
  const item = p.items.find((i) => i.id === purchaseItemId);
  if (!item) return null;
  if (p.status !== PURCHASE_STATUS.ACTIVE) return { purchaseItemId, lastDate: null, days: [] };
  const m = await usableMapping(p, item.mappingId);
  if (!m) return { purchaseItemId, lastDate: null, days: [] };
  const { lastDate } = await lastDateFor(p, now);
  const days = await packageSlotsForRange(
    { doctorId: Number(p.doctorId), clinicId: Number(p.clinicId), serviceId: Number(m.serviceId), durationMinutes: item.durationMinutes },
    { from, to, lastDate },
    now,
  );
  return { purchaseItemId, lastDate, days };
}

export async function scheduleFromLink(
  token: string,
  input: LinkSessionInput,
  now: Date = new Date(),
): Promise<PurchaseView> {
  const p = await purchaseForToken(token);
  if (!p) throw PURCHASE_NOT_FOUND;
  if (p.status !== PURCHASE_STATUS.ACTIVE) throw NOT_ACTIVE;
  const item = p.items.find((i) => i.id === input.purchaseItemId);
  if (!item) {
    throw { _tag: 'validation', errors: { purchaseItemId: ['Layanan ini bukan bagian dari paket Anda'] } } satisfies PackageError;
  }
  const m = await usableMapping(p, item.mappingId);
  if (!m) {
    throw {
      _tag: 'unprocessable',
      code: 'service_unavailable',
      message: 'Layanan ini sedang tidak tersedia. Hubungi klinik.',
    } satisfies PackageError;
  }
  // Pemeriksaan awal yang murah. Penentu sebenarnya adalah recordSession yang berkunci.
  const used = item.sessions.filter((s) => s.status !== SESSION_QUOTA_STATUS.RETURNED).length;
  if (used >= item.quantity) throw QUOTA;

  const { tz, lastDate } = await lastDateFor(p, now);
  const start = hhmmss(input.startTime);
  const at = { purchaseItemId: item.id, date: input.date, startTime: start.slice(0, 5) };
  const verdict = await checkPackageSlot(
    { doctorId: Number(p.doctorId), clinicId: Number(p.clinicId), serviceId: Number(m.serviceId), durationMinutes: item.durationMinutes },
    { date: input.date, startTime: start, lastDate, timeZone: tz },
    now,
  );
  if (verdict !== 'ok') throw slotProblem(verdict, at);

  const order = await findPaidOrderForPurchase(p.id);
  if (!order) throw NOT_ACTIVE;

  let created: { id: number };
  try {
    created = await createAppointment({
      clinicId: Number(p.clinicId),
      doctorId: Number(p.doctorId),
      patientId: Number(p.patientId),
      startDate: input.date,
      startTime: start,
      endDate: input.date,
      endTime: plusMinutes(start, item.durationMinutes),
      serviceIds: [Number(m.serviceId)],
    });
  } catch (err) {
    if (isWpSlotTaken(err)) throw slotProblem('taken', at);
    throw err;
  }

  // recordSession bisa melempar (deadlock DB, appointmentId ganda) atau menolak. Dalam kedua
  // kasus janji yang baru dibuat plugin harus dilepas, supaya tidak ada janji hidup tanpa baris kuota.
  let rec: Awaited<ReturnType<typeof recordSession>>;
  try {
    rec = await recordSession({
      purchaseItemId: item.id,
      appointmentId: created.id,
      origin: 'link',
      openStatuses: [PURCHASE_STATUS.ACTIVE],
    });
  } catch (err) {
    try {
      await cancelPackageAppointment(created.id, null, now);
    } catch {
      // galat asli lebih penting; rekonsiliasi per jam menangkap janji tanpa baris kuota
    }
    throw err;
  }
  if (!rec.ok) {
    // Tab lain mengambil kuota terakhir di antara pemeriksaan dan transaksi: lepas janji ini.
    await cancelPackageAppointment(created.id, null, now);
    throw (rec as { reason: string }).reason === 'quota_exhausted' ? QUOTA : NOT_ACTIVE;
  }

  const row = await findSessionById(created.id);
  if (row) await confirmPackageAppointment(row, order, now);
  return freshView(p, now);
}

export async function cancelFromLink(token: string, appointmentId: number, now: Date = new Date()): Promise<PurchaseView> {
  const p = await purchaseForToken(token);
  if (!p) throw PURCHASE_NOT_FOUND;
  const session = p.items.flatMap((i) => i.sessions).find((s) => Number(s.appointmentId) === appointmentId);
  if (!session || session.status !== SESSION_QUOTA_STATUS.SCHEDULED) {
    throw { _tag: 'not_found', code: 'session_not_found', message: 'Sesi tidak ditemukan' } satisfies PackageError;
  }
  const row = await findSessionById(appointmentId);
  if (!row || (row.status !== SESSION_STATUS.PENDING && row.status !== SESSION_STATUS.BOOKED)) throw NOT_CANCELLABLE;
  if (row.status === SESSION_STATUS.PENDING && isBeingConfirmed(row.status, await findApproval(appointmentId))) {
    throw NOT_CANCELLABLE;
  }
  if (!row.slotDate || !row.startTime || !isBeforeCancelCutoff(row.slotDate, row.startTime, now, row.timezone || DEFAULT_TIMEZONE)) {
    throw PAST_CUTOFF;
  }

  await cancelPackageAppointment(appointmentId, null, now);
  await settlePackageSession(appointmentId, 'cancelled', now);
  return freshView(p, now);
}
