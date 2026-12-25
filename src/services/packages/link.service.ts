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
import { logging } from '@/lib/logging';
import { DEFAULT_TIMEZONE } from '@/lib/time';
import { signAppointmentToken } from '@/lib/public/appointment-token';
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
import { findApproval, findWpUserContact } from '@/services/approval/store';
import type { PublicDaySlots } from '@/services/public/public-catalog.service';
import { pushCancelled } from '@/services/push/events';
import { cancelPackageAppointment, confirmPackageAppointment } from './appointments';
import type { PackageError } from './errors';
import { PACKAGE_CANCEL_CUTOFF_MINUTES, isBeforeCancelCutoff, lastSchedulableDate, purchaseLastValidDate } from './policy';
import { settlePackageSession } from './session-hooks';
import { checkPackageSlot, hhmmss, packageSlotsForRange, plusMinutes, slotProblem } from './slots';
import type { LinkSessionInput } from './public-validation';
import { mappingUsable } from './staff-view';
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

/**
 * Respons penjadwalan lewat tautan: tampilan pembelian, plus data janji yang baru dibuat HANYA bila server
 * FE memintanya (header X-Praktiqu-Register, spec 2026-12-18 §5b) untuk menerbitkan nomor register. FE
 * lama meneruskan seluruh `data` ke peramban, jadi tanpa permintaan itu nama, email, dan token tidak keluar.
 */
export type LinkScheduled = PurchaseView & {
  appointmentId?: number;
  appointmentToken?: string;
  client?: { name: string; email: string };
};

/** Nama dan email pasien pembelian. Tidak pernah melempar: sesinya sudah tercatat saat ini dipanggil. */
async function clientOf(p: PurchaseRow): Promise<{ name: string; email: string }> {
  try {
    const c = await findWpUserContact(Number(p.patientId));
    return { name: c?.name ?? '', email: c?.email ?? '' };
  } catch (err) {
    await logging.warn('package: kontak klien tidak terbaca untuk respons tautan', {
      resource: 'package_purchase',
      resourceId: p.id,
      metadata: { error: err instanceof Error ? err.message : String(err) },
    });
    return { name: '', email: '' };
  }
}

export async function purchaseForToken(token: string): Promise<PurchaseRow | null> {
  if (!SCHEDULE_TOKEN_RE.test(token)) return null;
  const p = await findPurchaseByTokenHash(hashScheduleToken(token));
  if (!p || p.status === PURCHASE_STATUS.CANCELLED || p.status === PURCHASE_STATUS.PENDING_PAYMENT) return null;
  return p;
}

export async function lastDateFor(purchase: PurchaseRow, now: Date): Promise<{ tz: string; lastDate: string }> {
  const doctor = await findDoctorById(purchase.doctorId);
  const tz = doctor?.timezone || DEFAULT_TIMEZONE;
  return { tz, lastDate: lastSchedulableDate(now, purchaseLastValidDate(purchase.expiresAt, tz), tz) };
}

export async function usableMapping(purchase: PurchaseRow, mappingId: bigint): Promise<ClinicServiceRow | null> {
  const m = (await findMappingsByIds([mappingId])).find((x) => x.id === mappingId);
  return mappingUsable(m, purchase) ? m : null;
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
  opts: { register?: boolean } = {},
): Promise<LinkScheduled> {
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
    } catch (cancelErr) {
      // Galat asli yang dilempar. Rekonsiliasi per jam TIDAK menangkap janji tanpa baris kuota
      // (ia hanya berjalan dari baris kuota), jadi janji yatim ini harus terlihat di log.
      await logging.error('package: janji yatim (tanpa baris kuota) gagal dibatalkan, perlu dibersihkan manual', cancelErr, {
        resource: 'session',
        resourceId: String(created.id),
        metadata: { appointmentId: created.id, purchaseId: p.id },
      });
    }
    throw err;
  }
  if (!rec.ok) {
    // Tab lain mengambil kuota terakhir di antara pemeriksaan dan transaksi: lepas janji ini.
    // Gagal melepas tidak boleh mengubah 409 jadi 500. Rekonsiliasi per jam tidak menangkap janji tanpa
    // baris kuota, jadi kegagalannya dicatat (level error, dengan id janji) untuk dibersihkan manual.
    try {
      await cancelPackageAppointment(created.id, null, now);
    } catch (err) {
      await logging.error('package: melepas janji setelah kuota habis gagal; janji yatim perlu dibersihkan manual', err, {
        resource: 'session',
        resourceId: String(created.id),
        metadata: { appointmentId: created.id, purchaseId: p.id },
      });
    }
    throw (rec as { reason: string }).reason === 'quota_exhausted' ? QUOTA : NOT_ACTIVE;
  }

  // Sesi sudah tercatat dan menghabiskan kuota: mulai dari sini galat tidak boleh dilempar,
  // karena 500 mengundang klien mengulang dan menghabiskan kuota lagi. Janji PENDING yang
  // tertinggal pada pembelian aktif dikonfirmasi ulang oleh rekonsiliasi per jam (Task 11).
  try {
    const row = await findSessionById(created.id);
    if (row) await confirmPackageAppointment(row, order, now);
    else {
      await logging.warn('package: janji baru tidak terbaca saat konfirmasi; menunggu rekonsiliasi', {
        resource: 'package_purchase',
        resourceId: p.id,
        metadata: { appointmentId: created.id },
      });
    }
  } catch (err) {
    await logging.error('package: konfirmasi sesi tautan gagal; menunggu rekonsiliasi', err, {
      resource: 'package_purchase',
      resourceId: p.id,
      metadata: { appointmentId: created.id },
    });
  }

  // Token janji temu yang sama dengan booking publik dan klien pembelian: server FE menerbitkan nomor register darinya.
  const register = opts.register
    ? { appointmentId: created.id, appointmentToken: signAppointmentToken(created.id), client: await clientOf(p) }
    : {};
  let cancelledMeanwhile = false;
  try {
    const fresh = (await findPurchase(p.id)) ?? p;
    cancelledMeanwhile = fresh.status === PURCHASE_STATUS.CANCELLED;
    if (!cancelledMeanwhile) return { ...(await purchaseView(fresh, now)), ...register };
  } catch (err) {
    await logging.error('package: membangun tampilan setelah menjadwalkan gagal', err, {
      resource: 'package_purchase',
      resourceId: p.id,
      metadata: { appointmentId: created.id },
    });
  }
  // Admin membatalkan pembelian setelah sesi ini tercatat: pembatalan itu juga melepas sesi ini, jadi
  // klien tidak boleh diberi tahu "terjadwal".
  if (cancelledMeanwhile) throw NOT_ACTIVE;
  return { ...scheduledFallbackView(p, item, created.id, input.date, start.slice(0, 5), now), ...register };
}

