// src/services/packages/staff-sessions.service.ts
/**
 * Janji Manual dari kuota paket (spec 2026-12-18 keputusan 4, §2). Staf menjadwalkan sesi untuk klien:
 * langsung BOOKED, tanpa pembayaran dan tanpa persetujuan psikolog, dan sesinya dicatat origin 'staff'.
 * Urutannya sama dengan tautan (link.service): janji dibuat lewat plugin, kuota dicatat dalam transaksi
 * berkunci (recordSession, FOR UPDATE), lalu janji di-BOOKED dengan data pembayaran order paket. Kalau
 * recordSession menolak atau gagal, janjinya dibatalkan lagi. Janji yang dibatalkan orang lain sebelum
 * sempat di-BOOKED tidak pernah dilaporkan terjadwal.
 */
import type { Actor } from '@/lib/auth';
import { logging } from '@/lib/logging';
import { isWpSlotTaken } from '@/lib/wp-endpoint';
import {
  PURCHASE_STATUS,
  SESSION_QUOTA_STATUS,
  findPaidOrderForPurchase,
  findPurchase,
  recordSession,
  returnRefundedSession,
} from '@/repositories/package-purchases.repo';
import { createAppointment } from '@/repositories/wp/appointments.write';
import { SESSION_STATUS, findSessionById, listSessionsByIds } from '@/repositories/wp/sessions.repo';
import type { PublicDaySlots } from '@/services/public/public-catalog.service';
import type { ServiceScope } from '@/services/service-catalog/scope';
import { bookStaffPackageAppointment, cancelPackageAppointment } from './appointments';
import type { PackageError } from './errors';
import { lastDateFor, usableMapping } from './link.service';
import { settlePackageSession } from './session-hooks';
import { checkStaffPackageSlot, hhmmss, packageSlotsForRange, plusMinutes, slotProblem, type StaffSlotVerdict } from './slots';
import { NOT_ACTIVE, loadInScope } from './staff.service';
import type { StaffSessionInput } from './staff-validation';

const QUOTA: PackageError = { _tag: 'conflict', code: 'quota_exhausted', message: 'Kuota sesi untuk layanan ini sudah habis.' };
const SERVICE_UNAVAILABLE: PackageError = {
  _tag: 'unprocessable',
  code: 'service_unavailable',
  message: 'Layanan ini sedang tidak tersedia, jadi belum bisa dijadwalkan dari paket.',
};
const ITEM_NOT_FOUND: PackageError = { _tag: 'not_found', code: 'item_not_found', message: 'Layanan ini bukan bagian dari paket tersebut' };
const ITEM_INVALID: PackageError = { _tag: 'validation', errors: { purchaseItemId: ['Layanan ini bukan bagian dari paket tersebut'] } };

const CANCELLED_MEANWHILE: PackageError = {
  _tag: 'conflict',
  code: 'upstream_write_rejected',
  message: 'Janji ini dibatalkan sebelum sempat dikonfirmasi. Muat ulang rincian paket, lalu jadwalkan lagi bila perlu.',
};

const STATUS_UNKNOWN: PackageError = {
  _tag: 'conflict',
  code: 'upstream_write_rejected',
  message: 'Status janji ini berubah saat dijadwalkan. Muat ulang rincian paket sebelum mencoba lagi.',
};

export const STAFF_SCHEDULED_ACTION = 'package_session.staff_scheduled';

function staffSlotProblem(verdict: Exclude<StaffSlotVerdict, 'ok'>, at: Record<string, string>): PackageError {
  if (verdict === 'past') {
    return { _tag: 'unprocessable', code: 'slot_in_past', message: 'Jam ini sudah lewat. Pilih jam yang akan datang.', extra: at };
  }
  if (verdict === 'crosses_midnight') {
    return { _tag: 'unprocessable', code: 'crosses_midnight', message: 'Sesi tidak boleh melewati tengah malam.', extra: at };
  }
  return slotProblem(verdict, at);
}

