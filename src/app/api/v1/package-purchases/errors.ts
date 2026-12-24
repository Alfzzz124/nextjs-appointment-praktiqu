// src/app/api/v1/package-purchases/errors.ts
/** Satu penerjemah galat → RFC 7807 untuk rute staf pembelian paket. Kode galat tetap dari service. */
import { NextResponse } from 'next/server';
import { publicPackageErrorResponse } from '@/app/api/v1/public/package-purchases/errors';
import { badRequest, conflict, forbidden, notFound, validationError } from '@/lib/problem-details';
import { isPackageError } from '@/services/packages/errors';

export function staffPurchaseErrorResponse(err: unknown): NextResponse {
  if (isPackageError(err)) {
    switch (err._tag) {
      case 'validation':
        return NextResponse.json(validationError('validation_failed', 'Data tidak sah', undefined, err.errors), { status: 422 });
      case 'unprocessable':
        return NextResponse.json({ ...validationError(err.code, err.message), ...(err.extra ?? {}) }, { status: 422 });
      case 'conflict':
        return NextResponse.json({ ...conflict(err.code, err.message), ...(err.extra ?? {}) }, { status: 409 });
      case 'not_found':
        return NextResponse.json(
          notFound(err.code ?? 'purchase_not_found', err.message ?? 'Pembelian paket tidak ditemukan'),
          { status: 404 },
        );
      case 'forbidden':
        return NextResponse.json(forbidden(err.code, err.message), { status: 403 });
      case 'bad_request':
        return NextResponse.json(badRequest(err.code, err.message), { status: 400 });
    }
  }
  // Plugin/DB sementara (503), plugin menolak (409), dan 500 lainnya: sama dengan rute publik paket.
  return publicPackageErrorResponse(err);
}

export function invalidPurchaseId(): NextResponse {
  return NextResponse.json(badRequest('invalid_purchase_id', 'Id pembelian tidak sah'), { status: 400 });
}
