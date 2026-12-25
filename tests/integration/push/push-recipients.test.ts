/**
 * Siapa yang menerima sebuah kabar (spec 2026-12-24-notifikasi-push §7), terhadap basis data uji.
 *
 * Aturannya sama dengan aturan akses endpoint lain, dan dibaca saat mengirim: orang yang dilepas dari
 * klinik atau dinonaktifkan berhenti menerima saat itu juga, walau perangkatnya masih terdaftar.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { prisma } from '@/lib/db';
import { findRecipients, type PushActor } from '@/services/push/recipients';
import { PUSH_ROLES, saveDevice, type PushRole } from '@/services/push/store';
import { assertTestDb } from '../../billing/fixtures';
import { idBlock } from '../../helpers/id-blocks';

const { BASE, END } = idBlock('integration/push/push-recipients.test.ts');

const TEDUH = BASE + 1; // admin: ADMIN
const RIMBUN = BASE + 2; // admin: ADMIN_DUA
const SENJA = BASE + 3; // admin: ADMIN_DUA
const TANPA_ADMIN = BASE + 4; // clinic_admin_id 0; ADMIN_PEMETAAN terdaftar di sini sebagai dokter

const PSI = BASE + 20; // hanya di Teduh
const PSI_DUA = BASE + 21; // di Teduh dan Rimbun
const PSI_NONAKTIF = BASE + 22; // dinonaktifkan dari dashboard (praktiqu_professional_status)
const PSI_LAIN = BASE + 23; // di Teduh, bukan psikolog janji ini
const ADMIN = BASE + 30;
const ADMIN_DUA = BASE + 31; // juga terdaftar sebagai dokter di Teduh, tapi bukan adminnya
const ADMIN_PEMETAAN = BASE + 32; // tidak memegang klinik mana pun
const RESEPSIONIS = BASE + 40;
const RESEPSIONIS_LEPAS = BASE + 41; // sudah tidak terdaftar di klinik mana pun
const RESEPSIONIS_MATI_WP = BASE + 42; // akun WordPress-nya dinonaktifkan
const RESEPSIONIS_MATI_APP = BASE + 43; // akun aplikasinya dinonaktifkan
const RESEPSIONIS_RIMBUN = BASE + 44;

const inRange = { gte: BigInt(BASE), lt: BigInt(END) };
const caps = (role: string) => `a:1:{s:${role.length}:"${role}";b:1;}`;

async function person(id: number, wpRole: string, name: string, meta: Record<string, string> = {}) {
  await prisma.kcUser.create({
    data: {
      id: BigInt(id), userLogin: `u${id}`, userEmail: `u${id}@push-recipients.test.local`, displayName: name,
      userRegistered: new Date(),
    },
  });
  await prisma.kcUserMeta.createMany({
    data: [
      { userId: BigInt(id), metaKey: 'wp_capabilities', metaValue: caps(wpRole) },
      { userId: BigInt(id), metaKey: 'first_name', metaValue: name },
      ...Object.entries(meta).map(([metaKey, metaValue]) => ({ userId: BigInt(id), metaKey, metaValue })),
    ],
  });
}
const clinic = (id: number, name: string, adminId: number) =>
  prisma.$executeRawUnsafe(
    `INSERT INTO wp_kc_clinics (id, name, email, telephone_no, address, city, status, clinic_admin_id, clinic_logo, created_at)
     VALUES (?, ?, 'klinik@push-recipients.test.local', '0221234567', 'Jl. Uji 1', 'Bandung', 1, ?, 0, NOW())`,
    id, name, adminId,
  );
const doctorAt = (n: number, doctor: number, at: number) =>
  prisma.$executeRawUnsafe(
    `INSERT INTO wp_kc_doctor_clinic_mappings (id, doctor_id, clinic_id, owner, created_at) VALUES (?, ?, ?, 0, NOW())`,
    BASE + 900 + n, doctor, at,
  );
const receptionistAt = (n: number, receptionist: number, at: number) =>
  prisma.$executeRawUnsafe(
    `INSERT INTO wp_kc_receptionist_clinic_mappings (id, receptionist_id, clinic_id, created_at) VALUES (?, ?, ?, NOW())`,
    BASE + 950 + n, receptionist, at,
  );
const appUser = (id: number, role: 'PROFESSIONAL' | 'CLINIC_ADMIN' | 'RECEPTIONIST', status = 1) =>
  prisma.user.create({
    data: {
      id: `push-uji-${id}`, email: `app${id}@push-recipients.test.local`, username: `push-uji-${id}`,
      firstName: 'Uji', lastName: 'Push', displayName: 'Uji Push', role, wpUserId: BigInt(id), status,
    },
  });

async function wipe() {
  await prisma.pushSubscription.deleteMany({ where: { wpUserId: inRange } });
  await prisma.$executeRawUnsafe(`DELETE FROM wp_kc_doctor_clinic_mappings WHERE id >= ? AND id < ?`, BASE, END);
  await prisma.$executeRawUnsafe(`DELETE FROM wp_kc_receptionist_clinic_mappings WHERE id >= ? AND id < ?`, BASE, END);
  await prisma.$executeRawUnsafe(`DELETE FROM wp_kc_clinics WHERE id >= ? AND id < ?`, BASE, END);
  await prisma.kcUserMeta.deleteMany({ where: { userId: inRange } });
  await prisma.kcUser.deleteMany({ where: { id: inRange } });
  await prisma.user.deleteMany({ where: { wpUserId: inRange } });
}

beforeAll(async () => {
  assertTestDb();
  await wipe();

  await clinic(TEDUH, 'Klinik Teduh', ADMIN);
  await clinic(RIMBUN, 'Klinik Rimbun', ADMIN_DUA);
  await clinic(SENJA, 'Klinik Senja', ADMIN_DUA);
  await clinic(TANPA_ADMIN, 'Klinik Tanpa Admin', 0);

  await person(PSI, 'kiviCare_doctor', 'Pamela', { praktiqu_professional_status: 'ACTIVE' });
  await person(PSI_DUA, 'kiviCare_doctor', 'Dianda');
  await person(PSI_NONAKTIF, 'kiviCare_doctor', 'Gina', { praktiqu_professional_status: 'INACTIVE' });
  await person(PSI_LAIN, 'kiviCare_doctor', 'Mira');
  await person(ADMIN, 'kiviCare_clinic_admin', 'Azani');
  await person(ADMIN_DUA, 'kiviCare_clinic_admin', 'Budi');
  await person(ADMIN_PEMETAAN, 'kiviCare_clinic_admin', 'Citra');
  for (const [id, name] of [[RESEPSIONIS, 'Rani'], [RESEPSIONIS_LEPAS, 'Lepas'], [RESEPSIONIS_MATI_APP, 'Mati'], [RESEPSIONIS_RIMBUN, 'Rina']] as const) {
    await person(id, 'kiviCare_receptionist', name);
  }
  await person(RESEPSIONIS_MATI_WP, 'kiviCare_receptionist', 'Diam', { praktiqu_user_status: 'inactive' });

  await doctorAt(0, PSI, TEDUH);
  await doctorAt(1, PSI_DUA, TEDUH);
  await doctorAt(2, PSI_DUA, RIMBUN);
  await doctorAt(3, PSI_NONAKTIF, TEDUH);
  await doctorAt(4, PSI_LAIN, TEDUH);
  await doctorAt(5, ADMIN_DUA, TEDUH);
  await doctorAt(6, ADMIN_PEMETAAN, TANPA_ADMIN);
  await receptionistAt(0, RESEPSIONIS, TEDUH);
  await receptionistAt(1, RESEPSIONIS_MATI_WP, TEDUH);
  await receptionistAt(2, RESEPSIONIS_MATI_APP, TEDUH);
  await receptionistAt(3, RESEPSIONIS_RIMBUN, RIMBUN);

  await appUser(ADMIN, 'CLINIC_ADMIN');
  await appUser(RESEPSIONIS_MATI_APP, 'RECEPTIONIST', 0);

  const everyone: [number, PushRole][] = [
    [PSI, 'PROFESSIONAL'], [PSI_DUA, 'PROFESSIONAL'], [PSI_NONAKTIF, 'PROFESSIONAL'], [PSI_LAIN, 'PROFESSIONAL'],
    [ADMIN, 'CLINIC_ADMIN'], [ADMIN_DUA, 'CLINIC_ADMIN'], [ADMIN_PEMETAAN, 'CLINIC_ADMIN'],
    [RESEPSIONIS, 'RECEPTIONIST'], [RESEPSIONIS_LEPAS, 'RECEPTIONIST'], [RESEPSIONIS_MATI_WP, 'RECEPTIONIST'],
    [RESEPSIONIS_MATI_APP, 'RECEPTIONIST'], [RESEPSIONIS_RIMBUN, 'RECEPTIONIST'],
  ];
  for (const [wpUserId, role] of everyone) {
    await saveDevice({ wpUserId, role, endpoint: `https://web.push.apple.com/penerima-${wpUserId}`, p256dh: 'p', auth: 'a', userAgent: null });
  }
  // Admin Teduh memakai dua perangkat.
  await saveDevice({ wpUserId: ADMIN, role: 'CLINIC_ADMIN', endpoint: `https://web.push.apple.com/penerima-${ADMIN}-laptop`, p256dh: 'p', auth: 'a', userAgent: null });
});
afterAll(wipe);

/** Janji dengan nomor, supaya terlihat bagian siapa yang mana. */
const janji = (n: number, professionalId: number, clinicId: number) => ({ n, professionalId, clinicId });
async function who(subjects: ReturnType<typeof janji>[], roles: readonly PushRole[] = PUSH_ROLES, actor: PushActor | null = null) {
  const found = await findRecipients(subjects, roles, actor);
  return found.map((r) => ({ id: r.wpUserId, subjects: r.subjects.map((s) => s.n), clinicName: r.clinicName })).sort((a, b) => a.id - b.id);
}
const ids = async (...a: Parameters<typeof who>) => (await who(...a)).map((r) => r.id);

