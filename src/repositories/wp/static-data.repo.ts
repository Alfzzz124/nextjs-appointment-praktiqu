/**
 * Lookup values, straight from KiviCare's `wp_kc_static_data`.
 *
 * One table holds every enumeration KiviCare offers, discriminated by `type`:
 * specializations, blood groups, qualifications, service categories. Our schema
 * duplicates the specializations as `specialties` + `_DoctorToSpecialty`, which should
 * not exist — see docs/architecture/shadow-tables-audit.md.
 *
 * Reads only, with two exceptions: a clinic's own service types (`createClinicServiceType`)
 * and a new specialization (`createSpecialization`), both plain rows KiviCare itself would write. Every other write goes through
 * the praktiqu-endpoint plugin's REST layer (D1).
 */
import { Prisma } from '@prisma/client';
import { prisma } from '@/lib/db';
import { lastInsertId } from '@/lib/last-insert-id';

/** The `type` vocabulary KiviCare writes. */
export const STATIC_DATA_TYPE = {
  SPECIALIZATION: 'specialization',
  BLOOD_GROUP: 'blood_group',
  QUALIFICATION: 'qualification',
  SERVICE_LIST: 'service_list',
  /** Service categories. `value` is what lands in `wp_kc_services.type`. */
  SERVICE_TYPE: 'service_type',
} as const;

export type StaticDataType = (typeof STATIC_DATA_TYPE)[keyof typeof STATIC_DATA_TYPE];

/** `status` is a BIGINT here, not the usual TINYINT — 1 = active. */
const STATUS_ACTIVE = 1n;

export type WpStaticData = {
  id: bigint;
  type: string;
  label: string | null;
  value: string | null;
  parentId: bigint | null;
  isActive: boolean;
  createdAt: Date;
};

const SELECT = {
  id: true,
  type: true,
  label: true,
  value: true,
  parentId: true,
  status: true,
  createdAt: true,
} as const;

type StaticDataRow = {
  id: bigint;
  type: string;
  label: string | null;
  value: string | null;
  parentId: bigint | null;
  status: bigint;
  createdAt: Date;
};

function toStaticData(row: StaticDataRow): WpStaticData {
  return {
    id: row.id,
    type: row.type,
    label: row.label,
    value: row.value,
    parentId: row.parentId,
    isActive: row.status === STATUS_ACTIVE,
    createdAt: row.createdAt,
  };
}

/**
 * An unknown `type` returns an empty list rather than throwing: unlike a day-of-week
 * slug, the type vocabulary is open — KiviCare add-ons introduce their own — so a
 * caller asking for a type this install doesn't use is a legitimate empty result.
 */
export async function listStaticData(query: {
  type: string;
  includeInactive?: boolean;
}): Promise<WpStaticData[]> {
  const where: Record<string, unknown> = { type: query.type };
  if (!query.includeInactive) where.status = STATUS_ACTIVE;

  const rows = await prisma.kcStaticData.findMany({
    where,
    select: SELECT,
    orderBy: [{ label: 'asc' }, { id: 'asc' }],
  });

  return (rows as StaticDataRow[]).map(toStaticData);
}

export function listSpecializations(opts: { includeInactive?: boolean } = {}) {
  return listStaticData({ type: STATIC_DATA_TYPE.SPECIALIZATION, ...opts });
}

/**
 * An active specialization whose label equals `label`, ignoring case and surrounding
 * spaces, so typing "psikolog anak" picks the existing "Psikolog Anak". Lowest id wins.
 */
export async function findActiveSpecializationByLabel(label: string): Promise<{ id: bigint; label: string } | null> {
  const rows = await prisma.$queryRaw<Array<{ id: bigint | number; label: string | null }>>`
    SELECT id, label FROM wp_kc_static_data
     WHERE type = ${STATIC_DATA_TYPE.SPECIALIZATION} AND status = 1
       AND LOWER(TRIM(label)) = LOWER(TRIM(${label}))
     ORDER BY id ASC
     LIMIT 1`;
  return rows.length ? { id: BigInt(rows[0].id), label: (rows[0].label ?? '').trim() } : null;
}

/** The lowest-id INACTIVE specialization with this label (case and surrounding spaces ignored). */
export async function findInactiveSpecializationByLabel(label: string): Promise<{ id: bigint; label: string } | null> {
  const rows = await prisma.$queryRaw<Array<{ id: bigint | number; label: string | null }>>`
    SELECT id, label FROM wp_kc_static_data
     WHERE type = ${STATIC_DATA_TYPE.SPECIALIZATION} AND status <> 1
       AND LOWER(TRIM(label)) = LOWER(TRIM(${label}))
     ORDER BY id ASC
     LIMIT 1`;
  return rows.length ? { id: BigInt(rows[0].id), label: (rows[0].label ?? '').trim() } : null;
}

