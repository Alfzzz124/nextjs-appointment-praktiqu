// src/app/api/v1/public/package-purchases/route.ts
/**
 * POST /api/v1/public/package-purchases — klien membeli paket (spec 2026-12-08 §3).
 * `Idempotency-Key` opsional, seperti booking publik: kiriman ulang yang sama mengembalikan
 * pembelian yang sama. Kuncinya diberi awalan `paket:` di tabel yang sama.
 */
import { NextRequest, NextResponse } from 'next/server';
import { clientIpOrNull } from '@/lib/client-ip';
import { conflict, notFound, serviceUnavailable, tooManyRequests, validationError } from '@/lib/problem-details';
import { createRateLimiter, tupleKey } from '@/lib/rate-limit';
import { createPurchaseSchema } from '@/services/packages/public-validation';
import { createPackagePurchase, purchaseCreatedView } from '@/services/packages/purchase.service';
import {
  claimIdempotencyKey,
  completeIdempotencyKeyForPurchase,
  fingerprintOf,
  releaseIdempotencyKey,
} from '@/services/public/booking-idempotency.service';
import { publicPackageErrorResponse } from './errors';

export const dynamic = 'force-dynamic';

const limiter = createRateLimiter({ config: { lockoutAfter: 30, windowMs: 15 * 60_000 } });

export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => ({}));
  const parsed = createPurchaseSchema.safeParse(body);
  if (!parsed.success) {
    const p = validationError('invalid_input', parsed.error.issues[0]?.message ?? 'Data tidak sah');
    return NextResponse.json(p, { status: p.status });
  }

  const key = tupleKey(clientIpOrNull(req.headers) ?? 'unknown', parsed.data.clientEmail);
  const verdict = limiter.check(key);
  if (verdict.kind === 'lockout') {
    const retryAfter = Math.ceil(verdict.retryAfterMs / 1000);
    const p = tooManyRequests('rate_limited', retryAfter);
    return NextResponse.json(p, { status: p.status, headers: { 'Retry-After': String(retryAfter) } });
  }

  const raw = req.headers.get('Idempotency-Key')?.trim() || null;
  const idem = raw ? `paket:${raw}`.slice(0, 191) : null;
  if (idem) {
    const claim = await claimIdempotencyKey(idem, fingerprintOf(parsed.data));
    if (claim.kind === 'replay') {
      const view = claim.packagePurchaseId ? await purchaseCreatedView(claim.packagePurchaseId) : null;
      if (!view) {
        const p = notFound('purchase_gone', 'Pembelian dari permintaan ini sudah tidak ada.');
        return NextResponse.json(p, { status: p.status });
      }
      limiter.recordSuccess(key);
      return NextResponse.json({ data: view }, { status: 200 });
    }
    if (claim.kind === 'in_progress') {
      const p = conflict('booking_in_progress', 'Permintaan dengan Idempotency-Key ini masih berjalan. Coba lagi sebentar.');
      return NextResponse.json(p, { status: p.status, headers: { 'Retry-After': '2' } });
    }
    if (claim.kind === 'fingerprint_mismatch') {
      const p = validationError('idempotency_key_reused', 'Idempotency-Key ini sudah dipakai untuk pembelian lain.');
      return NextResponse.json(p, { status: p.status });
    }
  }

  let purchaseId: string;
  try {
    ({ purchaseId } = await createPackagePurchase(parsed.data));
  } catch (err) {
    // Gagal SEBELUM tersimpan (service sudah membatalkan sisanya): kuncinya dikembalikan untuk kiriman ulang.
    if (idem) await releaseIdempotencyKey(idem);
    const res = publicPackageErrorResponse(err);
    if (res.status >= 400 && res.status < 500) limiter.recordFailure(key);
    return res;
  }

  // Mulai dari sini pembelian SUDAH tersimpan: kunci tidak boleh dilepas lagi, apa pun yang terjadi.
  // Dicatat dulu, baru respons dibangun, supaya kegagalan membangunnya hanya berujung replay.
  if (idem) {
    let completed = false;
    for (let attempt = 0; attempt < 2 && !completed; attempt++) {
      try {
        await completeIdempotencyKeyForPurchase(idem, purchaseId);
        completed = true;
      } catch (err) {
        console.error('[public/package-purchases] pembelian tertulis tetapi kuncinya tidak dicatat', { purchaseId, attempt }, err);
      }
    }
    if (!completed) {
      // Kunci sengaja TIDAK dilepas: ia tetap in_progress dan dijawab booking_in_progress sampai basi.
      // Celah yang diketahui (sangat jarang): pengambilalihan kunci basi sesudah dua kegagalan mencatat
      // bisa menggandakan pembelian, karena kunci tidak tersimpan di baris pembelian (tanpa perubahan skema).
      const p = serviceUnavailable('purchase_key_not_recorded', 'Pembelian tersimpan tetapi belum dapat dikonfirmasi. Jangan ulangi pembayaran; hubungi kami bila berlanjut.');
      return NextResponse.json(p, { status: p.status });
    }
  }

  let view: Awaited<ReturnType<typeof purchaseCreatedView>> = null;
  try {
    view = await purchaseCreatedView(purchaseId);
  } catch (err) {
    console.error('[public/package-purchases] pembelian tersimpan tetapi respons gagal dibangun', { purchaseId }, err);
  }
  if (!view) {
    const p = serviceUnavailable('purchase_view_failed', 'Pembelian tersimpan tetapi respons gagal dibangun. Kirim ulang dengan Idempotency-Key yang sama.');
    return NextResponse.json(p, { status: p.status });
  }
  limiter.recordSuccess(key);
  return NextResponse.json({ data: view }, { status: 201 });
}
