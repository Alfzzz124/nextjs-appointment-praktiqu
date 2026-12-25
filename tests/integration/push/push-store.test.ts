/**
 * Tabel perangkat yang berlangganan notifikasi (spec 2026-12-24-notifikasi-push §9), terhadap
 * basis data uji. Yang dijaga: satu perangkat hanya milik satu akun pada satu waktu.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { prisma } from '@/lib/db';
import { endpointHash } from '@/services/push/endpoint';
import { devicesFor, forgetDevices, removeDevice, removeDevicesById, saveDevice, type PushRole } from '@/services/push/store';
import { assertTestDb } from '../../billing/fixtures';
import { idBlock } from '../../helpers/id-blocks';

const { BASE, END } = idBlock('integration/push/push-store.test.ts');
const PSI = BASE + 1;
const ADMIN = BASE + 2;
const RESEPSIONIS = BASE + 3;
const PSI_LAIN = BASE + 4;

const inBlock = { wpUserId: { gte: BigInt(BASE), lt: BigInt(END) } };
const clear = () => prisma.pushSubscription.deleteMany({ where: inBlock });
const url = (name: string) => `https://web.push.apple.com/uji-${BASE}-${name}`;
const device = (wpUserId: number, role: PushRole, name: string) => ({
  wpUserId,
  role,
  endpoint: url(name),
  p256dh: `p256dh-${name}`,
  auth: `auth-${name}`,
  userAgent: 'Mozilla/5.0 (iPhone)',
});
const rows = () => prisma.pushSubscription.findMany({ where: inBlock, orderBy: { id: 'asc' } });

beforeAll(() => assertTestDb());
beforeEach(clear);
afterAll(clear);

describe('saveDevice', () => {
  it('menyimpan perangkat baru', async () => {
    const now = new Date('2026-12-25T03:00:00.123Z');
    const saved = await saveDevice(device(PSI, 'PROFESSIONAL', 'a'), now);
    const [row] = await rows();
    expect(row).toMatchObject({
      wpUserId: BigInt(PSI),
      role: 'PROFESSIONAL',
      endpoint: url('a'),
      endpointHash: endpointHash(url('a')),
      p256dh: 'p256dh-a',
      auth: 'auth-a',
      userAgent: 'Mozilla/5.0 (iPhone)',
      createdAt: now,
      updatedAt: now,
    });
    expect(saved).toEqual({ id: row.id, wpUserId: PSI, role: 'PROFESSIONAL', endpoint: url('a'), p256dh: 'p256dh-a', auth: 'auth-a' });
  });

  it('mendaftar ulang memperbarui baris yang sama', async () => {
    const first = await saveDevice(device(PSI, 'PROFESSIONAL', 'a'), new Date('2026-12-25T03:00:00Z'));
    const again = await saveDevice(
      { ...device(PSI, 'PROFESSIONAL', 'a'), p256dh: 'kunci-baru', auth: 'auth-baru' },
      new Date('2026-12-26T03:00:00Z'),
    );
    expect(again.id).toBe(first.id);
    const all = await rows();
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({ p256dh: 'kunci-baru', auth: 'auth-baru', updatedAt: new Date('2026-12-26T03:00:00Z') });
  });

  it('perangkat yang sama dipakai akun lain: barisnya pindah, akun pertama tidak menerima lagi di sana', async () => {
    await saveDevice(device(PSI, 'PROFESSIONAL', 'hp-klinik'));
    await saveDevice(device(RESEPSIONIS, 'RECEPTIONIST', 'hp-klinik'));
    const all = await rows();
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({ wpUserId: BigInt(RESEPSIONIS), role: 'RECEPTIONIST' });
    expect(await devicesFor({ professionals: [PSI], staff: false })).toEqual([]);
  });

  it('perangkat ke-11 menggantikan yang paling lama tidak diperbarui, bukan yang paling lama dibuat', async () => {
    const at = (n: number) => new Date(Date.UTC(2026, 11, 1, 0, n));
    for (let i = 0; i < 10; i += 1) await saveDevice(device(PSI, 'PROFESSIONAL', `hp${i}`), at(i));
    await saveDevice(device(PSI, 'PROFESSIONAL', 'hp0'), at(20)); // yang pertama dibuat, dipakai lagi
    await saveDevice(device(PSI_LAIN, 'PROFESSIONAL', 'hp-orang-lain'), at(0));
    await saveDevice(device(PSI, 'PROFESSIONAL', 'hp10'), at(30));

    const mine = (await rows()).filter((r) => r.wpUserId === BigInt(PSI)).map((r) => r.endpoint);
    expect(mine).toHaveLength(10);
    expect(mine).toContain(url('hp0'));
    expect(mine).toContain(url('hp10'));
    expect(mine).not.toContain(url('hp1'));
    expect(await rows()).toHaveLength(11);
  });

  it('keterangan browser yang terlalu panjang dipotong, bukan ditolak basis data', async () => {
    await saveDevice({ ...device(PSI, 'PROFESSIONAL', 'a'), userAgent: 'x'.repeat(400) });
    await saveDevice({ ...device(PSI, 'PROFESSIONAL', 'b'), userAgent: null });
    expect((await rows()).map((r) => r.userAgent?.length ?? null)).toEqual([255, null]);
  });
});

describe('devicesFor', () => {
  beforeEach(async () => {
    await saveDevice(device(PSI, 'PROFESSIONAL', 'psi-1'));
    await saveDevice(device(PSI, 'PROFESSIONAL', 'psi-2'));
    await saveDevice(device(PSI_LAIN, 'PROFESSIONAL', 'psi-lain'));
    await saveDevice(device(ADMIN, 'CLINIC_ADMIN', 'admin'));
    await saveDevice(device(RESEPSIONIS, 'RECEPTIONIST', 'resepsionis'));
  });
  const names = async (q: { professionals: number[]; staff: boolean }) =>
    (await devicesFor(q)).filter((d) => d.wpUserId >= BASE && d.wpUserId < END).map((d) => d.endpoint.split('-').slice(2).join('-'));

  it('semua perangkat psikolog yang diminta, tanpa psikolog lain dan tanpa staf', async () => {
    expect(await names({ professionals: [PSI], staff: false })).toEqual(['psi-1', 'psi-2']);
  });
  it('staf ikut hanya bila diminta', async () => {
    expect(await names({ professionals: [], staff: true })).toEqual(['admin', 'resepsionis']);
    expect(await names({ professionals: [], staff: false })).toEqual([]);
  });
  it('peran PROFESSIONAL saja yang dicocokkan ke psikolog', async () => {
    // Akun admin yang kebetulan disebut sebagai psikolog tidak menerima kabar psikolog.
    expect(await names({ professionals: [ADMIN], staff: false })).toEqual([]);
  });
});

describe('menghapus', () => {
  it('hanya perangkat milik pemanggilnya', async () => {
    await saveDevice(device(PSI, 'PROFESSIONAL', 'a'));
    await removeDevice(PSI_LAIN, endpointHash(url('a')));
    expect(await rows()).toHaveLength(1);
    await removeDevice(PSI, endpointHash(url('a')));
    expect(await rows()).toHaveLength(0);
    await removeDevice(PSI, endpointHash(url('a'))); // sudah tidak ada: tetap tenang
  });

  it('perangkat yang sudah mati, menurut id', async () => {
    const a = await saveDevice(device(PSI, 'PROFESSIONAL', 'a'));
    await saveDevice(device(PSI, 'PROFESSIONAL', 'b'));
    await removeDevicesById([a.id]);
    expect((await rows()).map((r) => r.endpoint)).toEqual([url('b')]);
  });

  it('semua perangkat satu akun', async () => {
    await saveDevice(device(PSI, 'PROFESSIONAL', 'a'));
    await saveDevice(device(PSI, 'PROFESSIONAL', 'b'));
    await saveDevice(device(PSI_LAIN, 'PROFESSIONAL', 'c'));
    await forgetDevices(BigInt(PSI));
    expect((await rows()).map((r) => r.endpoint)).toEqual([url('c')]);
  });

  it('akun tanpa pasangan WordPress tidak punya perangkat, dan tidak menghapus apa pun', async () => {
    await saveDevice(device(PSI, 'PROFESSIONAL', 'a'));
    await forgetDevices(null);
    expect(await rows()).toHaveLength(1);
  });
});
