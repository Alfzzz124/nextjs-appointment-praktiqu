// src/services/packages/staff.service.ts
/**
 * Menu "Paket Klien" (spec 2026-12-18 §2): daftar dan rincian pembelian untuk staf. Task berikutnya
 * menambah kirim ulang tautan, tandai refund selesai, dan kuota klien untuk Janji Manual.
 *
 * Cakupan sama dengan layanan (readScopeFor): super semua, admin dan resepsionis kliniknya, psikolog
 * miliknya, pemilik klinik lewat OWNER_ROUTES. Di luar cakupan dijawab sama dengan "tidak ada" (404).
 */
import type { Actor } from '@/lib/auth';
import { logging } from '@/lib/logging';
import {
  PURCHASE_REFUND_STATUS,
  PURCHASE_STATUS,
  SESSION_QUOTA_STATUS,
  findPurchase,
  listActivePurchasesForPatient,
  listPurchaseAuditTimes,
  listPurchasesForStaff,
  markPurchaseRefundDone,
  type PurchaseRow,
} from '@/repositories/package-purchases.repo';
import { findWpUserContact } from '@/services/approval/store';
import { resolveKcActor } from '@/services/billing/kc-actor';
import { deliverPackageConfirmation } from './paid.service';
import { findPatientIdsMatching } from '@/repositories/wp/patients.repo';
import type { ServiceScope } from '@/services/service-catalog/scope';
import { ConfirmationEmailFailedError, PurchaseViewFailedError, ResendRateLimitedError, type PackageError } from './errors';
import { inScope } from './service';
import { professionalNameOf } from '@/lib/professional-name';
import { DEFAULT_TIMEZONE } from '@/lib/time';
import { findDoctorById, type WpDoctor } from '@/repositories/wp/doctors.repo';
import { findMappingsByIds } from '@/repositories/wp/services.repo';
import { localDate } from '@/services/booking/booking-policy';
import { lastSchedulableDate, purchaseLastValidDate } from './policy';
import { mappingUsable, staffDetail, staffRows, type StaffPurchaseDetail, type StaffPurchaseRow } from './staff-view';
import type { StaffPurchaseListQuery } from './staff-validation';

export const PURCHASE_NOT_FOUND: PackageError = {
  _tag: 'not_found',
  code: 'purchase_not_found',
  message: 'Pembelian paket tidak ditemukan',
};
export const NOT_ACTIVE: PackageError = { _tag: 'conflict', code: 'purchase_not_active', message: 'Paket ini tidak aktif.' };

/** Batas hasil pencarian klien yang dipakai menyaring daftar. */
const SEARCH_PATIENT_LIMIT = 500;

export type StaffPurchasePage = {
  data: StaffPurchaseRow[];
  pagination: { currentPage: number; totalPages: number; totalItems: number; itemsPerPage: number };
};

export async function loadInScope(id: string, scope: ServiceScope): Promise<PurchaseRow> {
  if (scope.empty) throw PURCHASE_NOT_FOUND;
  const p = await findPurchase(id);
  if (!p || !inScope(p, scope)) throw PURCHASE_NOT_FOUND;
  return p;
}

export async function listStaffPurchases(query: StaffPurchaseListQuery, scope: ServiceScope): Promise<StaffPurchasePage> {
  const page = (totalItems: number, data: StaffPurchaseRow[]): StaffPurchasePage => ({
    data,
    pagination: {
      currentPage: query.page,
      totalPages: Math.ceil(totalItems / query.perPage),
      totalItems,
      itemsPerPage: query.perPage,
    },
  });
  if (scope.empty) return page(0, []);

  let patientIds: bigint[] | undefined;
  if (query.q !== undefined) {
    patientIds = await findPatientIdsMatching(query.q, SEARCH_PATIENT_LIMIT);
    if (patientIds.length === 0) return page(0, []);
  }
  if (query.patientId !== undefined) {
    const wanted = BigInt(query.patientId);
    patientIds = patientIds === undefined ? [wanted] : patientIds.filter((id) => id === wanted);
    if (patientIds.length === 0) return page(0, []);
  }

  // Cakupan menang atas query string, seperti listPackages: admin klinik yang meminta klinik lain mendapat kliniknya.
  const { rows, total } = await listPurchasesForStaff({
    clinicId: scope.clinicId ?? undefined,
    doctorId: scope.doctorId ?? (query.doctorId !== undefined ? BigInt(query.doctorId) : undefined),
    status: query.status,
    refundStatus: query.refund === 'needed' ? PURCHASE_REFUND_STATUS.NEEDED : undefined,
    patientIds,
    skip: (query.page - 1) * query.perPage,
    take: query.perPage,
  });
  return page(total, await staffRows(rows));
}

