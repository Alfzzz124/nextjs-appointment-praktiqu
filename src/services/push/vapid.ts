/**
 * Kunci VAPID: tanda pengenal server ini di hadapan layanan push (spec 2026-12-24-notifikasi-push §11).
 *
 * Kuncinya hanya ada di env server. Kosong berarti seluruh fitur mati, dan mengosongkannya lagi
 * mematikannya tanpa rilis. Kunci yang salah pasang diperlakukan sama dengan kosong, supaya dashboard
 * tidak menawarkan notifikasi yang tidak akan pernah sampai.
 */
import { createECDH } from 'node:crypto';
import webpush from 'web-push';
import { logging } from '@/lib/logging';
import { getPublicAppUrl } from '@/lib/public-url';
import { decodedBytes } from './endpoint';

export interface PushConfig {
  publicKey: string;
  privateKey: string;
  subject: string;
}

/** Hasil pemeriksaan env terakhir. Isi env yang sama tidak diperiksa, dan tidak dicatat, dua kali. */
let last: { key: string; config: PushConfig | null } | null = null;

/** Kunci yang terpasang, atau null bila belum ada atau tidak sah. Dibaca saat dipanggil. */
export function pushConfig(): PushConfig | null {
  const publicKey = process.env.VAPID_PUBLIC_KEY?.trim() ?? '';
  const privateKey = process.env.VAPID_PRIVATE_KEY?.trim() ?? '';
  if (!publicKey || !privateKey) return null;
  const subject = process.env.VAPID_SUBJECT?.trim() || getPublicAppUrl();

  const key = JSON.stringify([publicKey, privateKey, subject]);
  if (last?.key !== key) {
    const problem = configProblem(publicKey, privateKey, subject);
    last = { key, config: problem ? null : { publicKey, privateKey, subject } };
    if (problem) void logging.error(`push: env tidak sah, notifikasi dimatikan: ${problem}`, undefined, { resource: 'push' });
  }
  return last.config;
}

/** Yang salah dari kunci ini, tanpa menyebut isinya. Null bila sah. */
function configProblem(publicKey: string, privateKey: string, subject: string): string | null {
  const pub = decodedBytes(publicKey);
  const priv = decodedBytes(privateKey);
  if (pub?.length !== 65) return 'VAPID_PUBLIC_KEY harus 65 bita base64url';
  if (priv?.length !== 32) return 'VAPID_PRIVATE_KEY harus 32 bita base64url';
  try {
    const ecdh = createECDH('prime256v1');
    ecdh.setPrivateKey(priv);
    if (!ecdh.getPublicKey().equals(pub)) return 'VAPID_PUBLIC_KEY bukan pasangan VAPID_PRIVATE_KEY';
  } catch {
    return 'VAPID_PRIVATE_KEY bukan kunci P-256';
  }
  try {
    if (['https:', 'mailto:'].includes(new URL(subject).protocol)) return null;
  } catch {
    // Bukan alamat sama sekali: kalimat yang sama berlaku.
  }
  return 'VAPID_SUBJECT (atau APP_PUBLIC_URL) harus diawali https: atau mailto:';
}

const REUSE_MS = 6 * 3600_000;
const VALID_SECONDS = 12 * 3600;
/** Jauh di atas jumlah layanan push yang ada; hanya penjaga supaya subdomain karangan tidak menumpuk. */
const MAX_SIGNATURES = 100;

const signatures = new Map<string, { header: string; madeAt: number }>();

/**
 * Header Authorization untuk satu layanan push. Dipakai ulang 6 jam karena Apple menolak tanda
 * tangan yang dibuat ulang terlalu sering; berlaku 12 jam, jadi yang dipakai ulang tidak pernah basi.
 */
export function vapidAuthorization(cfg: PushConfig, origin: string, now: number = Date.now()): string {
  const key = JSON.stringify([cfg.publicKey, cfg.subject, origin]);
  const known = signatures.get(key);
  if (known && now - known.madeAt < REUSE_MS) return known.header;

  const { Authorization } = webpush.getVapidHeaders(
    origin,
    cfg.subject,
    cfg.publicKey,
    cfg.privateKey,
    'aes128gcm',
    Math.floor(now / 1000) + VALID_SECONDS,
  );
  if (signatures.size >= MAX_SIGNATURES) signatures.clear();
  signatures.set(key, { header: Authorization, madeAt: now });
  return Authorization;
}
