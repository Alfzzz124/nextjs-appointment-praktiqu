// src/app/api/v1/public/package-purchases/by-token/[token]/route.ts
/** GET /api/v1/public/package-purchases/by-token/{token} — paket, kuota, dan sesi (spec 2026-12-08 §4). */
import { NextRequest, NextResponse } from 'next/server';
import { notFound } from '@/lib/problem-details';
import { linkView } from '@/services/packages/link.service';
import { publicPackageErrorResponse } from '../../errors';
import { linkRateLimit } from '../guard';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest, { params }: { params: { token: string } }) {
  const limited = linkRateLimit(req);
  if (limited) return limited;
  try {
    const data = await linkView(params.token);
    if (!data) {
      const p = notFound('purchase_not_found', 'Tautan paket tidak dikenal atau sudah tidak berlaku');
      return NextResponse.json(p, { status: p.status });
    }
    return NextResponse.json({ data });
  } catch (err) {
    return publicPackageErrorResponse(err);
  }
}
