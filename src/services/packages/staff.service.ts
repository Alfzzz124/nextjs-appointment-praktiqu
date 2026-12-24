// src/services/packages/staff.service.ts
/**
 * Menu "Paket Klien" (spec 2026-12-18 §2): daftar dan rincian pembelian untuk staf. Task berikutnya
 * menambah kirim ulang tautan, tandai refund selesai, dan kuota klien untuk Janji Manual.
 *
 * Cakupan sama dengan layanan (readScopeFor): super semua, admin dan resepsionis kliniknya, psikolog
 * miliknya, pemilik klinik lewat OWNER_ROUTES. Di luar cakupan dijawab sama dengan "tidak ada" (404).
 */
import {
  PURCHASE_REFUND_STATUS,
  findPurchase,
  listPurchasesForStaff,
  type PurchaseRow,
} from '@/repositories/package-purchases.repo';
import { findPatientIdsMatching } from '@/repositories/wp/patients.repo';
import type { ServiceScope } from '@/services/service-catalog/scope';
import type { PackageError } from './errors';
import { inScope } from './service';
import { staffDetail, staffRows, type StaffPurchaseDetail, type StaffPurchaseRow } from './staff-view';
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
