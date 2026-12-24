// src/app/api/v1/package-purchases/errors.ts
/**
 * Galat → RFC 7807 untuk rute staf pembelian paket. Hanya yang berbeda dari rute publik ditulis di
 * sini; selebihnya diteruskan ke publicPackageErrorResponse, jadi tag galat baru ditambah di satu tempat.
 */
import { NextResponse } from 'next/server';
import { publicPackageErrorResponse } from '@/app/api/v1/public/package-purchases/errors';
import { badRequest, notFound, validationError } from '@/lib/problem-details';
import { isPackageError } from '@/services/packages/errors';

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
  return publicPackageErrorResponse(err);
}

export function invalidPurchaseId(): NextResponse {
  return NextResponse.json(badRequest('invalid_purchase_id', 'Id pembelian tidak sah'), { status: 400 });
}