describe('findRecipients', () => {
  it('psikolog janji itu, admin klinik itu, dan resepsionis klinik itu', async () => {
    expect(await ids([janji(1, PSI, TEDUH)])).toEqual([PSI, ADMIN, RESEPSIONIS]);
  });

  it('semua perangkat orangnya ikut', async () => {
    const [admin] = await findRecipients([janji(1, PSI, TEDUH)], ['CLINIC_ADMIN'], null);
    expect(admin.role).toBe('CLINIC_ADMIN');
    expect(admin.devices.map((d) => d.endpoint)).toEqual([
      `https://web.push.apple.com/penerima-${ADMIN}`,
      `https://web.push.apple.com/penerima-${ADMIN}-laptop`,
    ]);
  });

  it('hanya peran yang diminta', async () => {
    expect(await ids([janji(1, PSI, TEDUH)], ['CLINIC_ADMIN'])).toEqual([ADMIN]);
    expect(await ids([janji(1, PSI, TEDUH)], ['PROFESSIONAL'])).toEqual([PSI]);
    expect(await ids([janji(1, PSI, TEDUH)], ['CLINIC_ADMIN', 'RECEPTIONIST'])).toEqual([ADMIN, RESEPSIONIS]);
  });

  it('pelakunya tidak menerima kabarnya sendiri, dikenali dari id WordPress atau dari akun aplikasinya', async () => {
    expect(await ids([janji(1, PSI, TEDUH)], PUSH_ROLES, { role: 'PROFESSIONAL', wpUserId: PSI })).toEqual([ADMIN, RESEPSIONIS]);
    expect(await ids([janji(1, PSI, TEDUH)], PUSH_ROLES, { role: 'CLINIC_ADMIN', userId: `push-uji-${ADMIN}` })).toEqual([PSI, RESEPSIONIS]);
    expect(await ids([janji(1, PSI, TEDUH)], PUSH_ROLES, { role: 'SUPER_ADMIN', userId: 'tidak-ada' })).toEqual([PSI, ADMIN, RESEPSIONIS]);
  });

  it('psikolog yang dinonaktifkan dari dashboard tidak menerima', async () => {
    expect(await ids([janji(1, PSI_NONAKTIF, TEDUH)])).toEqual([ADMIN, RESEPSIONIS]);
  });

  it('admin yang memegang klinik lain tidak menerima kabar klinik tempat ia hanya terdaftar sebagai dokter', async () => {
    expect(await ids([janji(1, PSI, TEDUH)], ['CLINIC_ADMIN'])).not.toContain(ADMIN_DUA);
  });

  it('admin yang tidak memegang klinik mana pun dikenali dari pemetaan dokternya', async () => {
    expect(await ids([janji(1, PSI, TANPA_ADMIN)], ['CLINIC_ADMIN', 'RECEPTIONIST'])).toEqual([ADMIN_PEMETAAN]);
  });

  it('nama klinik hanya untuk orang yang bekerja di lebih dari satu klinik', async () => {
    expect(await who([janji(1, PSI_DUA, RIMBUN)])).toEqual([
      { id: PSI_DUA, subjects: [1], clinicName: 'Klinik Rimbun' },
      { id: ADMIN_DUA, subjects: [1], clinicName: 'Klinik Rimbun' },
      { id: RESEPSIONIS_RIMBUN, subjects: [1], clinicName: null },
    ]);
    expect(await who([janji(1, PSI, TEDUH)])).toEqual([
      { id: PSI, subjects: [1], clinicName: null },
      { id: ADMIN, subjects: [1], clinicName: null },
      { id: RESEPSIONIS, subjects: [1], clinicName: null },
    ]);
  });

  it('beberapa janji di beberapa klinik: setiap orang menerima bagiannya sendiri', async () => {
    const batch = [janji(1, PSI, TEDUH), janji(2, PSI_DUA, TEDUH), janji(3, PSI_DUA, RIMBUN), janji(4, PSI_DUA, SENJA)];
    expect(await who(batch)).toEqual([
      { id: PSI, subjects: [1], clinicName: null },
      // Janjinya di tiga klinik: tidak ada satu nama yang benar untuk ditulis.
      { id: PSI_DUA, subjects: [2, 3, 4], clinicName: null },
      { id: ADMIN, subjects: [1, 2], clinicName: null },
      { id: ADMIN_DUA, subjects: [3, 4], clinicName: null },
      { id: RESEPSIONIS, subjects: [1, 2], clinicName: null },
      { id: RESEPSIONIS_RIMBUN, subjects: [3], clinicName: null },
    ]);
  });

  it('klinik yang tidak dikenal tidak punya penerima di pihak klinik', async () => {
    expect(await ids([janji(1, PSI, 0)])).toEqual([PSI]);
  });
});
