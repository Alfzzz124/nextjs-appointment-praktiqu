/**
 * Perangkat yang berlangganan notifikasi: satu baris per browser atau aplikasi terpasang
 * (spec 2026-12-24-notifikasi-push §9). Tabelnya dari prisma/manual/2026-12-24-notifikasi-push.sql.
 */
import type { PushSubscription } from '@prisma/client';
import { prisma } from '@/lib/db';
import { logging } from '@/lib/logging';
import { endpointHash } from './endpoint';

/** Peran yang boleh berlangganan. Super admin dan klien tidak menerima apa pun. */
export const PUSH_ROLES = ['PROFESSIONAL', 'CLINIC_ADMIN', 'RECEPTIONIST'] as const;
export type PushRole = (typeof PUSH_ROLES)[number];

export interface PushDevice {
  id: bigint;
  /** wp_users.ID pemiliknya */
  wpUserId: number;
  role: PushRole;
  endpoint: string;
  p256dh: string;
  auth: string;
}

export const MAX_DEVICES = 10;

const toDevice = (r: PushSubscription): PushDevice => ({
  id: r.id,
  wpUserId: Number(r.wpUserId),
  role: r.role as PushRole,
  endpoint: r.endpoint,
  p256dh: r.p256dh,
  auth: r.auth,
});

/**
 * Simpan atau perbarui satu perangkat. Endpoint yang sama dari akun lain memindahkan barisnya, jadi
 * perangkat yang dipakai bergantian hanya menerima kabar orang yang terakhir menyalakannya.
 *
 * Ditulis mentah karena dua ketukan yang nyaris bersamaan akan bentrok di `upsert` milik Prisma (baca
 * dulu, lalu tulis). Waktunya dari argumen, bukan jam MySQL, supaya sezona dengan tulisan Prisma.
 */
export async function saveDevice(
  d: { wpUserId: number; role: PushRole; endpoint: string; p256dh: string; auth: string; userAgent: string | null },
  now: Date = new Date(),
): Promise<PushDevice> {
  const hash = endpointHash(d.endpoint);
  await prisma.$executeRaw`
    INSERT INTO push_subscriptions
           (wpUserId, role, endpointHash, endpoint, p256dh, auth, userAgent, createdAt, updatedAt)
    VALUES (${d.wpUserId}, ${d.role}, ${hash}, ${d.endpoint}, ${d.p256dh}, ${d.auth},
            ${d.userAgent?.slice(0, 255) ?? null}, ${now}, ${now})
    ON DUPLICATE KEY UPDATE
           wpUserId = VALUES(wpUserId), role = VALUES(role), p256dh = VALUES(p256dh), auth = VALUES(auth),
           userAgent = VALUES(userAgent), updatedAt = VALUES(updatedAt)`;

  const mine = await prisma.pushSubscription.findMany({
    where: { wpUserId: d.wpUserId },
    orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
    select: { id: true },
  });
  await removeDevicesById(mine.slice(MAX_DEVICES).map((r) => r.id));

  return toDevice(await prisma.pushSubscription.findUniqueOrThrow({ where: { endpointHash: hash } }));
}

/** Hapus satu perangkat milik akun ini. Milik orang lain, atau yang sudah tidak ada, dibiarkan. */
export async function removeDevice(wpUserId: number, hash: string): Promise<void> {
  await prisma.pushSubscription.deleteMany({ where: { wpUserId, endpointHash: hash } });
}

/** Hapus perangkat yang dinyatakan mati oleh layanan push-nya. */
export async function removeDevicesById(ids: bigint[]): Promise<void> {
  if (ids.length === 0) return;
  await prisma.pushSubscription.deleteMany({ where: { id: { in: ids } } });
}

/**
 * Perangkat calon penerima: milik psikolog yang disebut, dan bila `staff`, milik semua admin dan
 * resepsionis. Siapa di antara staf itu yang bekerja di klinik yang bersangkutan ditentukan pemanggil.
 */
export async function devicesFor(q: { professionals: number[]; staff: boolean }): Promise<PushDevice[]> {
  const wanted: { role: PushRole | { in: PushRole[] }; wpUserId?: { in: number[] } }[] = [];
  if (q.professionals.length > 0) wanted.push({ role: 'PROFESSIONAL', wpUserId: { in: q.professionals } });
  if (q.staff) wanted.push({ role: { in: ['CLINIC_ADMIN', 'RECEPTIONIST'] } });
  if (wanted.length === 0) return [];
  const found = await prisma.pushSubscription.findMany({ where: { OR: wanted }, orderBy: { id: 'asc' } });
  return found.map(toDevice);
}

/**
 * Lupakan semua perangkat satu akun: kata sandinya diganti, atau akunnya dihapus. Tidak pernah
 * melempar, karena mengganti kata sandi tidak boleh gagal gara-gara notifikasi.
 */
export async function forgetDevices(wpUserId: number | bigint | null | undefined): Promise<void> {
  if (!wpUserId) return;
  try {
    await prisma.pushSubscription.deleteMany({ where: { wpUserId } });
  } catch (err) {
    await logging.warn('push: gagal menghapus perangkat satu akun', {
      resource: 'push',
      metadata: { wpUserId: Number(wpUserId), error: err instanceof Error ? err.message : String(err) },
    });
  }
}
