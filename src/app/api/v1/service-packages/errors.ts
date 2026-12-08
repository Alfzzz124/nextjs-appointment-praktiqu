/** Satu penerjemah PackageError → RFC 7807 untuk kedua rute paket. */
import { Prisma } from '@prisma/client';
import { NextResponse } from 'next/server';
import { badRequest, conflict, forbidden, notFound, validationError } from '@/lib/problem-details';
import { isPackageError } from '@/services/packages/errors';

export function packageErrorResponse(err: unknown): NextResponse {
  if (!isPackageError(err)) {
    // Balapan antar permintaan: baris berubah di antara pemeriksaan dan penulisan.
    if (err instanceof Prisma.PrismaClientKnownRequestError) {
      if (err.code === 'P2003') {
        return NextResponse.json(
          conflict('package_has_purchases', 'Paket ini sudah pernah dibeli, jadi tidak bisa dihapus. Nonaktifkan saja.'),
          { status: 409 },
        );
      }
      if (err.code === 'P2025') return NextResponse.json(notFound('package_not_found', 'Paket tidak ditemukan'), { status: 404 });
    }
    throw err;
  }
  switch (err._tag) {
    case 'validation':
      return NextResponse.json(validationError('validation_failed', 'Data paket tidak sah', undefined, err.errors), { status: 422 });
    case 'unprocessable':
      return NextResponse.json(
        validationError(err.code, err.message, undefined, err.field ? { [err.field]: [err.message] } : undefined),
        { status: 422 },
      );
    case 'forbidden':
      return NextResponse.json(forbidden(err.code, err.message), { status: 403 });
    case 'bad_request':
      return NextResponse.json(badRequest(err.code, err.message), { status: 400 });
    case 'conflict':
      return NextResponse.json(conflict(err.code, err.message), { status: 409 });
    case 'not_found':
      return NextResponse.json(notFound('package_not_found', 'Paket tidak ditemukan'), { status: 404 });
  }
}
