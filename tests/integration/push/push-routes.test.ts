/**
 * Rute langganan notifikasi (spec 2026-12-24-notifikasi-push §10), terhadap basis data uji. Yang
 * diganti hanya permintaan jaringannya ke layanan push.
 */
import { createHash, randomBytes } from 'node:crypto';
import { SignJWT } from 'jose';
import { NextRequest } from 'next/server';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const push = vi.hoisted(() => ({ sendNotification: vi.fn() }));
vi.mock('web-push', async (orig) => {
  const real = await orig<typeof import('web-push')>();
  return { ...real, default: { ...(real as unknown as { default: object }).default, sendNotification: push.sendNotification } };
});

import webpush from 'web-push';
import { prisma } from '@/lib/db';
import { GET as publicKey } from '@/app/api/v1/push/public-key/route';
import { POST as subscribe } from '@/app/api/v1/push/subscriptions/route';
import { DELETE as unsubscribe } from '@/app/api/v1/push/subscriptions/[hash]/route';
import { assertTestDb } from '../../billing/fixtures';
import { idBlock } from '../../helpers/id-blocks';

const { BASE, END } = idBlock('integration/push/push-routes.test.ts');
const PSI = BASE + 1;
const RESEPSIONIS = BASE + 2;
const KLINIK_PSI = BASE + 10; // PSI satu-satunya psikolog di sini, jadi pemiliknya
const inRange = { gte: BigInt(BASE), lt: BigInt(END) };

const KEYS = webpush.generateVAPIDKeys();
const JWT_SECRET = new TextEncoder().encode(process.env.AUTH_SECRET ?? 'dev-secret-change-me');
const userId = (wpUserId: number) => `push-rute-uji-${wpUserId}`;
const TANPA_WP = 'push-rute-uji-tanpa-wp';

async function call(
  handler: unknown,
  o: { as?: string; role?: string; method?: string; path?: string; body?: unknown; headers?: Record<string, string>; hash?: string } = {},
): Promise<{ status: number; json: any }> {
  const headers: Record<string, string> = { 'content-type': 'application/json', ...o.headers };
  if (o.as) {
    const jwt = await new SignJWT({ role: o.role ?? 'PROFESSIONAL' })
      .setProtectedHeader({ alg: 'HS256' }).setSubject(o.as).setExpirationTime('1h').sign(JWT_SECRET);
    headers.authorization = `Bearer ${jwt}`;
  }
  const req = new NextRequest(`http://localhost/api/v1/push/${o.path ?? 'subscriptions'}`, {
    method: o.method ?? 'POST',
    headers,
    ...(o.body === undefined ? {} : { body: typeof o.body === 'string' ? o.body : JSON.stringify(o.body) }),
  });
  const res = await (handler as (r: NextRequest, c: unknown) => Promise<Response>)(req, { params: { hash: o.hash } });
  const text = await res.text();
  return { status: res.status, json: text ? JSON.parse(text) : null };
}
const asPsi = { as: userId(PSI) };
const asResepsionis = { as: userId(RESEPSIONIS), role: 'RECEPTIONIST' };

const endpointOf = (name: string) => `https://web.push.apple.com/uji-rute-${BASE}-${name}`;
const hashOf = (endpoint: string) => createHash('sha256').update(endpoint).digest('hex');
const subscription = (name: string) => ({
  endpoint: endpointOf(name),
  // Kunci publik P-256 sungguhan: 65 bita, titik di kurvanya.
  keys: { p256dh: webpush.generateVAPIDKeys().publicKey, auth: randomBytes(16).toString('base64url') },
});
const rows = () => prisma.pushSubscription.findMany({ where: { wpUserId: inRange }, orderBy: { id: 'asc' } });