/** Turn a retired specialization back on instead of inserting a duplicate of it. */
export async function reactivateSpecialization(id: bigint): Promise<void> {
  await prisma.$executeRawUnsafe(
    `UPDATE wp_kc_static_data SET status = 1 WHERE id = ? AND type = ?`,
    id,
    STATIC_DATA_TYPE.SPECIALIZATION,
  );
}

/**
 * Insert a specialization as KiviCare's "type and press enter" does: one active row,
 * `value` a snake_case slug of the label. Written directly, as createClinicServiceType
 * is (spec 2026-12-16 section 4); the id is read on the same connection (see lastInsertId).
 * If another specialization already uses `value`, `_2`, `_3`... is appended until it is
 * free; the check and the insert share one transaction.
 */
export async function createSpecialization(label: string, value: string): Promise<{ id: bigint; label: string }> {
  const id = await prisma.$transaction(async (tx) => {
    let candidate = value;
    for (let n = 2; ; n++) {
      const taken = await tx.$queryRawUnsafe<Array<{ id: bigint | number }>>(
        `SELECT id FROM wp_kc_static_data WHERE type = ? AND value = ? LIMIT 1`,
        STATIC_DATA_TYPE.SPECIALIZATION,
        candidate,
      );
      if (taken.length === 0) break;
      candidate = `${value}_${n}`;
    }
    await tx.$executeRawUnsafe(
      `INSERT INTO wp_kc_static_data (type, label, value, parent_id, status, created_at)
       VALUES (?, ?, ?, NULL, 1, NOW())`,
      STATIC_DATA_TYPE.SPECIALIZATION,
      label,
      candidate,
    );
    return lastInsertId(tx);
  });
  return { id, label };
}

export function listBloodGroups(opts: { includeInactive?: boolean } = {}) {
  return listStaticData({ type: STATIC_DATA_TYPE.BLOOD_GROUP, ...opts });
}

export function listQualifications(opts: { includeInactive?: boolean } = {}) {
  return listStaticData({ type: STATIC_DATA_TYPE.QUALIFICATION, ...opts });
}

export function listServiceTypes(opts: { includeInactive?: boolean } = {}) {
  return listStaticData({ type: STATIC_DATA_TYPE.SERVICE_TYPE, ...opts });
}

/**
 * One active `service_type` row by id.
 *
 * The `type` guard is not decoration: `category` arrives from a client as a bare
 * integer, and every other enumeration KiviCare owns lives in this same table. Without
 * it, a blood-group id would happily become a service category.
 */
export async function findServiceTypeById(id: bigint): Promise<WpStaticData | null> {
  const row = await prisma.kcStaticData.findFirst({
    where: { id, type: STATIC_DATA_TYPE.SERVICE_TYPE, status: STATUS_ACTIVE },
    select: SELECT,
  });
  return row ? toStaticData(row as StaticDataRow) : null;
}

/* ------------------------------------------------------------------ */
/* Jenis layanan per klinik — service_type_clinics                     */
/* ------------------------------------------------------------------ */

/**
 * A `service_type` row plus who may see it. `clinicId` null = built in, shown to every
 * clinic; otherwise the one clinic that typed it (prisma/manual/2026-11-30-service-type-clinics.sql).
 */
export type ServiceTypeRow = {
  id: bigint;
  label: string | null;
  value: string | null;
  clinicId: bigint | null;
};

type RawServiceTypeRow = {
  id: bigint | number;
  label: string | null;
  value: string | null;
  clinicId: bigint | number | null;
};

function toServiceTypeRow(r: RawServiceTypeRow): ServiceTypeRow {
  return {
    id: BigInt(r.id),
    label: r.label,
    value: r.value,
    clinicId: r.clinicId === null ? null : BigInt(r.clinicId),
  };
}

/**
 * MySQL 1146 "Table doesn't exist", as Prisma wraps it for raw queries.
 *
 * The table is created by hand per environment. A backend deployed before that SQL must
 * still list the built-in types — the service form is useless without them — so reads
 * fall back to "every type is built in", which is exactly the behaviour before this table.
 */
