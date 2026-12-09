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
 */
import { createHash, createHmac } from 'node:crypto';
import { signAppointmentToken, verifyAppointmentToken } from '@/lib/public/appointment-token';

const DOMAIN = 'praktiqu-package-schedule.v1';
const PAY_PREFIX = 'pkg:';
const PURCHASE_ID_RE = /^[a-z0-9]{10,40}$/;

export const SCHEDULE_TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;

/** Dibaca per panggilan: mengimpor modul ini tidak boleh menggagalkan build tanpa env. */
function secret(): string {
  const s = process.env.AUTH_SECRET;
  if (!s && process.env.NODE_ENV === 'production') throw new Error('AUTH_SECRET must be set in production');
  return s ?? 'dev-secret-change-me';
}

export function scheduleTokenFor(purchaseId: string): string {
  return createHmac('sha256', secret()).update(`${DOMAIN}.${purchaseId}`).digest('base64url');
}

export function hashScheduleToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

export function signPackagePaymentToken(purchaseId: string): string {
  return signAppointmentToken(PAY_PREFIX + purchaseId);
}

export function verifyPackagePaymentToken(token: string): string | null {
  const raw = verifyAppointmentToken(token);
  if (!raw || !raw.startsWith(PAY_PREFIX)) return null;
  const id = raw.slice(PAY_PREFIX.length);
  return PURCHASE_ID_RE.test(id) ? id : null;
}
