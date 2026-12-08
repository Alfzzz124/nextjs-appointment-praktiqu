// src/repositories/packages.repo.ts
/**
 * Tabel paket sesi (prisma/manual/2026-12-08-paket-sesi.sql). Tabel aplikasi kita, InnoDB,
 * jadi isi dan paket ditulis dalam satu transaksi.
 */
import type { Prisma, ServicePackage, ServicePackageItem } from '@prisma/client';
import { prisma } from '@/lib/db';

export type PackageRow = ServicePackage & { items: ServicePackageItem[]; _count: { purchases: number } };

const INCLUDE = {
  items: { orderBy: { sortOrder: 'asc' } },
  _count: { select: { purchases: true } },
} as const;

export type PackageData = {
  doctorId: bigint;
  clinicId: bigint;
  name: string;
  description: string | null;
  price: number;
  priceUsd: Prisma.Decimal | null;
  validityDays: number | null;
  isActive: boolean;
  isPublic: boolean;
  createdBy: string;
};

export type PackagePatch = Partial<
  Pick<PackageData, 'name' | 'description' | 'price' | 'priceUsd' | 'validityDays' | 'isActive' | 'isPublic'>
>;

export type ItemData = { mappingId: number; quantity: number };

const itemRows = (items: ItemData[]) =>
  items.map((it, i) => ({ mappingId: BigInt(it.mappingId), quantity: it.quantity, sortOrder: i }));

export async function listPackageRows(where: {
  clinicId?: bigint;
  doctorId?: bigint;
  includeInactive: boolean;
}): Promise<PackageRow[]> {
  return (await prisma.servicePackage.findMany({
    where: {
      ...(where.clinicId !== undefined ? { clinicId: where.clinicId } : {}),
      ...(where.doctorId !== undefined ? { doctorId: where.doctorId } : {}),
      ...(where.includeInactive ? {} : { isActive: true }),
    },
    include: INCLUDE,
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    take: 200,
  })) as PackageRow[];
}

export async function findPackageRow(id: string): Promise<PackageRow | null> {
  return (await prisma.servicePackage.findUnique({ where: { id }, include: INCLUDE })) as PackageRow | null;
}

export async function insertPackage(data: PackageData, items: ItemData[]): Promise<PackageRow> {
  return (await prisma.servicePackage.create({
    data: { ...data, items: { create: itemRows(items) } },
    include: INCLUDE,
  })) as PackageRow;
}

/** `items` undefined = isi tidak disentuh; terisi = daftar LENGKAP pengganti. */
export async function savePackage(id: string, patch: PackagePatch, items?: ItemData[]): Promise<PackageRow> {
  return (await prisma.$transaction(async (tx) => {
    if (items !== undefined) {
      await tx.servicePackageItem.deleteMany({ where: { packageId: id } });
      await tx.servicePackageItem.createMany({ data: itemRows(items).map((r) => ({ ...r, packageId: id })) });
    }
    return tx.servicePackage.update({ where: { id }, data: patch, include: INCLUDE });
  })) as PackageRow;
}

export async function removePackage(id: string): Promise<void> {
  await prisma.servicePackage.delete({ where: { id } });
}