function isMissingTable(err: unknown): boolean {
  const e = err as { code?: string; meta?: { code?: string; message?: string }; message?: string };
  const text = `${e?.meta?.message ?? ''} ${e?.message ?? ''}`;
  return /service_type_clinics/.test(text) && (e?.meta?.code === '1146' || /doesn't exist/.test(text));
}

/**
 * Active service types visible to the given clinics: the built-in ones plus those the
 * clinics typed themselves. `'all'` (super admin with no clinic picked) returns every one.
 */
export async function listServiceTypesForClinics(clinicIds: bigint[] | 'all'): Promise<ServiceTypeRow[]> {
  const visible =
    clinicIds === 'all'
      ? Prisma.sql`1 = 1`
      : clinicIds.length === 0
        ? Prisma.sql`stc.clinicId IS NULL`
        : Prisma.sql`(stc.clinicId IS NULL OR stc.clinicId IN (${Prisma.join(clinicIds)}))`;
  try {
    const rows = await prisma.$queryRaw<RawServiceTypeRow[]>`
      SELECT sd.id, sd.label, sd.value, stc.clinicId
      FROM wp_kc_static_data sd
      LEFT JOIN service_type_clinics stc ON stc.staticDataId = sd.id
      WHERE sd.type = ${STATIC_DATA_TYPE.SERVICE_TYPE} AND sd.status = 1 AND ${visible}
      ORDER BY sd.label ASC, sd.id ASC`;
    return rows.map(toServiceTypeRow);
  } catch (err) {
    if (!isMissingTable(err)) throw err;
    const rows = await listServiceTypes();
    return rows.map((r) => ({ id: r.id, label: r.label, value: r.value, clinicId: null }));
  }
}

/**
 * One active service type, only if `clinicId` may use it: built in, or typed by that
 * clinic. A type another clinic typed answers null, as if it did not exist.
 */
export async function findServiceTypeForClinic(id: bigint, clinicId: bigint): Promise<ServiceTypeRow | null> {
  try {
    const rows = await prisma.$queryRaw<RawServiceTypeRow[]>`
      SELECT sd.id, sd.label, sd.value, stc.clinicId
      FROM wp_kc_static_data sd
      LEFT JOIN service_type_clinics stc ON stc.staticDataId = sd.id
      WHERE sd.id = ${id} AND sd.type = ${STATIC_DATA_TYPE.SERVICE_TYPE} AND sd.status = 1
        AND (stc.clinicId IS NULL OR stc.clinicId = ${clinicId})
      LIMIT 1`;
    return rows.length ? toServiceTypeRow(rows[0]) : null;
  } catch (err) {
    if (!isMissingTable(err)) throw err;
    const row = await findServiceTypeById(id);
    return row ? { id: row.id, label: row.label, value: row.value, clinicId: null } : null;
  }
}

/**
 * An active type visible to `clinicId` whose label equals `label`, ignoring case and
 * surrounding spaces — so typing "konseling online" picks the existing "Konseling Online"
 * instead of making a twin. A built-in type wins over the clinic's own.
 */
export async function findServiceTypeByLabelForClinic(label: string, clinicId: bigint): Promise<ServiceTypeRow | null> {
  const rows = await prisma.$queryRaw<RawServiceTypeRow[]>`
    SELECT sd.id, sd.label, sd.value, stc.clinicId
    FROM wp_kc_static_data sd
    LEFT JOIN service_type_clinics stc ON stc.staticDataId = sd.id
    WHERE sd.type = ${STATIC_DATA_TYPE.SERVICE_TYPE} AND sd.status = 1
      AND LOWER(TRIM(sd.label)) = LOWER(${label})
      AND (stc.clinicId IS NULL OR stc.clinicId = ${clinicId})
    ORDER BY (stc.clinicId IS NULL) DESC, sd.id ASC
    LIMIT 1`;
  return rows.length ? toServiceTypeRow(rows[0]) : null;
}

/**
 * Is `value` already some service type's value, at any status and any clinic?
 *
 * `wp_kc_services.type` joins to `value`, and a catalogue row is reused by name + type,
 * so two clinics' types sharing a value would share catalogue rows — and the second
 * clinic's service would carry the first clinic's label.
 */
export async function serviceTypeValueTaken(value: string): Promise<boolean> {
  const n = await prisma.kcStaticData.count({ where: { type: STATIC_DATA_TYPE.SERVICE_TYPE, value } });
  return n > 0;
}

/**
 * Insert a clinic's own service type: the KiviCare row and its owner row, in one
 * transaction so a type never exists without an owner (which would show it everywhere).
 */
export async function createClinicServiceType(input: {
  label: string;
  value: string;
  clinicId: bigint;
  createdBy: string;
}): Promise<ServiceTypeRow> {
  const id = await prisma.$transaction(async (tx) => {
    await tx.$executeRawUnsafe(
      `INSERT INTO wp_kc_static_data (type, label, value, parent_id, status, created_at)
       VALUES (?, ?, ?, NULL, 1, NOW())`,
      STATIC_DATA_TYPE.SERVICE_TYPE,
      input.label,
      input.value,
    );
    const newId = await lastInsertId(tx);
    await tx.$executeRaw`
      INSERT INTO service_type_clinics (staticDataId, clinicId, createdBy)
      VALUES (${newId}, ${input.clinicId}, ${input.createdBy})`;
    return newId;
  });
  return { id, label: input.label, value: input.value, clinicId: input.clinicId };
}
