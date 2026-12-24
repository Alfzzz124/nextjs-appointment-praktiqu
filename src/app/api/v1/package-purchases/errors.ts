// src/app/api/v1/package-purchases/errors.ts
/**
 * Galat → RFC 7807 untuk rute staf pembelian paket. Hanya yang berbeda dari rute publik ditulis di
 * sini; selebihnya diteruskan ke publicPackageErrorResponse, jadi tag galat baru ditambah di satu tempat.
 */
import { NextResponse } from 'next/server';
import { publicPackageErrorResponse } from '@/app/api/v1/public/package-purchases/errors';
import { KcError } from '@/lib/kc-response';
import { badGateway, badRequest, forbidden, notFound, serviceUnavailable, tooManyRequests, validationError } from '@/lib/problem-details';
import { ConfirmationEmailFailedError, PurchaseViewFailedError, ResendRateLimitedError, isPackageError } from '@/services/packages/errors';

export function staffPurchaseErrorResponse(err: unknown): NextResponse {
  if (isPackageError(err)) {
    if (err._tag === 'validation') {
      return NextResponse.json(validationError('validation_failed', 'Data tidak sah', undefined, err.errors), { status: 422 });
    }
    if (err._tag === 'not_found') {
      return NextResponse.json(
        notFound(err.code ?? 'purchase_not_found', err.message ?? 'Pembelian paket tidak ditemukan'),
        { status: 404 },
      );
    }
  }
  if (err instanceof ResendRateLimitedError) {
    const p = tooManyRequests(
      'resend_rate_limited',
      err.retryAfterSeconds,
      'Tautan sudah dikirim ulang 3 kali dalam satu jam terakhir. Coba lagi nanti.',
    );
    return NextResponse.json(p, { status: 429, headers: { 'Retry-After': String(err.retryAfterSeconds) } });
  }
  if (err instanceof ConfirmationEmailFailedError) {
    return NextResponse.json(badGateway('confirmation_email_failed', 'Email gagal dikirim. Coba lagi sebentar.'), { status: 502 });
  }
  if (err instanceof PurchaseViewFailedError) {
    // Tanpa Retry-After: tulisannya sudah tersimpan, jadi klien tidak diundang mengulang.
    return NextResponse.json(serviceUnavailable('purchase_view_failed', err.detail), { status: 503 });
  }
  // Akun tanpa tautan WordPress (resolveKcActor): sama dengan scopeForRequest, 403.
  if (err instanceof KcError) {
    return NextResponse.json(forbidden('forbidden', err.message), { status: 403 });
  }
  // Plugin/DB sementara (503), plugin menolak (409), dan 500 lainnya: sama dengan rute publik paket.
  return publicPackageErrorResponse(err);
}

export function invalidPurchaseId(): NextResponse {
  return NextResponse.json(badRequest('invalid_purchase_id', 'Id pembelian tidak sah'), { status: 400 });
}
