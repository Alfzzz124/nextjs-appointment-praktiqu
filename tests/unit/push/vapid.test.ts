/**
 * Kunci VAPID dari env (spec 2026-12-24-notifikasi-push §11). Kosong berarti seluruh fitur
 * mati; kunci yang salah pasang diperlakukan sama, dan dicatat sekali saja.
 */
import { generateKeyPairSync } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const log = vi.hoisted(() => ({ logging: { error: vi.fn(), warn: vi.fn(), activity: vi.fn() } }));
vi.mock('@/lib/logging', () => log);

import { pushConfig, vapidAuthorization, type PushConfig } from '@/services/push/vapid';

/** Sepasang kunci sungguhan, dibuat saat tes jalan. Tidak ada kunci yang tersimpan di repo. */
function keyPair(): { publicKey: string; privateKey: string } {
  const jwk = generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey.export({ format: 'jwk' });
  const point = Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x!, 'base64url'), Buffer.from(jwk.y!, 'base64url')]);
  return { publicKey: point.toString('base64url'), privateKey: jwk.d! };
}

const A = keyPair();
const B = keyPair();
const NAMES = ['VAPID_PUBLIC_KEY', 'VAPID_PRIVATE_KEY', 'VAPID_SUBJECT', 'APP_PUBLIC_URL'] as const;
const saved = Object.fromEntries(NAMES.map((n) => [n, process.env[n]]));

function env(values: Partial<Record<(typeof NAMES)[number], string>>): void {
  for (const n of NAMES) {
    if (values[n] === undefined) delete process.env[n];
    else process.env[n] = values[n];
  }
}

beforeEach(() => vi.clearAllMocks());
afterEach(() => {
  for (const n of NAMES) {
    if (saved[n] === undefined) delete process.env[n];
    else process.env[n] = saved[n];
  }
});

describe('pushConfig', () => {
  it('tes tidak pernah berjalan dengan kunci sungguhan', () => {
    expect(process.env.VAPID_PUBLIC_KEY).toBeUndefined();
    expect(process.env.VAPID_PRIVATE_KEY).toBeUndefined();
  });

  it('mati tanpa catatan apa pun selama env kosong atau salah satunya dikosongkan', () => {
    env({});
    expect(pushConfig()).toBeNull();
    env({ VAPID_PUBLIC_KEY: A.publicKey, VAPID_PRIVATE_KEY: '', VAPID_SUBJECT: 'https://contoh.test' });
    expect(pushConfig()).toBeNull();
    expect(log.logging.error).not.toHaveBeenCalled();
  });

  it('membaca env saat dipanggil, dan memotong spasi yang ikut tertempel', () => {
    env({ VAPID_PUBLIC_KEY: ` ${A.publicKey}\n`, VAPID_PRIVATE_KEY: `${A.privateKey} `, VAPID_SUBJECT: 'mailto:push@contoh.test' });
    expect(pushConfig()).toEqual({ ...A, subject: 'mailto:push@contoh.test' });
    env({ VAPID_PUBLIC_KEY: B.publicKey, VAPID_PRIVATE_KEY: B.privateKey, VAPID_SUBJECT: 'https://contoh.test' });
    expect(pushConfig()).toEqual({ ...B, subject: 'https://contoh.test' });
  });

  it('tanpa VAPID_SUBJECT memakai alamat publik aplikasinya', () => {
    env({ VAPID_PUBLIC_KEY: A.publicKey, VAPID_PRIVATE_KEY: A.privateKey, APP_PUBLIC_URL: 'https://app.contoh.test/' });
    expect(pushConfig()?.subject).toBe('https://app.contoh.test');
  });

  it.each([
    ['kunci publik dan privat bukan pasangan', { VAPID_PUBLIC_KEY: A.publicKey, VAPID_PRIVATE_KEY: B.privateKey, VAPID_SUBJECT: 'https://contoh.test' }],
    ['kunci tertukar', { VAPID_PUBLIC_KEY: A.privateKey, VAPID_PRIVATE_KEY: A.publicKey, VAPID_SUBJECT: 'https://contoh.test' }],
    ['kunci publik terpotong', { VAPID_PUBLIC_KEY: A.publicKey.slice(0, -4), VAPID_PRIVATE_KEY: A.privateKey, VAPID_SUBJECT: 'https://contoh.test' }],
    ['kunci privat nol', { VAPID_PUBLIC_KEY: A.publicKey, VAPID_PRIVATE_KEY: Buffer.alloc(32).toString('base64url'), VAPID_SUBJECT: 'https://contoh.test' }],
    ['subjek http', { VAPID_PUBLIC_KEY: A.publicKey, VAPID_PRIVATE_KEY: A.privateKey, VAPID_SUBJECT: 'http://contoh.test' }],
    ['subjek bukan alamat', { VAPID_PUBLIC_KEY: A.publicKey, VAPID_PRIVATE_KEY: A.privateKey, VAPID_SUBJECT: 'tim praktiqu' }],
  ])('diperlakukan belum dipasang, dan dicatat sekali: %s', (_nama, values) => {
    env(values);
    expect(pushConfig()).toBeNull();
    expect(pushConfig()).toBeNull();
    expect(log.logging.error).toHaveBeenCalledTimes(1);
    // Catatan masuk ke basis data; kuncinya tidak boleh ikut.
    expect(JSON.stringify(log.logging.error.mock.calls)).not.toContain(values.VAPID_PRIVATE_KEY);
  });
});

describe('vapidAuthorization', () => {
  const cfg: PushConfig = { ...A, subject: 'https://contoh.test' };
  const HOUR = 3600_000;
  const claims = (header: string) => JSON.parse(Buffer.from(header.split('.')[1], 'base64url').toString('utf8'));

  it('menandatangani untuk satu layanan push, berlaku 12 jam', () => {
    const now = Date.now();
    const header = vapidAuthorization(cfg, 'https://web.push.apple.com', now);
    expect(header).toMatch(/^vapid t=[\w-]+\.[\w-]+\.[\w-]+, k=/);
    expect(header.endsWith(`k=${A.publicKey}`)).toBe(true);
    expect(claims(header)).toEqual({
      aud: 'https://web.push.apple.com',
      sub: 'https://contoh.test',
      exp: Math.floor(now / 1000) + 12 * 3600,
    });
  });

  it('dipakai ulang sampai 6 jam, lalu dibuat baru (Apple menolak yang terlalu sering diganti)', () => {
    const now = Date.now();
    const origin = 'https://ulang.push.apple.com';
    const first = vapidAuthorization(cfg, origin, now);
    expect(vapidAuthorization(cfg, origin, now + 6 * HOUR - 1000)).toBe(first);
    expect(vapidAuthorization(cfg, origin, now + 6 * HOUR + 1000)).not.toBe(first);
  });

  it('terpisah per layanan push dan per kunci', () => {
    const now = Date.now();
    const apple = vapidAuthorization(cfg, 'https://web.push.apple.com', now);
    expect(claims(vapidAuthorization(cfg, 'https://fcm.googleapis.com', now)).aud).toBe('https://fcm.googleapis.com');
    expect(vapidAuthorization({ ...B, subject: cfg.subject }, 'https://web.push.apple.com', now)).not.toBe(apple);
  });
});
