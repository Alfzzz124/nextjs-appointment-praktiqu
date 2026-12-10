// src/app/api/v1/public/professionals/[id]/packages/route.ts
/**
 * GET /api/v1/public/professionals/{id}/packages?clinicId= — paket aktif dan publik
 * psikolog ini (spec 2026-12-08 §3).
 */
import { NextRequest, NextResponse } from 'next/server';
import { badRequest, notFound } from '@/lib/problem-details';
import { listPublicPackages } from '@/services/packages/public.service';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest, { params }: { params: { id: string } }) {
  const id = Number(params.id);
  if (!Number.isSafeInteger(id) || id <= 0) {
    const p = notFound('professional_not_found', 'No active professional with that id');
    return NextResponse.json(p, { status: p.status });
  }
  const clinicParam = req.nextUrl.searchParams.get('clinicId');
  const clinicId = clinicParam === null ? undefined : Number(clinicParam);
  if (clinicId !== undefined && (!Number.isSafeInteger(clinicId) || clinicId <= 0)) {
    const p = badRequest('invalid_clinic', 'clinicId must be a positive integer');
    return NextResponse.json(p, { status: p.status });
  }
  try {
    const data = await listPublicPackages(id, clinicId);
    if (data === null) {
      const p = notFound('professional_not_found', 'No active professional with that id');
      return NextResponse.json(p, { status: p.status });
    }
    return NextResponse.json({ data });
  } catch (err) {
    console.error('[public/professionals/packages] error:', err);
    return NextResponse.json({ type: 'about:blank', title: 'Internal Server Error', status: 500 }, { status: 500 });
  }
}