export async function getStaffPurchase(id: string, scope: ServiceScope, now: Date = new Date()): Promise<StaffPurchaseDetail> {
  return staffDetail(await loadInScope(id, scope), now);
}

/* ------------------------------------------------------------------ */
/* Kirim ulang tautan                                                  */
/* ------------------------------------------------------------------ */

/** Paling banyak 3 kali per pembelian per jam (spec 2026-12-18 §2). */
export const RESEND_LIMIT_PER_HOUR = 3;
export const LINK_RESENT_ACTION = 'package_purchase.link_resent';
const HOUR_MS = 3_600_000;
const NO_EMAIL: PackageError = {
  _tag: 'unprocessable',
  code: 'client_has_no_email',
  message: 'Klien ini tidak punya email, jadi tautan tidak bisa dikirim.',
};

/**
 * Kirim ulang email konfirmasi paket dengan TAUTAN YANG SAMA (keputusan 1 spec fase 3: tautan tidak
 * bisa dicabut; tautan yang bocor hanya bisa dimatikan dengan membatalkan pembeliannya). Hanya untuk
 * pembelian active. Semua peran staf dalam cakupan boleh.
 */
export async function resendPurchaseLink(
  id: string,
  scope: ServiceScope,
  actor: Actor,
  now: Date = new Date(),
): Promise<{ sentTo: string }> {
  const p = await loadInScope(id, scope);
  if (p.status !== PURCHASE_STATUS.ACTIVE) throw NOT_ACTIVE;

  const recent = await listPurchaseAuditTimes(LINK_RESENT_ACTION, p.id, new Date(now.getTime() - HOUR_MS));
  if (recent.length >= RESEND_LIMIT_PER_HOUR) {
    // Boleh lagi saat kiriman yang membuat jumlahnya mencapai batas keluar dari jendela satu jam.
    const oldest = recent[recent.length - RESEND_LIMIT_PER_HOUR];
    throw new ResendRateLimitedError(Math.max(1, Math.ceil((oldest.getTime() + HOUR_MS - now.getTime()) / 1000)));
  }

  const contact = await findWpUserContact(Number(p.patientId));
  if (!contact) throw NO_EMAIL;
  const outcome = await deliverPackageConfirmation(p.id, now);
  if (outcome === 'no_email') throw NO_EMAIL;
  if (outcome !== 'sent') throw new ConfirmationEmailFailedError();

  await logging.audit(LINK_RESENT_ACTION, {
    userId: actor.id,
    resource: 'package_purchase',
    resourceId: p.id,
    action: LINK_RESENT_ACTION,
    metadata: { to: contact.email },
  });
  return { sentTo: contact.email };
}

/* ------------------------------------------------------------------ */
/* Tandai refund selesai                                               */
/* ------------------------------------------------------------------ */

export const REFUND_DONE_ACTION = 'package_purchase.refund_done';
const REFUND_NOT_NEEDED: PackageError = {
  _tag: 'conflict',
  code: 'refund_not_needed',
  message: 'Tidak ada refund yang perlu ditandai untuk pembelian ini.',
};

/**
 * Admin menandai refund pembelian sudah diproses manual (spec 2026-12-18 §2). Peran (admin klinik,
 * super admin) diperiksa rute dengan canWrite; penutupnya dicatat sebagai wp user id.
 */
