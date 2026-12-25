/**
 * Alamat push yang boleh kami panggil (spec 2026-12-24-notifikasi-push §10).
 *
 * Endpoint dibuat browser dan dikirim ke kami, lalu server ini memanggilnya. Tanpa daftar host,
 * siapa pun yang punya akun bisa menyuruh server memanggil alamat pilihannya. Murni: tidak
 * menyentuh basis data atau jaringan. Diperiksa saat menyimpan dan sekali lagi sebelum mengirim.
 */
import { createHash } from 'node:crypto';

export const MAX_ENDPOINT_LENGTH = 2048;

/** Chrome dan turunannya (dua host), lalu Firefox. */
const HOSTS = new Set(['fcm.googleapis.com', 'jmt17.google.com', 'updates.push.services.mozilla.com']);
/** Safari dan Edge memakai subdomain yang berganti-ganti. Titik di depan wajib ada. */
const HOST_SUFFIXES = ['.push.apple.com', '.notify.windows.com'];

export type EndpointCheck = { ok: true; url: URL } | { ok: false; reason: 'invalid' | 'unsupported' };

export function checkPushEndpoint(raw: string): EndpointCheck {
  if (typeof raw !== 'string' || raw.length > MAX_ENDPOINT_LENGTH) return { ok: false, reason: 'invalid' };
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return { ok: false, reason: 'invalid' };
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.port) return { ok: false, reason: 'invalid' };
  // Host hasil parsing, bukan potongan teksnya: `https://evil.example/#fcm.googleapis.com` memuat nama yang sah.
  const host = url.hostname;
  if (!HOSTS.has(host) && !HOST_SUFFIXES.some((s) => host.endsWith(s))) return { ok: false, reason: 'unsupported' };
  return { ok: true, url };
}

/** Kunci unik satu perangkat: sha256 heksadesimal dari teks mentahnya. Laravel menghitung hash yang sama. */
export function endpointHash(endpoint: string): string {
  return createHash('sha256').update(endpoint, 'utf8').digest('hex');
}

/** Isi teks base64url, atau null bila memuat karakter lain. `Buffer.from` sendiri membuang yang tidak dikenalnya. */
export function decodedBytes(value: string): Buffer | null {
  return /^[A-Za-z0-9_-]*$/.test(value) ? Buffer.from(value, 'base64url') : null;
}
