// src/lib/public/package-token.ts
/**
 * Dua token paket sesi (spec 2026-12-08 §3, §4).
 *
 * Token tautan penjadwalan: HMAC-SHA256 atas id pembelian dengan AUTH_SECRET, 32 byte
 * base64url. Deterministik, supaya email lunas (dikirim proses webhook) dan halaman kembali
 * dari checkout bisa menyusun tautan yang sama tanpa menyimpan token mentah — DB hanya
 * menyimpan sha256-nya (`scheduleTokenHash`). Lihat "Keputusan terbuka 1" di rencana fase 2.
 *
 * Token pembayaran: pola signAppointmentToken dengan awalan `pkg:`, jadi tidak pernah lolos
 * sebagai token janji temu (yang harus angka) dan sebaliknya.
 *
 * Bentuknya `base64url("pkg:<id>") . <tanda tangan 43 karakter><detik terbit>`. Segmen pertama
 * harus tetap hanya `pkg:<id>` karena FE Laravel yang live membaca id pembelian dari sana
 * (PaketApi::idDariToken), jadi waktu terbit menumpang di segmen kedua. Tanda tangannya atas
 * `pkg:<id>:<detik>`, sehingga waktunya tidak bisa diubah atau dibuang. Token lama (fase 2)
 * segmen keduanya tepat 43 karakter, tanpa waktu.
 */
import { createHash, createHmac } from 'node:crypto';
import { signAppointmentToken, verifyAppointmentToken } from '@/lib/public/appointment-token';

const DOMAIN = 'praktiqu-package-schedule.v1';
const PAY_PREFIX = 'pkg:';
const PURCHASE_ID_RE = /^[a-z0-9]{10,40}$/;
const SIG_LENGTH = 43; // HMAC-SHA256 dalam base64url
const ISSUED_AT_RE = /^[1-9]\d{0,11}$/;

export const SCHEDULE_TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;

/** Dibaca per panggilan: mengimpor modul ini tidak boleh menggagalkan build tanpa env. */
function secret(): string {
  const s = process.env.AUTH_SECRET;
  if (!s && process.env.NODE_ENV === 'production') throw new Error('AUTH_SECRET must be set in production');
  return s ?? 'dev-secret-change-me';
}

function encodeSegment(value: string): string {
  return Buffer.from(value, 'utf8').toString('base64url');
}

export function scheduleTokenFor(purchaseId: string): string {
  return createHmac('sha256', secret()).update(`${DOMAIN}.${purchaseId}`).digest('base64url');
}

export function hashScheduleToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export type PackagePaymentToken = { purchaseId: string; issuedAt: Date | null };

/**
 * Token pembayaran `pt` dengan waktu terbit (detik Unix). Umurnya diputuskan isPayTokenExpired
 * (policy.ts), bukan di sini.
 */
export function signPackagePaymentToken(purchaseId: string, issuedAt: Date = new Date()): string {
  const seconds = Math.floor(issuedAt.getTime() / 1000);
  const sig = signAppointmentToken(`${PAY_PREFIX}${purchaseId}:${seconds}`).split('.')[1];
  return `${encodeSegment(PAY_PREFIX + purchaseId)}.${sig}${seconds}`;
}

/** Isi token pembayaran. issuedAt null = token lama (terbit sebelum fase 3) tanpa waktu terbit. */
export function readPackagePaymentToken(token: string): PackagePaymentToken | null {
  const [head, tail, ...rest] = token.split('.');
  if (tail === undefined || rest.length > 0) return null;
  const raw = Buffer.from(head, 'base64url').toString('utf8');
  if (encodeSegment(raw) !== head || !raw.startsWith(PAY_PREFIX)) return null;
  const purchaseId = raw.slice(PAY_PREFIX.length);
  if (!PURCHASE_ID_RE.test(purchaseId)) return null;

  const sig = tail.slice(0, SIG_LENGTH);
  const seconds = tail.slice(SIG_LENGTH);
  if (seconds !== '' && !ISSUED_AT_RE.test(seconds)) return null;
  const signed = seconds === '' ? raw : `${raw}:${seconds}`;
  // Disusun ulang ke bentuk signAppointmentToken: perbandingan tetap waktu-konstan, rahasia tetap satu tempat.
  if (verifyAppointmentToken(`${encodeSegment(signed)}.${sig}`) === null) return null;
  return { purchaseId, issuedAt: seconds === '' ? null : new Date(Number(seconds) * 1000) };
}

/** Id pembelian dari token sah, tanpa memeriksa umur. */
export function verifyPackagePaymentToken(token: string): string | null {
  return readPackagePaymentToken(token)?.purchaseId ?? null;
}
