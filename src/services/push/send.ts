/**
 * Mengirim notifikasi ke layanan push (spec 2026-12-24-notifikasi-push §11). Satu-satunya pemanggil
 * `web-push`, yang mengenkripsi isinya dengan kunci perangkat: layanan push tidak bisa membacanya.
 *
 * Tidak ada yang melempar dari sini, dan tidak ada yang dikirim ulang. Email tetap jalur utamanya.
 */
import https from 'node:https';
import webpush from 'web-push';
import { logging } from '@/lib/logging';
import { checkPushEndpoint } from './endpoint';
import type { Text } from './messages';
import { removeDevicesById, type PushDevice } from './store';
import { vapidAuthorization, type PushConfig } from './vapid';

export interface PushMessage extends Text {
  /** Kabar terbaru dengan tag yang sama menggantikan yang lama di layar HP. */
  tag: string;
  /** Halaman yang dibuka saat diketuk. Selalu path, tidak pernah alamat lengkap. */
  url: string;
  /** Berapa lama layanan push menyimpannya untuk HP yang sedang mati. */
  ttlSeconds: number;
}

/** `gone`: perangkatnya sudah tidak berlangganan, dan barisnya sudah dihapus. */
export type DeliveryOutcome = 'sent' | 'gone' | 'failed';

const TIMEOUT_MS = 10_000;

/**
 * Bawaan Node hanya memberi 250 ms untuk membuka sambungan ke tiap alamat. Server Apple bisa lebih
 * jauh dari itu: semua alamatnya lalu dianggap mati, dan iPhone tidak pernah menerima kabar.
 */
const agent = new https.Agent({ autoSelectFamilyAttemptTimeout: 3_000 });

/** Batas untuk seluruh permintaan. `timeout` milik web-push hanya menghitung soket yang diam. */
async function withinTimeout<T>(work: Promise<T>): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const limit = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('tidak dijawab dalam 10 detik')), TIMEOUT_MS);
  });
  try {
    return await Promise.race([work, limit]);
  } finally {
    clearTimeout(timer);
  }
}

/** Kirim ke satu perangkat. Perangkat yang dinyatakan mati (404 atau 410) dihapus barisnya. */
export async function sendToDevice(cfg: PushConfig, device: PushDevice, message: PushMessage): Promise<DeliveryOutcome> {
  // Diperiksa lagi: barisnya bisa disimpan sebelum daftar hostnya berubah.
  const target = checkPushEndpoint(device.endpoint);
  if (!target.ok) {
    await warnFailure(device, null, null, 'endpoint di luar daftar host');
    return 'failed';
  }
  const { href, origin, host } = target.url;
  const { title, body, tag, url } = message;
  try {
    await withinTimeout(
      webpush.sendNotification(
        { endpoint: href, keys: { p256dh: device.p256dh, auth: device.auth } },
        JSON.stringify({ title, body, tag, url }),
        {
          TTL: Math.floor(message.ttlSeconds),
          // Tanpa ini Android menunda kabarnya sampai HP-nya dipakai lagi.
          urgency: 'high',
          timeout: TIMEOUT_MS,
          agent,
          // Tanda tangannya kami pakai ulang sendiri (vapid.ts); null mencegah web-push membuat yang baru.
          vapidDetails: null,
          headers: { Authorization: vapidAuthorization(cfg, origin) },
        },
      ),
    );
    return 'sent';
  } catch (err) {
    const { statusCode: status = null, body: answer, message: reason, code } = err as {
      statusCode?: number; body?: string; message?: string; code?: string;
    };
    if (status === 404 || status === 410) {
      await removeDevicesById([device.id]).catch((e: Error) => warnFailure(device, host, status, `barisnya gagal dihapus: ${e.message}`));
      return 'gone';
    }
    await warnFailure(device, host, status, answer || reason || code || String(err));
    return 'failed';
  }
}

/** Host saja, tidak pernah endpoint lengkapnya: siapa pun yang mengetahuinya bisa menyasar perangkat itu. */
async function warnFailure(device: PushDevice, host: string | null, status: number | null, detail: string): Promise<void> {
  await logging.warn('push: notifikasi gagal dikirim', {
    resource: 'push',
    resourceId: String(device.id),
    metadata: { host, status, wpUserId: device.wpUserId, detail: detail.slice(0, 200) },
  });
}

/** Kirim satu kejadian ke semua perangkat penerimanya sekaligus, lalu catat hasilnya dalam satu baris. */
export async function deliver(
  cfg: PushConfig,
  event: { kind: string; resource: string; resourceId: string },
  items: { device: PushDevice; message: PushMessage }[],
): Promise<void> {
  if (items.length === 0) return;
  const outcomes = await Promise.all(items.map(({ device, message }) => sendToDevice(cfg, device, message)));
  const count = (o: DeliveryOutcome) => outcomes.filter((x) => x === o).length;
  await logging.activity('push.sent', {
    resource: event.resource,
    resourceId: event.resourceId,
    metadata: { kind: event.kind, sent: count('sent'), gone: count('gone'), failed: count('failed') },
  });
}