/** Janji yang dibuat plugin tetapi tidak tercatat di kuota harus dilepas; rekonsiliasi tidak menemukannya. */
async function releaseOrphan(appointmentId: number, purchaseId: string, now: Date): Promise<void> {
  try {
    await cancelPackageAppointment(appointmentId, null, now);
  } catch (err) {
    await logging.error('package: janji yatim (tanpa baris kuota) gagal dibatalkan, perlu dibersihkan manual', err, {
      resource: 'session',
      resourceId: String(appointmentId),
      metadata: { appointmentId, purchaseId },
    });
  }
}

/**
 * Janjinya sudah bukan PENDING saat hendak di-BOOKED: dibatalkan (null = tidak bisa dipastikan), atau
 * masih hidup karena sudah di-check-in/check-out.
 */
async function cancelledBeforeBooked(appointmentId: number, purchaseId: string): Promise<boolean | null> {
  try {
    const row = await findSessionById(appointmentId);
    return row ? row.status === SESSION_STATUS.CANCELLED : null;
  } catch (err) {
    await logging.error('package: membaca janji yang gagal di-BOOKED gagal', err, {
      resource: 'package_purchase',
      resourceId: purchaseId,
      metadata: { appointmentId },
    });
    return null;
  }
}

/**
 * Kuota sesi yang janjinya dibatalkan sebelum sempat di-BOOKED kembali sekarang juga, supaya kiriman
 * ulang tidak mendapat quota_exhausted. Tidak melempar: rekonsiliasi per jam menyusul.
 */
async function returnUnbookedSession(appointmentId: number, quotaSessionId: string, purchaseId: string, now: Date): Promise<void> {
  try {
    // null: jalur batal lain sudah menyelesaikannya, mungkin sebagai consumed (di dalam 24 jam).
    if ((await settlePackageSession(appointmentId, 'cancelled_unbooked', now)) === null) await returnRefundedSession(quotaSessionId, now);
  } catch (err) {
    await logging.error('package: mengembalikan kuota Janji Manual yang dibatalkan gagal; menunggu rekonsiliasi', err, {
      resource: 'package_purchase',
      resourceId: purchaseId,
      metadata: { appointmentId },
    });
  }
}

