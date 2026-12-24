// src/services/packages/service.ts
/**
 * Paket sesi — aturan bisnis di atas service_packages (fase 1: dibuat dan dikelola staf).
 *
 * Cakupan sama dengan katalog layanan (`readScopeFor`): psikolog hanya paket miliknya,
 * admin klinik hanya kliniknya, super admin semua. Di luar cakupan dijawab sama dengan
 * "tidak ada" supaya id paket klinik lain tidak bisa diintip.
 * Spec: docs/superpowers/specs/2026-12-08-paket-sesi-design.md §2
 */
import type { Actor } from '@/lib/auth';
import { audit } from '@/lib/logging';
import * as repo from '@/repositories/packages.repo';
import { findMappingsByIds, type ClinicServiceRow } from '@/repositories/wp/services.repo';
import { doctorsMappedToClinic } from '@/repositories/wp/services.write';
import { formatUsd } from '@/repositories/wp/usd-price-marker';
import { resolveClinicPayment } from '@/services/payments/clinic-payment.service';
import { resolveOwnCreateTarget } from '@/services/service-catalog/own-create';
import { canEdit, type ServiceScope } from '@/services/service-catalog/scope';
import type { PackageError } from './errors';
import {
  chargesToIdr,
  normalPriceIdr,
  normalPriceUsd,
  packagePriceWrite,
  savingsIdr,
  savingsUsd,
} from './pricing';
import type { CreatePackageInput, ListPackagesQuery, PackageItemInput, UpdatePackageInput } from './validation';

export type PackageItemView = {
  id: string;
  mappingId: number;
  serviceId: number | null;
  name: string;
  durationMinutes: number | null;
  quantity: number;
  price: number | null;
  priceUsd: string | null;
  available: boolean;
};

export type PackageView = {
  id: string;
  doctorId: number;
  clinicId: number;
  name: string;
  description: string | null;
  price: number;
  priceUsd: string | null;
  normalPrice: number;
  normalPriceUsd: string | null;
  savings: number;
  savingsUsd: string | null;
  validityDays: number | null;
  isActive: boolean;
  isPublic: boolean;
  hasPurchases: boolean;
  totalSessions: number;
  items: PackageItemView[];
  createdAt: string;
  updatedAt: string;
};

const MISSING_NAME = '(layanan tidak ditemukan)';

export function inScope(row: { clinicId: bigint; doctorId: bigint }, scope: ServiceScope): boolean {
  if (scope.empty) return false;
  if (scope.clinicId !== null && row.clinicId !== scope.clinicId) return false;
  if (scope.doctorId !== null && row.doctorId !== scope.doctorId) return false;
  return true;
}

/** Layanan yang masih bisa dipesan lewat paket ini: ada, aktif, bukan opsi yang dihapus, dan tetap milik paketnya. */
function usable(m: ClinicServiceRow | undefined, pkg: { doctorId: bigint; clinicId: bigint }): m is ClinicServiceRow {
  return !!m && m.doctorId === pkg.doctorId && m.clinicId === pkg.clinicId && m.optionOf?.removed !== true;
}

