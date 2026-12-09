// src/app/api/v1/public/package-purchases/by-token/[token]/sessions/[appointmentId]/cancel/route.ts
/** POST …/by-token/{token}/sessions/{appointmentId}/cancel — batal sebelum batas waktu, kuota kembali. */
import { NextRequest, NextResponse } from 'next/server';
import { notFound } from '@/lib/problem-details';
import { cancelFromLink } from '@/services/packages/link.service';
import { publicPackageErrorResponse } from '../../../../../errors';
import { linkRateLimit } from '../../../../guard';

export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest, { params }: { params: { token: string; appointmentId: string } }) {
  const limited = linkRateLimit(req);
  if (limited) return limited;
  const id = Number(params.appointmentId);
  if (!Number.isSafeInteger(id) || id <= 0) {
    const p = notFound('session_not_found', 'Sesi tidak ditemukan');
    return NextResponse.json(p, { status: p.status });
  }
  try {
    const data = await cancelFromLink(params.token, id);
    return NextResponse.json({ data });
  } catch (err) {
    return publicPackageErrorResponse(err);
  }
}
