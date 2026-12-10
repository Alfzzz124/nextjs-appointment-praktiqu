// src/app/api/v1/public/package-purchases/errors.ts
/** Satu penerjemah galat → RFC 7807 untuk rute publik pembelian paket dan tautannya. */
import { NextResponse } from 'next/server';
import { badRequest, conflict, forbidden, notFound, serviceUnavailable, validationError } from '@/lib/problem-details';
import { TRANSIENT_RETRY_AFTER_SECONDS, isTransientBackendFailure } from '@/lib/transient-failure';
import { WpConfigError, WpEndpointError } from '@/lib/wp-endpoint';
import { isPackageError } from '@/services/packages/errors';
import { EmailConflictError } from '@/services/public/public-booking.service';

export function publicPackageErrorResponse(err: unknown): NextResponse {
  if (isPackageError(err)) {
    switch (err._tag) {
      case 'validation':
        return NextResponse.json(validationError('validation_failed', 'Data pemesanan paket tidak sah', undefined, err.errors), { status: 422 });
      case 'unprocessable':
        return NextResponse.json({ ...validationError(err.code, err.message), ...(err.extra ?? {}) }, { status: 422 });
      case 'conflict':
        return NextResponse.json({ ...conflict(err.code, err.message), ...(err.extra ?? {}) }, { status: 409 });
      case 'not_found':
        return NextResponse.json(notFound(err.code ?? 'package_not_found', err.message ?? 'Paket tidak ditemukan'), { status: 404 });
      case 'forbidden':
        return NextResponse.json(forbidden(err.code, err.message), { status: 403 });
      case 'bad_request':
        return NextResponse.json(badRequest(err.code, err.message), { status: 400 });
    }
  }
  if (err instanceof EmailConflictError) {
    return NextResponse.json(conflict('email_conflict', 'Email ini sudah terdaftar pada akun lain'), { status: 409 });
  }
  if (err instanceof WpConfigError) {
    console.error('[public/package-purchases] upstream misconfigured:', err.message);
    return NextResponse.json(serviceUnavailable('upstream_misconfigured', 'Layanan booking belum terhubung ke sistem klinik.'), { status: 503 });
  }
  if (err instanceof WpEndpointError) {
    console.error('[public/package-purchases] upstream write:', { status: err.status, message: err.message });
    if (err.status >= 500 || err.status === 0) {
      return NextResponse.json(
        serviceUnavailable('upstream_write_failed', 'Sistem klinik menolak penulisan untuk sementara. Coba lagi sebentar.'),
        { status: 503, headers: { 'Retry-After': '30' } },
      );
    }
    return NextResponse.json(conflict('upstream_write_rejected', 'Sistem klinik menolak permintaan ini.'), { status: 409 });
  }
  if (isTransientBackendFailure(err)) {
    return NextResponse.json(serviceUnavailable('service_unavailable', 'Layanan sedang sibuk. Coba lagi sebentar.'), {
      status: 503,
      headers: { 'Retry-After': String(TRANSIENT_RETRY_AFTER_SECONDS) },
    });
  }
  console.error('[public/package-purchases] unexpected error:', err);
  return NextResponse.json({ type: 'about:blank', title: 'Internal Server Error', status: 500 }, { status: 500 });
}
