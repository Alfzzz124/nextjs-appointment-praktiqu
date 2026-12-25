/**
 * Pengirim notifikasi (spec 2026-12-24-notifikasi-push §11).
 *
 * Yang diganti hanya permintaan jaringannya. Argumennya dilewatkan ke pustaka aslinya, lalu isinya
 * didekripsi dengan kunci perangkat tiruan: yang diperiksa adalah apa yang benar-benar diterima HP.
 */
import { createECDH, randomBytes, type ECDH } from 'node:crypto';
import { createRequire } from 'node:module';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const push = vi.hoisted(() => ({ sendNotification: vi.fn() }));
vi.mock('web-push', async (orig) => {
  const real = await orig<typeof import('web-push')>();
  return { ...real, default: { ...(real as unknown as { default: object }).default, sendNotification: push.sendNotification } };
});
const store = vi.hoisted(() => ({ removeDevicesById: vi.fn() }));
vi.mock('@/services/push/store', () => store);
const log = vi.hoisted(() => ({ logging: { activity: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock('@/lib/logging', () => log);

import webpush, { type RequestOptions } from 'web-push';
import { deliver, sendToDevice, type PushMessage } from '@/services/push/send';
import type { PushDevice } from '@/services/push/store';
import type { PushConfig } from '@/services/push/vapid';

const ece = createRequire(createRequire(import.meta.url).resolve('web-push'))('http_ece') as {
  decrypt(body: Buffer, p: { version: string; privateKey: ECDH; authSecret: Buffer }): Buffer;
};

const CFG: PushConfig = { ...webpush.generateVAPIDKeys(), subject: 'https://contoh.test' };
const phone = createECDH('prime256v1');
const PHONE_PUBLIC = phone.generateKeys();
const PHONE_AUTH = randomBytes(16);

const device = (over: Partial<PushDevice> = {}): PushDevice => ({
  id: 7n,
  wpUserId: 34,
  role: 'PROFESSIONAL',
  endpoint: 'https://web.push.apple.com/rahasia-perangkat',
  p256dh: PHONE_PUBLIC.toString('base64url'),
  auth: PHONE_AUTH.toString('base64url'),
  ...over,
});
const MESSAGE: PushMessage = {
  title: 'Booking baru',
  body: 'Jumat, 25 Des · 10:00 WIB',
  tag: 'sesi-901',
  url: '/dashboard/notifikasi/buka?ke=janji&id=901',
  ttlSeconds: 3600,
};

/** Permintaan HTTP yang dibuat pustaka aslinya dari argumen yang kami berikan. */
function request() {
  const [subscription, payload, options] = push.sendNotification.mock.calls[0] as [webpush.PushSubscription, string, RequestOptions];
  const r = webpush.generateRequestDetails(subscription, payload, options);
  const body = r.body as unknown as Buffer;
  return {
    endpoint: r.endpoint,
    headers: r.headers as Record<string, string | number>,
    // Tidak ada di definisi tipenya, tetapi inilah yang diteruskan pustakanya ke https.request.
    agent: (r as unknown as { agent?: { options: object } }).agent,
    size: body.length,
    json: JSON.parse(ece.decrypt(body, { version: 'aes128gcm', privateKey: phone, authSecret: PHONE_AUTH }).toString('utf8')),
  };
}
const httpError = (statusCode: number, body = '') => Object.assign(new Error('Received unexpected response code'), { statusCode, body });

beforeEach(() => {
  vi.clearAllMocks();
  push.sendNotification.mockResolvedValue({ statusCode: 201 });
  store.removeDevicesById.mockResolvedValue(undefined);
});
afterEach(() => vi.useRealTimers());

describe('sendToDevice', () => {
  it('perangkat menerima judul, isi, tag, dan tujuannya; layanan push menerima TTL, urgensi, dan tanda tangan', async () => {
    expect(await sendToDevice(CFG, device(), MESSAGE)).toBe('sent');
    const r = request();
    expect(r.endpoint).toBe('https://web.push.apple.com/rahasia-perangkat');
    expect(r.json).toEqual({
      title: 'Booking baru',
      body: 'Jumat, 25 Des · 10:00 WIB',
      tag: 'sesi-901',
      url: '/dashboard/notifikasi/buka?ke=janji&id=901',
    });
    expect(r.headers).toMatchObject({ TTL: 3600, Urgency: 'high', 'Content-Encoding': 'aes128gcm' });
    const jwt = String(r.headers.Authorization).match(/^vapid t=([\w-]+\.[\w-]+\.[\w-]+), k=/)![1];
    expect(JSON.parse(Buffer.from(jwt.split('.')[1], 'base64url').toString())).toMatchObject({
      aud: 'https://web.push.apple.com',
      sub: 'https://contoh.test',
    });
    // Google hanya menyimpan empat kabar ber-Topic untuk HP yang mati, sisanya dibuang.
    expect(r.headers).not.toHaveProperty('Topic');
    expect(log.logging.warn).not.toHaveBeenCalled();
  });

  // Bawaan Node 250 ms. Server Apple lebih jauh dari itu, jadi semua alamatnya dianggap mati dan iPhone
  // tidak pernah menerima kabar: 11 dari 12 percobaan gagal (diukur dari komputer pengembang 2026-12-25).
  it('tiap alamat layanan push diberi 3 detik untuk tersambung', async () => {
    await sendToDevice(CFG, device(), MESSAGE);
    expect(request().agent?.options).toMatchObject({ autoSelectFamilyAttemptTimeout: 3000 });
  });

  it('nama psikolog dan klinik sepanjang apa pun tetap di bawah batas 4 KB', async () => {
    const { toClinic, withClinicName } = await import('@/services/push/messages');
    const text = withClinicName(toClinic.refund('Jumat, 25 Des · 10:00 WIB', '👩🏽‍⚕️'.repeat(200), { kind: 'cancelled', by: 'psikolog' }), '🏥'.repeat(200));
    await sendToDevice(CFG, device(), { ...MESSAGE, ...text });
    expect(request().size).toBeLessThan(4096);
  });

  it.each([404, 410])('%i: perangkatnya sudah tidak ada, barisnya dihapus', async (status) => {
    push.sendNotification.mockRejectedValue(httpError(status));
    expect(await sendToDevice(CFG, device(), MESSAGE)).toBe('gone');
    expect(store.removeDevicesById).toHaveBeenCalledWith([7n]);
  });

  it('gagal menghapus baris yang mati tidak menggagalkan apa pun', async () => {
    push.sendNotification.mockRejectedValue(httpError(410));
    store.removeDevicesById.mockRejectedValue(new Error('basis data sibuk'));
    expect(await sendToDevice(CFG, device(), MESSAGE)).toBe('gone');
    expect(log.logging.warn).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['403', httpError(403, '{"reason":"BadJwtToken"}'), { status: 403, detail: '{"reason":"BadJwtToken"}' }],
    ['413', httpError(413), { status: 413 }],
    ['429', httpError(429), { status: 429 }],
    ['500', httpError(500), { status: 500 }],
    ['jaringan putus', new Error('getaddrinfo ENOTFOUND web.push.apple.com'), { status: null, detail: 'getaddrinfo ENOTFOUND web.push.apple.com' }],
    // Bentuk galat Node bila semua alamat gagal: pesannya kosong, sebabnya hanya ada di kodenya.
    ['semua alamat gagal', Object.assign(new Error(''), { name: 'AggregateError', code: 'ETIMEDOUT' }), { status: null, detail: 'ETIMEDOUT' }],
  ])('%s: dicatat dengan host dan sebabnya, barisnya dibiarkan', async (_nama, err, expected) => {
    push.sendNotification.mockRejectedValue(err);
    expect(await sendToDevice(CFG, device(), MESSAGE)).toBe('failed');
    expect(store.removeDevicesById).not.toHaveBeenCalled();
    expect(log.logging.warn).toHaveBeenCalledTimes(1);
    expect(log.logging.warn.mock.calls[0][1]).toMatchObject({ metadata: { host: 'web.push.apple.com', wpUserId: 34, ...expected } });
    // Endpoint lengkapnya adalah kunci ke perangkat itu; catatan dibaca lebih banyak orang.
    expect(JSON.stringify(log.logging.warn.mock.calls)).not.toContain('rahasia-perangkat');
  });

  it('layanan push yang tidak pernah menjawab dianggap gagal setelah 10 detik', async () => {
    vi.useFakeTimers();
    push.sendNotification.mockReturnValue(new Promise(() => {}));
    const outcome = sendToDevice(CFG, device(), MESSAGE);
    await vi.advanceTimersByTimeAsync(9_900);
    expect(log.logging.warn).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(200);
    expect(await outcome).toBe('failed');
  });

  it('endpoint tersimpan yang tidak ada di daftar host tidak pernah dipanggil', async () => {
    expect(await sendToDevice(CFG, device({ endpoint: 'https://10.0.0.1/rahasia-perangkat' }), MESSAGE)).toBe('failed');
    expect(push.sendNotification).not.toHaveBeenCalled();
    expect(JSON.stringify(log.logging.warn.mock.calls)).not.toContain('rahasia-perangkat');
  });

  it('kunci perangkat yang rusak hanya menggagalkan perangkat itu', async () => {
    push.sendNotification.mockImplementation((...a: Parameters<typeof webpush.generateRequestDetails>) => {
      try {
        webpush.generateRequestDetails(...a);
        return Promise.resolve({ statusCode: 201 });
      } catch (err) {
        return Promise.reject(err);
      }
    });
    const notOnCurve = Buffer.concat([Buffer.from([4]), Buffer.alloc(64, 1)]).toString('base64url');
    expect(await sendToDevice(CFG, device({ p256dh: notOnCurve }), MESSAGE)).toBe('failed');
  });
});

describe('deliver', () => {
  const event = { kind: 'booking', resource: 'session', resourceId: '901' };

  it('ke semua perangkat sekaligus, lalu satu catatan berisi hasilnya', async () => {
    push.sendNotification
      .mockResolvedValueOnce({ statusCode: 201 })
      .mockRejectedValueOnce(httpError(410))
      .mockRejectedValueOnce(httpError(500))
      .mockResolvedValueOnce({ statusCode: 201 });
    await deliver(CFG, event, [1n, 2n, 3n, 4n].map((id) => ({ device: device({ id }), message: MESSAGE })));
    expect(push.sendNotification).toHaveBeenCalledTimes(4);
    expect(log.logging.activity).toHaveBeenCalledTimes(1);
    expect(log.logging.activity).toHaveBeenCalledWith('push.sent', {
      resource: 'session',
      resourceId: '901',
      metadata: { kind: 'booking', sent: 2, gone: 1, failed: 1 },
    });
  });

  it('tanpa penerima: tidak ada kiriman dan tidak ada catatan', async () => {
    await deliver(CFG, event, []);
    expect(push.sendNotification).not.toHaveBeenCalled();
    expect(log.logging.activity).not.toHaveBeenCalled();
  });
});