async function wipe() {
  await prisma.pushSubscription.deleteMany({ where: { wpUserId: inRange } });
  await prisma.kcDoctorClinicMapping.deleteMany({ where: { id: inRange } });
  await prisma.$executeRawUnsafe(`DELETE FROM wp_kc_clinics WHERE id >= ? AND id < ?`, BASE, END);
  await prisma.kcUserMeta.deleteMany({ where: { userId: inRange } });
  await prisma.kcUser.deleteMany({ where: { id: inRange } });
  await prisma.user.deleteMany({ where: { OR: [{ wpUserId: inRange }, { id: TANPA_WP }] } });
}
const appUser = (id: string, role: 'PROFESSIONAL' | 'RECEPTIONIST', wpUserId: number | null) =>
  prisma.user.create({
    data: {
      id, email: `${id}@push-routes.test.local`, username: id, firstName: 'Uji', lastName: 'Push', displayName: 'Uji Push',
      role, wpUserId: wpUserId === null ? null : BigInt(wpUserId), status: 1,
    },
  });

beforeAll(async () => {
  assertTestDb();
  await wipe();
  await appUser(userId(PSI), 'PROFESSIONAL', PSI);
  await appUser(userId(RESEPSIONIS), 'RECEPTIONIST', RESEPSIONIS);
  await appUser(TANPA_WP, 'PROFESSIONAL', null);

  await prisma.kcUser.create({
    data: { id: BigInt(PSI), userLogin: `u${PSI}`, userEmail: `u${PSI}@push-routes.test.local`, displayName: 'Uji Push', userRegistered: new Date() },
  });
  await prisma.kcUserMeta.create({ data: { userId: BigInt(PSI), metaKey: 'wp_capabilities', metaValue: 'a:1:{s:15:"kiviCare_doctor";b:1;}' } });
  await prisma.$executeRawUnsafe(
    `INSERT INTO wp_kc_clinics (id, name, email, telephone_no, address, city, status, clinic_admin_id, clinic_logo, created_at)
     VALUES (?, 'Klinik Uji', 'klinik@push-routes.test.local', '0221234567', 'Jl. Uji 1', 'Bandung', 1, 0, 0, NOW())`,
    KLINIK_PSI,
  );
  await prisma.kcDoctorClinicMapping.create({
    data: { id: BigInt(BASE + 900), doctorId: BigInt(PSI), clinicId: BigInt(KLINIK_PSI), createdAt: new Date() },
  });
});
afterAll(wipe);

beforeEach(async () => {
  await prisma.pushSubscription.deleteMany({ where: { wpUserId: inRange } });
  push.sendNotification.mockReset().mockResolvedValue({ statusCode: 201 });
  vi.stubEnv('VAPID_PUBLIC_KEY', KEYS.publicKey);
  vi.stubEnv('VAPID_PRIVATE_KEY', KEYS.privateKey);
  vi.stubEnv('VAPID_SUBJECT', 'https://contoh.test');
});
afterEach(() => vi.unstubAllEnvs());

describe('siapa yang boleh', () => {
  const routes: [string, (o: object) => Promise<{ status: number; json: any }>][] = [
    ['GET public-key', (o) => call(publicKey, { ...o, method: 'GET', path: 'public-key' })],
    ['POST subscriptions', (o) => call(subscribe, { ...o, body: subscription('peran') })],
    ['DELETE subscriptions', (o) => call(unsubscribe, { ...o, method: 'DELETE', hash: hashOf('x') })],
  ];

  it.each(routes)('%s tanpa token → 401', async (_nama, request) => {
    expect((await request({})).status).toBe(401);
  });

  it.each(routes.flatMap(([name, request]) => ['SUPER_ADMIN', 'CLIENT'].map((role) => [name, role, request] as const)))(
    '%s sebagai %s → 403',
    async (_nama, role, request) => {
      const res = await request({ ...asPsi, role });
      expect(res).toMatchObject({ status: 403, json: { code: 'forbidden' } });
      expect(await rows()).toEqual([]);
    },
  );

  it('akun yang belum ditautkan ke WordPress → 403, bukan 500', async () => {
    expect((await call(subscribe, { as: TANPA_WP, body: subscription('a') })).status).toBe(403);
    expect((await call(unsubscribe, { as: TANPA_WP, method: 'DELETE', hash: hashOf('x') })).status).toBe(403);
  });
});