export async function staffSlots(
  id: string,
  scope: ServiceScope,
  purchaseItemId: string,
  from: string,
  to: string,
  now: Date = new Date(),
): Promise<{ purchaseItemId: string; lastDate: string | null; days: PublicDaySlots[] }> {
  const p = await loadInScope(id, scope);
  const item = p.items.find((i) => i.id === purchaseItemId);
  if (!item) throw ITEM_NOT_FOUND;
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

export async function scheduleByStaff(
  id: string,
  scope: ServiceScope,
  actor: Actor,
  input: StaffSessionInput,
  now: Date = new Date(),
): Promise<{ appointmentId: number }> {
  const p = await loadInScope(id, scope);
  if (p.status !== PURCHASE_STATUS.ACTIVE) throw NOT_ACTIVE;
  const item = p.items.find((i) => i.id === input.purchaseItemId);
  if (!item) throw ITEM_INVALID;
  const m = await usableMapping(p, item.mappingId);
  if (!m) throw SERVICE_UNAVAILABLE;
  // Pemeriksaan awal yang murah; penentu sebenarnya recordSession yang berkunci.
  if (item.sessions.filter((s) => s.status !== SESSION_QUOTA_STATUS.RETURNED).length >= item.quantity) throw QUOTA;

  const { tz, lastDate } = await lastDateFor(p, now);
  const start = hhmmss(input.startTime);
  const at = { purchaseItemId: item.id, date: input.date, startTime: start.slice(0, 5) };
  const target = {
    doctorId: Number(p.doctorId),
    clinicId: Number(p.clinicId),
    serviceId: Number(m.serviceId),
    durationMinutes: item.durationMinutes,
  };
  const verdict = await checkStaffPackageSlot(
    target,
    { date: input.date, startTime: start, lastDate, timeZone: tz, outsideSchedule: input.outsideSchedule },
    now,
  );
  if (verdict !== 'ok') throw staffSlotProblem(verdict, at);

  const order = await findPaidOrderForPurchase(p.id);
  if (!order) throw NOT_ACTIVE;

  let created: { id: number };
  try {
    created = await createAppointment({
      clinicId: target.clinicId,
      doctorId: target.doctorId,
      patientId: Number(p.patientId),
      startDate: input.date,
      startTime: start,
      endDate: input.date,
      endTime: plusMinutes(start, item.durationMinutes),
      serviceIds: [target.serviceId],
      // Catatan Janji Manual → description janji, seperti public-booking.service (spec §5b).
      description: input.notes,
    });
  } catch (err) {
    if (isWpSlotTaken(err)) throw slotProblem('taken', at);
    throw err;
  }

  let rec: Awaited<ReturnType<typeof recordSession>>;
  try {
    rec = await recordSession({ purchaseItemId: item.id, appointmentId: created.id, origin: 'staff', openStatuses: [PURCHASE_STATUS.ACTIVE] });
  } catch (err) {
    await releaseOrphan(created.id, p.id, now);
    throw err;
  }
  if (!rec.ok) {
    // Staf lain mengambil kuota terakhir, atau admin membatalkan pembelian di antara pemeriksaan dan kunci (§6).
    await releaseOrphan(created.id, p.id, now);
    throw (rec as { reason: string }).reason === 'quota_exhausted' ? QUOTA : NOT_ACTIVE;
  }

  // Kuota sudah tercatat: mulai dari sini galat teknis tidak boleh dilempar (500 mengundang kiriman
  // ulang). Janji PENDING yang tertinggal pada pembelian active di-BOOKED rekonsiliasi per jam.
  let outcome: 'booked' | 'skipped' | 'failed' = 'failed';
  try {
    outcome = await bookStaffPackageAppointment(created.id, order, { role: actor.role, userId: actor.id });
  } catch (err) {
    await logging.error('package: Janji Manual dari kuota tercatat tetapi gagal di-BOOKED; menunggu rekonsiliasi', err, {
      resource: 'package_purchase',
      resourceId: p.id,
      metadata: { appointmentId: created.id },
    });
  }
  await logging.audit(STAFF_SCHEDULED_ACTION, {
    userId: actor.id,
    resource: 'package_purchase',
    resourceId: p.id,
    action: STAFF_SCHEDULED_ACTION,
    metadata: {
      appointmentId: created.id,
      purchaseItemId: item.id,
      date: input.date,
      startTime: at.startTime,
      outsideSchedule: input.outsideSchedule,
      outcome,
    },
  });

  let status: string = PURCHASE_STATUS.ACTIVE;
  try {
    status = (await findPurchase(p.id))?.status ?? status;
  } catch (err) {
    await logging.error('package: membaca ulang pembelian setelah Janji Manual gagal', err, {
      resource: 'package_purchase',
      resourceId: p.id,
      metadata: { appointmentId: created.id },
    });
  }
  // Admin membatalkan pembelian setelah sesi ini tercatat: pembatalan itu juga melepas sesi ini.
  if (status === PURCHASE_STATUS.CANCELLED) throw NOT_ACTIVE;
  if (outcome === 'skipped') {
    const cancelled = await cancelledBeforeBooked(created.id, p.id);
    if (cancelled === null) throw STATUS_UNKNOWN;
    if (cancelled) {
      await returnUnbookedSession(created.id, rec.session.id, p.id, now);
      throw status === PURCHASE_STATUS.ACTIVE ? CANCELLED_MEANWHILE : NOT_ACTIVE;
    }
  }
  return { appointmentId: created.id };
}

/** Janji staf yang sudah tertulis untuk item, tanggal, dan jam ini (pengambilalihan Idempotency-Key basi). */
export async function findStaffSessionAt(
  purchaseId: string,
  purchaseItemId: string,
  date: string,
  startTime: string,
): Promise<number | null> {
  const p = await findPurchase(purchaseId);
  const item = p?.items.find((i) => i.id === purchaseItemId);
  const staffSessions = item?.sessions.filter((s) => s.origin === 'staff' && s.status !== SESSION_QUOTA_STATUS.RETURNED) ?? [];
  if (staffSessions.length === 0) return null;
  const hhmm = hhmmss(startTime).slice(0, 5);
  const hit = (await listSessionsByIds(staffSessions.map((s) => Number(s.appointmentId)))).find(
    (r) => r.slotDate === date && r.startTime?.slice(0, 5) === hhmm && r.status !== SESSION_STATUS.CANCELLED,
  );
  return hit ? hit.id : null;
}
