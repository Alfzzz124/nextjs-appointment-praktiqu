/**
 * Siapa yang menerima sebuah kabar (spec 2026-12-24-notifikasi-push §7).
 *
 * Dibaca saat mengirim, dengan aturan klinik yang sama dengan endpoint lain (`kc-actor`). Peran yang
 * disimpan bersama perangkatnya hanya penyaring pertama: orang yang dilepas dari klinik atau
 * dinonaktifkan berhenti menerima saat itu juga, tanpa perlu masuk ulang.
 */
import { prisma } from '@/lib/db';
import { findWpAccountStatus } from '@/repositories/wp/account-status.repo';
import { findDoctorById, PROFESSIONAL_STATUS } from '@/repositories/wp/doctors.repo';
import { listAdminClinicIds, listPracticeClinics, resolveClinicId } from '@/services/billing/kc-actor';
import { devicesFor, type PushDevice, type PushRole } from './store';

/** Yang dikabarkan: satu janji atau satu pembelian paket. `SessionRow` sudah berbentuk ini. */
export interface Subject {
  /** wp_users.ID */
  professionalId: number;
  clinicId: number;
}

/** Yang melakukannya, dan karena itu tidak dikabari. Cukup salah satu id-nya. */
export interface PushActor {
  role: string;
  /** users.id */
  userId?: string | null;
  /** wp_users.ID */
  wpUserId?: number | null;
}

export interface Recipient<S extends Subject> {
  wpUserId: number;
  role: PushRole;
  devices: PushDevice[];
  /** Bagian dari kejadian ini yang menjadi urusannya. Tidak pernah kosong. */
  subjects: S[];
  /** Nama klinik kejadiannya, bila ia bekerja di lebih dari satu klinik dan kejadiannya di satu klinik saja. */
  clinicName: string | null;
}

const unique = <T>(values: T[]): T[] => [...new Set(values)];

export async function findRecipients<S extends Subject>(
  subjects: S[],
  roles: readonly PushRole[],
  actor: PushActor | null,
): Promise<Recipient<S>[]> {
  // Perangkat lebih dulu: selama belum ada yang menyalakan notifikasi, hanya ini pertanyaannya.
  const devices = await devicesFor({
    professionals: roles.includes('PROFESSIONAL') ? unique(subjects.map((s) => s.professionalId)) : [],
    staff: roles.some((r) => r !== 'PROFESSIONAL'),
  });
  if (devices.length === 0) return [];

  const actorId = await actorWpUserId(actor);
  const people = new Map<string, { wpUserId: number; role: PushRole; devices: PushDevice[] }>();
  for (const d of devices) {
    if (d.wpUserId === actorId || !roles.includes(d.role)) continue;
    const key = `${d.wpUserId}:${d.role}`;
    const person = people.get(key) ?? { wpUserId: d.wpUserId, role: d.role, devices: [] };
    person.devices.push(d);
    people.set(key, person);
  }

  const clinics = await eventClinics(unique(subjects.map((s) => s.clinicId)), [...people.values()]);
  const recipients: Recipient<S>[] = [];
  for (const person of people.values()) {
    const scope = await scopeOf(person, clinics);
    const mine = subjects.filter((s) => (person.role === 'PROFESSIONAL' ? s.professionalId === person.wpUserId : scope.clinicIds.has(s.clinicId)));
    if (mine.length === 0 || !(await isActive(person.wpUserId, person.role))) continue;
    const at = unique(mine.map((s) => s.clinicId));
    recipients.push({ ...person, subjects: mine, clinicName: scope.several && at.length === 1 ? (clinics.names.get(at[0]) ?? null) : null });
  }
  return recipients;
}

async function actorWpUserId(actor: PushActor | null): Promise<number | null> {
  if (!actor) return null;
  if (actor.wpUserId) return Number(actor.wpUserId);
  if (!actor.userId) return null;
  const user = await prisma.user.findUnique({ where: { id: actor.userId }, select: { wpUserId: true } });
  return user?.wpUserId ? Number(user.wpUserId) : null;
}

interface EventClinics {
  names: Map<number, string>;
  /** Staf berperangkat yang tercatat di salah satu klinik kejadian ini. Dipastikan lagi oleh `scopeOf`. */
  candidates: Set<number>;
}

/**
 * Klinik kejadian ini, dan staf mana yang mungkin bekerja di sana. Penyaring murah: tanpa ini setiap
 * kabar memeriksa klinik semua admin dan resepsionis yang menyalakan notifikasi, satu per satu.
 */
async function eventClinics(clinicIds: number[], people: { wpUserId: number; role: PushRole }[]): Promise<EventClinics> {
  const at = { in: clinicIds.map(BigInt) };
  const withRole = (role: PushRole) => ({ in: people.filter((p) => p.role === role).map((p) => BigInt(p.wpUserId)) });
  const clinics = await prisma.kcClinic.findMany({ where: { id: at }, select: { id: true, name: true, clinicAdminId: true } });
  // Admin yang tidak memegang klinik mana pun dikenali dari pemetaan dokternya (listAdminClinicIds).
  const doctors = await prisma.kcDoctorClinicMapping.findMany({
    where: { clinicId: at, doctorId: withRole('CLINIC_ADMIN') },
    select: { doctorId: true },
  });
  const receptionists = await prisma.kcReceptionistClinicMapping.findMany({
    where: { clinicId: at, receptionistId: withRole('RECEPTIONIST') },
    select: { receptionistId: true },
  });
  return {
    names: new Map(clinics.map((c) => [Number(c.id), c.name?.trim() || `Klinik #${c.id}`])),
    candidates: new Set([
      ...clinics.map((c) => Number(c.clinicAdminId)),
      ...doctors.map((m) => Number(m.doctorId)),
      ...receptionists.map((m) => Number(m.receptionistId)),
    ]),
  };
}

/** Klinik tempat orang ini bekerja, menurut aturan perannya, dan apakah lebih dari satu. */
async function scopeOf(
  { wpUserId, role }: { wpUserId: number; role: PushRole },
  clinics: EventClinics,
): Promise<{ clinicIds: Set<number>; several: boolean }> {
  const id = BigInt(wpUserId);
  if (role === 'PROFESSIONAL') {
    // Psikolog menerima kabar janjinya sendiri, di klinik mana pun; kliniknya hanya menentukan namanya ditulis atau tidak.
    return { clinicIds: new Set(), several: (await listPracticeClinics(id)).length > 1 };
  }
  if (!clinics.candidates.has(wpUserId)) return { clinicIds: new Set(), several: false };
  const mine = role === 'CLINIC_ADMIN' ? await listAdminClinicIds(id) : [await resolveClinicId('RECEPTIONIST', id)].filter((c) => c !== null);
  return { clinicIds: new Set(mine.map(Number)), several: mine.length > 1 };
}

/** Pemeriksaan yang sama dengan tautan persetujuan di email (`linkActor` di approval/email-link.ts). */
async function isActive(wpUserId: number, role: PushRole): Promise<boolean> {
  const id = BigInt(wpUserId);
  if ((await findWpAccountStatus(id)) !== 'active') return false;
  if (role === 'PROFESSIONAL' && (await findDoctorById(id))?.status === PROFESSIONAL_STATUS.INACTIVE) return false;
  const user = await prisma.user.findUnique({ where: { wpUserId: id }, select: { status: true } });
  return user?.status !== 0;
}