describe('GET public-key', () => {
  const get = () => call(publicKey, { ...asPsi, method: 'GET', path: 'public-key' });

  it('memberi kunci publiknya, tidak pernah kunci rahasianya', async () => {
    const res = await get();
    expect(res).toEqual({ status: 200, json: { data: { publicKey: KEYS.publicKey } } });
  });

  it('null selama env belum dipasang', async () => {
    vi.stubEnv('VAPID_PRIVATE_KEY', '');
    expect(await get()).toEqual({ status: 200, json: { data: { publicKey: null } } });
  });
});

describe('POST subscriptions', () => {
  it('menyimpan perangkat milik pemanggil', async () => {
    const sub = subscription('hp');
    const res = await call(subscribe, {
      ...asPsi,
      // `expirationTime` ikut dalam jawaban browser; tidak dipakai, dan tidak boleh ditolak.
      body: { ...sub, expirationTime: null, userAgent: 'Mozilla/5.0 (iPhone)' },
    });
    expect(res).toEqual({ status: 200, json: { data: { test: null } } });
    const all = await rows();
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({
      wpUserId: BigInt(PSI), role: 'PROFESSIONAL', endpoint: sub.endpoint, endpointHash: hashOf(sub.endpoint),
      p256dh: sub.keys.p256dh, auth: sub.keys.auth, userAgent: 'Mozilla/5.0 (iPhone)',
    });
    expect(push.sendNotification).not.toHaveBeenCalled();
  });

  it('psikolog dalam mode pemilik tetap tercatat sebagai psikolog', async () => {
    const res = await call(subscribe, {
      ...asPsi, body: subscription('pemilik'), headers: { 'x-praktiqu-clinic-id': String(KLINIK_PSI) },
    });
    expect(res.status).toBe(200);
    expect((await rows()).map((r) => r.role)).toEqual(['PROFESSIONAL']);
  });

  it('test: true mengirim satu notifikasi uji ke perangkat itu dan melaporkan hasilnya', async () => {
    const sub = subscription('uji');
    const res = await call(subscribe, { ...asResepsionis, body: { ...sub, test: true } });
    expect(res).toEqual({ status: 200, json: { data: { test: 'sent' } } });
    expect(push.sendNotification).toHaveBeenCalledTimes(1);
    const [to, payload] = push.sendNotification.mock.calls[0];
    expect(to).toEqual({ endpoint: sub.endpoint, keys: sub.keys });
    expect(JSON.parse(payload)).toEqual({
      title: 'Notifikasi aktif', body: 'Kabar jadwal akan muncul di perangkat ini', tag: 'uji', url: '/dashboard/notifikasi/buka',
    });
  });

  it('layanan push menolak: dijawab failed, perangkatnya tetap tersimpan', async () => {
    push.sendNotification.mockRejectedValue(Object.assign(new Error('x'), { statusCode: 500, body: 'sibuk' }));
    expect(await call(subscribe, { ...asPsi, body: { ...subscription('a'), test: true } })).toEqual({
      status: 200, json: { data: { test: 'failed' } },
    });
    expect(await rows()).toHaveLength(1);
  });

  it('perangkatnya sudah tidak berlangganan (410): dijawab failed, barisnya dihapus', async () => {
    push.sendNotification.mockRejectedValue(Object.assign(new Error('x'), { statusCode: 410 }));
    expect((await call(subscribe, { ...asPsi, body: { ...subscription('a'), test: true } })).json).toEqual({ data: { test: 'failed' } });
    expect(await rows()).toEqual([]);
  });

  it('env belum dipasang → 503, tidak ada yang disimpan', async () => {
    vi.stubEnv('VAPID_PUBLIC_KEY', '');
    const res = await call(subscribe, { ...asPsi, body: subscription('a') });
    expect(res).toMatchObject({ status: 503, json: { code: 'push_not_configured' } });
    expect(await rows()).toEqual([]);
  });

  it.each(['https://fcm.googleapis.com.evil.example/x', 'https://evil.example/#fcm.googleapis.com', 'https://169.254.169.254/latest'])(
    '%s bukan layanan push → 422 push_service_unsupported',
    async (endpoint) => {
      const res = await call(subscribe, { ...asPsi, body: { ...subscription('a'), endpoint, test: true } });
      expect(res).toMatchObject({ status: 422, json: { code: 'push_service_unsupported' } });
      expect(await rows()).toEqual([]);
      expect(push.sendNotification).not.toHaveBeenCalled();
    },
  );

  const bytes = (n: number) => randomBytes(n).toString('base64url');
  it.each([
    ['endpoint bukan https', { ...subscription('a'), endpoint: 'http://web.push.apple.com/x' }, 'endpoint'],
    ['endpoint bukan alamat', { ...subscription('a'), endpoint: 'perangkat' }, 'endpoint'],
    ['endpoint terlalu panjang', { ...subscription('a'), endpoint: endpointOf('x'.repeat(2048)) }, 'endpoint'],
    ['p256dh 64 bita', { ...subscription('a'), keys: { p256dh: bytes(64), auth: bytes(16) } }, 'keys.p256dh'],
    ['auth 15 bita', { ...subscription('a'), keys: { ...subscription('a').keys, auth: bytes(15) } }, 'keys.auth'],
    ['tanpa kunci', { endpoint: endpointOf('a') }, 'keys'],
  ])('%s → 422 dengan nama kolomnya', async (_nama, body, field) => {
    const res = await call(subscribe, { ...asPsi, body });
    expect(res).toMatchObject({ status: 422, json: { code: 'validation_failed' } });
    expect(Object.keys(res.json.fields)).toEqual([field]);
    expect(await rows()).toEqual([]);
  });

  it('badan bukan JSON → 400', async () => {
    expect(await call(subscribe, { ...asPsi, body: '{' })).toMatchObject({ status: 400, json: { code: 'invalid_json' } });
  });
});

