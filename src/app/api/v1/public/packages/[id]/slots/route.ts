// src/app/api/v1/public/packages/[id]/slots/route.ts
/**
 * GET /api/v1/public/packages/{id}/slots?packageItemId=&from=&to= — jam yang bisa dipesan
 * untuk satu layanan paket, sebelum membeli (wizard "Atur jadwal"). Spec 2026-12-08 §3.
 */
import { NextRequest, NextResponse } from 'next/server';
import { badRequest, notFound } from '@/lib/problem-details';
import { PACKAGE_ID_RE, slotRangeSchema } from '@/services/packages/public-validation';
import { slotsForPackageItem } from '@/services/packages/public.service';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest, { params }: { params: { id: string } }) {
  const q = req.nextUrl.searchParams;
  const packageItemId = q.get('packageItemId') ?? '';
  if (!PACKAGE_ID_RE.test(params.id) || !PACKAGE_ID_RE.test(packageItemId)) {
    const p = notFound('package_not_found', 'Paket tidak ditemukan');
    return NextResponse.json(p, { status: p.status });
  }
  const range = slotRangeSchema.safeParse({ from: q.get('from'), to: q.get('to') });
  if (!range.success) {
    const p = badRequest('invalid_range', range.error.issues[0]?.message ?? 'Rentang tanggal tidak sah');
    return NextResponse.json(p, { status: p.status });
  }
  try {
    const data = await slotsForPackageItem(params.id, packageItemId, range.data.from, range.data.to);
    if (data === null) {
      const p = notFound('package_not_found', 'Paket tidak ditemukan');
      return NextResponse.json(p, { status: p.status });
    }
    return NextResponse.json({ data });
  } catch (err) {
    console.error('[public/packages/slots] error:', err);
    return NextResponse.json({ type: 'about:blank', title: 'Internal Server Error', status: 500 }, { status: 500 });
  }
}