function toView(row: repo.PackageRow, byId: Map<string, ClinicServiceRow>): PackageView {
  const items: PackageItemView[] = row.items.map((it) => {
    const m = byId.get(it.mappingId.toString());
    const ok = usable(m, row);
    return {
      id: it.id,
      mappingId: Number(it.mappingId),
      serviceId: m ? Number(m.serviceId) : null,
      name: m ? m.name : MISSING_NAME,
      durationMinutes: m ? m.durationMinutes : null,
      quantity: it.quantity,
      price: m ? chargesToIdr(m.charges) : null,
      priceUsd: m ? m.priceUsd : null,
      available: ok && m.isActive,
    };
  });
  const normal = normalPriceIdr(items);
  const normalUsd = normalPriceUsd(items);
  const priceUsd = row.priceUsd === null ? null : formatUsd(row.priceUsd);
  return {
    id: row.id,
    doctorId: Number(row.doctorId),
    clinicId: Number(row.clinicId),
    name: row.name,
    description: row.description,
    price: row.price,
    priceUsd,
    normalPrice: normal,
    normalPriceUsd: normalUsd,
    savings: savingsIdr(row.price, normal),
    savingsUsd: savingsUsd(priceUsd, normalUsd),
    validityDays: row.validityDays,
    isActive: row.isActive,
    isPublic: row.isPublic,
    hasPurchases: row._count.purchases > 0,
    totalSessions: items.reduce((s, i) => s + i.quantity, 0),
    items,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/** Satu pembacaan mapping untuk semua paket di halaman, bukan satu per item. */
export async function toViews(rows: repo.PackageRow[]): Promise<PackageView[]> {
  const ids = [...new Set(rows.flatMap((r) => r.items.map((i) => i.mappingId.toString())))].map((s) => BigInt(s));
  const mappings = await findMappingsByIds(ids);
  const byId = new Map(mappings.map((m) => [m.id.toString(), m]));
  return rows.map((r) => toView(r, byId));
}

/** Isi paket harus layanan aktif milik psikolog dan klinik paket. Galat per baris. */
async function checkItems(
  items: PackageItemInput[],
  doctorId: bigint,
  clinicId: bigint,
  /** Indeks baris (di `items`) yang diperiksa; kosong = semua. Kunci galat tetap memakai indeks aslinya. */
  only?: Set<number>,
): Promise<void> {
  const indices = items.map((_, i) => i).filter((i) => !only || only.has(i));
  if (indices.length === 0) return;
  const rows = await findMappingsByIds(indices.map((i) => BigInt(items[i].mappingId)));
  const byId = new Map(rows.map((r) => [r.id.toString(), r]));
  const errors: Record<string, string[]> = {};
  indices.forEach((i) => {
    const m = byId.get(String(items[i].mappingId));
    if (!usable(m, { doctorId, clinicId })) {
      errors[`items.${i}.mappingId`] = ['Layanan ini bukan milik psikolog dan klinik paket ini'];
    } else if (!m.isActive) {
      errors[`items.${i}.mappingId`] = ['Layanan ini nonaktif. Aktifkan dulu atau pilih layanan lain'];
    }
  });
  if (Object.keys(errors).length > 0) throw { _tag: 'validation', errors } satisfies PackageError;
}

export async function listPackages(query: ListPackagesQuery, scope: ServiceScope): Promise<{ packages: PackageView[] }> {
  if (scope.empty) return { packages: [] };
  // Cakupan menang atas query string: admin klinik yang meminta klinik lain mendapat kliniknya sendiri.
  const clinicId = scope.clinicId ?? (query.clinicId !== undefined ? BigInt(query.clinicId) : undefined);
  const doctorId = scope.doctorId ?? (query.doctorId !== undefined ? BigInt(query.doctorId) : undefined);
  const rows = await repo.listPackageRows({ clinicId, doctorId, includeInactive: query.includeInactive ?? false });
  return { packages: await toViews(rows) };
}

export async function getPackage(id: string, scope: ServiceScope): Promise<PackageView | null> {
  if (scope.empty) return null;
  const row = await repo.findPackageRow(id);
  if (!row || !inScope(row, scope)) return null;
  return (await toViews([row]))[0];
}

/**
 * Psikolog dan klinik paket baru.
 *
 * Psikolog: dirinya sendiri, di klinik praktiknya (`resolveOwnCreateTarget`). Admin klinik:
 * kliniknya sendiri, psikolog wajib dan harus praktik di sana. Super admin: keduanya wajib.
 */
export async function resolveCreateTarget(
  role: Actor['role'],
  scope: ServiceScope,
  input: { doctorId?: number; clinicId?: number },
): Promise<{ target: { doctorId: bigint; clinicId: bigint } } | { error: PackageError }> {
  if (!canEdit(role) || scope.empty) {
    return { error: { _tag: 'forbidden', code: 'forbidden', message: 'Peran Anda tidak boleh membuat paket' } };
  }

  if (role === 'PROFESSIONAL') {
    const self = scope.doctorId;
    if (self === null) {
      return { error: { _tag: 'forbidden', code: 'not_linked', message: 'Akun psikolog belum terhubung ke WordPress' } };
    }
    if (input.doctorId !== undefined && BigInt(input.doctorId) !== self) {
      return { error: { _tag: 'forbidden', code: 'not_self', message: 'Psikolog hanya bisa membuat paket untuk dirinya sendiri' } };
    }
    const own = await resolveOwnCreateTarget({ self, doctorIds: [Number(self)], clinicId: input.clinicId });
    if ('refusal' in own) {
      if (own.refusal === 'clinic_required') {
        return {
          error: { _tag: 'unprocessable', code: 'clinic_required', field: 'clinicId', message: 'Pilih klinik praktik untuk paket ini' },
        };
      }
      return { error: { _tag: 'forbidden', code: own.refusal, message: 'Klinik ini bukan klinik praktik Anda' } };
    }
    return { target: { doctorId: self, clinicId: BigInt(own.clinicId) } };
  }

  const clinic = scope.clinicId ?? (input.clinicId !== undefined ? BigInt(input.clinicId) : null);
  if (clinic === null) {
    return { error: { _tag: 'unprocessable', code: 'clinic_required', field: 'clinicId', message: 'Pilih klinik untuk paket ini' } };
  }
  if (input.doctorId === undefined) {
    return { error: { _tag: 'unprocessable', code: 'doctor_required', field: 'doctorId', message: 'Pilih psikolog untuk paket ini' } };
  }
  const doctor = BigInt(input.doctorId);
  const mapped = await doctorsMappedToClinic([doctor], clinic);
  if (!mapped.includes(doctor)) {
    return { error: { _tag: 'bad_request', code: 'doctor_not_in_clinic', message: 'Psikolog ini tidak praktik di klinik tersebut' } };
  }
  return { target: { doctorId: doctor, clinicId: clinic } };
}

export async function createPackage(
  input: CreatePackageInput,
  target: { doctorId: bigint; clinicId: bigint },
  actorId: string,
): Promise<PackageView> {
  await checkItems(input.items, target.doctorId, target.clinicId);
  const money = packagePriceWrite(input, await resolveClinicPayment(Number(target.clinicId)));
  const row = await repo.insertPackage(
    {
      doctorId: target.doctorId,
      clinicId: target.clinicId,
      name: input.name,
      description: input.description ? input.description : null,
      price: money.price,
      priceUsd: money.priceUsd,
      validityDays: input.validityDays ?? null,
      isActive: input.isActive,
      isPublic: input.isPublic,
      createdBy: actorId,
    },
    input.items as repo.ItemData[], // tsconfig non-strict: zod menurunkan semua field opsional
  );
  await audit('service_package.created', {
    userId: actorId,
    resource: 'service_package',
    resourceId: row.id,
    metadata: { doctorId: Number(target.doctorId), clinicId: Number(target.clinicId), items: input.items },
  });
  return (await toViews([row]))[0];
}

export async function updatePackage(
  id: string,
  input: UpdatePackageInput,
  scope: ServiceScope,
  actorId: string,
): Promise<PackageView> {
  const existing = scope.empty ? null : await repo.findPackageRow(id);
  if (!existing || !inScope(existing, scope)) throw { _tag: 'not_found' } satisfies PackageError;

  // Semua penolakan dulu, baru menulis.
  // Item yang sudah ada di paket boleh tetap walau layanannya kini nonaktif, supaya paket
  // tetap bisa diubah atau dinonaktifkan; hanya item baru yang diperiksa.
  if (input.items !== undefined) {
    const kept = new Set(existing.items.map((it) => it.mappingId.toString()));
    const fresh = new Set<number>();
    input.items.forEach((it, i) => {
      if (!kept.has(String(it.mappingId))) fresh.add(i);
    });
    await checkItems(input.items, existing.doctorId, existing.clinicId, fresh);
  }

  const patch: repo.PackagePatch = {};
  if (input.name !== undefined) patch.name = input.name;
  if (input.description !== undefined) patch.description = input.description === '' ? null : input.description;
  if (input.validityDays !== undefined) patch.validityDays = input.validityDays;
  if (input.isActive !== undefined) patch.isActive = input.isActive;
  if (input.isPublic !== undefined) patch.isPublic = input.isPublic;
  if (input.price !== undefined || input.priceUsd !== undefined) {
    const money = packagePriceWrite(input, await resolveClinicPayment(Number(existing.clinicId)));
    patch.price = money.price;
    patch.priceUsd = money.priceUsd;
  }

  const row = await repo.savePackage(id, patch, input.items as repo.ItemData[] | undefined);
  await audit('service_package.updated', {
    userId: actorId,
    resource: 'service_package',
    resourceId: id,
    metadata: { fields: Object.keys(input) },
  });
  return (await toViews([row]))[0];
}

export async function deletePackage(id: string, scope: ServiceScope, actorId: string): Promise<void> {
  const existing = scope.empty ? null : await repo.findPackageRow(id);
  if (!existing || !inScope(existing, scope)) throw { _tag: 'not_found' } satisfies PackageError;
  if (existing._count.purchases > 0) {
    throw {
      _tag: 'conflict',
      code: 'package_has_purchases',
      message: 'Paket ini sudah pernah dibeli, jadi tidak bisa dihapus. Nonaktifkan saja.',
    } satisfies PackageError;
  }
  await repo.removePackage(id);
  await audit('service_package.deleted', { userId: actorId, resource: 'service_package', resourceId: id });
}