describe('DELETE subscriptions/{hash}', () => {
  const remove = (who: object, hash: string) => call(unsubscribe, { ...who, method: 'DELETE', hash });

  it('menghapus perangkat milik sendiri saja', async () => {
    const mine = subscription('punya-psi');
    const theirs = subscription('punya-resepsionis');
    await call(subscribe, { ...asPsi, body: mine });
    await call(subscribe, { ...asResepsionis, body: theirs });

    expect(await remove(asPsi, hashOf(theirs.endpoint))).toEqual({ status: 204, json: null });
    expect((await rows()).map((r) => r.endpoint)).toEqual([mine.endpoint, theirs.endpoint]);

    expect((await remove(asPsi, hashOf(mine.endpoint))).status).toBe(204);
    expect((await rows()).map((r) => r.endpoint)).toEqual([theirs.endpoint]);
  });

  it('perangkat yang sudah tidak ada tetap 204, dan berjalan juga saat env kosong', async () => {
    const mine = subscription('a');
    await call(subscribe, { ...asPsi, body: mine });
    vi.stubEnv('VAPID_PUBLIC_KEY', '');
    expect((await remove(asPsi, hashOf(mine.endpoint))).status).toBe(204);
    expect(await rows()).toEqual([]);
    expect((await remove(asPsi, hashOf(mine.endpoint))).status).toBe(204);
  });

  it.each(['abc', `${'a'.repeat(63)}g`, 'A'.repeat(64), `${'a'.repeat(64)}0`])('hash %s → 404', async (hash) => {
    expect(await remove(asPsi, hash)).toMatchObject({ status: 404, json: { code: 'not_found' } });
  });
});