/** Jawaban sukses minimal bila tampilan penuh tidak bisa dibangun: sesi baru sudah tercatat. */
function scheduledFallbackView(
  p: PurchaseRow,
  item: PurchaseRow['items'][number],
  appointmentId: number,
  date: string,
  startTime: string,
  now: Date,
): PurchaseView {
  const left = item.quantity - item.sessions.filter((s) => s.status !== SESSION_QUOTA_STATUS.RETURNED).length - 1;
  return {
    id: p.id,
    status: 'active',
    packageName: p.packageName,
    professionalName: '',
    professionalId: Number(p.doctorId),
    clinicId: Number(p.clinicId),
    currency: p.currency === 'USD' ? 'USD' : 'IDR',
    price: p.price,
    priceUsd: p.priceUsd ? p.priceUsd.toString() : null,
    validityDays: p.validityDays,
    purchasedAt: p.purchasedAt ? p.purchasedAt.toISOString() : null,
    expiresAt: p.expiresAt ? p.expiresAt.toISOString() : null,
    lastDate: null,
    canSchedule: false,
    cancelCutoffHours: PACKAGE_CANCEL_CUTOFF_MINUTES / 60,
    items: p.items.map((i) => ({
      id: i.id,
      serviceName: '',
      durationMinutes: i.durationMinutes,
      quantity: i.quantity,
      remaining: i.id === item.id ? Math.max(0, left) : Math.max(0, i.quantity - i.sessions.filter((s) => s.status !== SESSION_QUOTA_STATUS.RETURNED).length),
      available: true,
    })),
    sessions: [
      {
        appointmentId,
        purchaseItemId: item.id,
        serviceName: '',
        date,
        startTime,
        status: SESSION_QUOTA_STATUS.SCHEDULED,
        appointmentStatus: null,
        approval: null,
        cancellable: false,
      },
    ],
  };
}

export async function cancelFromLink(token: string, appointmentId: number, now: Date = new Date()): Promise<PurchaseView> {
  const p = await purchaseForToken(token);
  if (!p) throw PURCHASE_NOT_FOUND;
  // expired/completed: tidak ada sesi masa depan di sana; aturannya dirapikan (spec 2026-12-18 §5.4).
  if (p.status !== PURCHASE_STATUS.ACTIVE) throw NOT_ACTIVE;
  const session = p.items.flatMap((i) => i.sessions).find((s) => Number(s.appointmentId) === appointmentId);
  if (!session || session.status !== SESSION_QUOTA_STATUS.SCHEDULED) {
    throw { _tag: 'not_found', code: 'session_not_found', message: 'Sesi tidak ditemukan' } satisfies PackageError;
  }
  const row = await findSessionById(appointmentId);
  if (!row || (row.status !== SESSION_STATUS.PENDING && row.status !== SESSION_STATUS.BOOKED)) throw NOT_CANCELLABLE;
  const approval = row.status === SESSION_STATUS.PENDING ? await findApproval(appointmentId) : null;
  if (isBeingConfirmed(row.status, approval)) throw NOT_CANCELLABLE;
  if (!row.slotDate || !row.startTime || !isBeforeCancelCutoff(row.slotDate, row.startTime, now, row.timezone || DEFAULT_TIMEZONE)) {
    throw PAST_CUTOFF;
  }

  await cancelPackageAppointment(appointmentId, null, now);
  // Tanpa refund: uangnya melekat pada pembeliannya. Sesi yang konfirmasinya belum pernah sampai batal
  // diam-diam, karena psikolog dan kliniknya belum mendengarnya.
  if (row.status === SESSION_STATUS.BOOKED || approval) void pushCancelled([{ row, refundOwed: false }], { role: 'CLIENT' });
  await settlePackageSession(appointmentId, 'cancelled', now);
  return freshView(p, now);
}