export async function markPurchaseRefunded(
  id: string,
  scope: ServiceScope,
  actor: Actor,
  note: string | null,
  now: Date = new Date(),
): Promise<StaffPurchaseDetail> {
  const p = await loadInScope(id, scope);
  if (p.refundStatus !== PURCHASE_REFUND_STATUS.NEEDED) throw REFUND_NOT_NEEDED;
  const { wpUserId } = await resolveKcActor(actor);
  if (!(await markPurchaseRefundDone(p.id, wpUserId, note, now))) throw REFUND_NOT_NEEDED;
  await logging.audit(REFUND_DONE_ACTION, {
    userId: actor.id,
    resource: 'package_purchase',
    resourceId: p.id,
    action: REFUND_DONE_ACTION,
    metadata: { refundAmount: p.refundAmount ? p.refundAmount.toFixed(2) : null, currency: p.currency, note },
  });
  // Tandanya sudah tersimpan: gagal membaca ulang tidak boleh jadi 500 yang mengundang admin mengulang.
  try {
    return await staffDetail((await findPurchase(p.id)) ?? p, now);
  } catch (err) {
    await logging.error('package: rincian pembelian yang refundnya baru ditandai gagal dibangun', err, {
      resource: 'package_purchase',
      resourceId: p.id,
    });
    throw new PurchaseViewFailedError(
      'Refund SUDAH ditandai selesai, tetapi rinciannya gagal dimuat. Muat ulang halaman ini; refund tidak perlu ditandai lagi.',
    );
  }
}

/* ------------------------------------------------------------------ */
/* Kuota klien untuk Janji Manual                                      */
/* ------------------------------------------------------------------ */

export type QuotaItem = {
  purchaseItemId: string;
  mappingId: number;
  serviceId: number;
  serviceName: string;
  durationMinutes: number;
  quantity: number;
  remaining: number;
};

export type QuotaPurchase = {
  purchaseId: string;
  packageName: string;
  professional: { id: number; name: string };
  clinicId: number;
  expiresAt: string | null;
  lastDate: string;
  items: QuotaItem[];
};

/**
 * Pembelian active klien dalam cakupan staf yang masih bisa dijadwalkan: lastDate ≥ hari ini dan
 * minimal satu item tersedia dengan sisa > 0 (spec 2026-12-18 §2). Kedaluwarsa paling dulu di atas,
 * tanpa batas di akhir (§6). Daftar kosong = Janji Manual tanpa pilihan "Pakai kuota paket".
 */
export async function packageQuotaForClient(patientId: number, scope: ServiceScope, now: Date = new Date()): Promise<QuotaPurchase[]> {
  if (scope.empty) return [];
  const rows = await listActivePurchasesForPatient(BigInt(patientId), {
    clinicId: scope.clinicId ?? undefined,
    doctorId: scope.doctorId ?? undefined,
  });
  if (rows.length === 0) return [];

  const mappingIds = [...new Set(rows.flatMap((p) => p.items.map((i) => i.mappingId.toString())))].map((s) => BigInt(s));
  const mappings = new Map((await findMappingsByIds(mappingIds)).map((m) => [m.id.toString(), m] as const));
  const doctors = new Map<string, WpDoctor | null>();
  for (const id of [...new Set(rows.map((p) => p.doctorId.toString()))]) doctors.set(id, await findDoctorById(BigInt(id)));

  const out: QuotaPurchase[] = [];
  for (const p of rows) {
    const doctor = doctors.get(p.doctorId.toString()) ?? null;
    const tz = doctor?.timezone || DEFAULT_TIMEZONE;
    const lastDate = lastSchedulableDate(now, purchaseLastValidDate(p.expiresAt, tz), tz);
    if (lastDate < localDate(now, tz)) continue;
    const items = p.items.flatMap((i): QuotaItem[] => {
      const m = mappings.get(i.mappingId.toString());
      const remaining = i.quantity - i.sessions.filter((s) => s.status !== SESSION_QUOTA_STATUS.RETURNED).length;
      if (remaining <= 0 || !mappingUsable(m, p)) return [];
      return [
        {
          purchaseItemId: i.id,
          mappingId: Number(i.mappingId),
          serviceId: Number(m.serviceId),
          serviceName: i.serviceName,
          durationMinutes: i.durationMinutes,
          quantity: i.quantity,
          remaining,
        },
      ];
    });
    if (items.length === 0) continue;
    out.push({
      purchaseId: p.id,
      packageName: p.packageName,
      professional: { id: Number(p.doctorId), name: professionalNameOf(doctor) },
      clinicId: Number(p.clinicId),
      expiresAt: p.expiresAt ? p.expiresAt.toISOString() : null,
      lastDate,
      items,
    });
  }
  return out.sort((a, b) => (a.expiresAt ?? '9999').localeCompare(b.expiresAt ?? '9999'));
}
