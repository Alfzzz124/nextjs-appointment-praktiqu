// src/app/api/v1/public/package-purchases/by-token/[token]/slots/route.ts
/** GET …/by-token/{token}/slots?purchaseItemId=&from=&to= — jam yang bisa dijadwalkan dari kuota. */
import { NextRequest, NextResponse } from 'next/server';
import { badRequest, notFound } from '@/lib/problem-details';
import { linkSlots } from '@/services/packages/link.service';
import { PACKAGE_ID_RE, slotRangeSchema } from '@/services/packages/public-validation';
import { publicPackageErrorResponse } from '../../../errors';
import { linkRateLimit } from '../../guard';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest, { params }: { params: { token: string } }) {
  const limited = linkRateLimit(req);
  if (limited) return limited;
  const q = req.nextUrl.searchParams;
  const purchaseItemId = q.get('purchaseItemId') ?? '';
  if (!PACKAGE_ID_RE.test(purchaseItemId)) {
    const p = badRequest('invalid_item', 'purchaseItemId tidak sah');
    return NextResponse.json(p, { status: p.status });
  }
  const range = slotRangeSchema.safeParse({ from: q.get('from'), to: q.get('to') });
  if (!range.success) {
    const p = badRequest('invalid_range', range.error.issues[0]?.message ?? 'Rentang tanggal tidak sah');
    return NextResponse.json(p, { status: p.status });
  }
  try {
    const data = await linkSlots(params.token, purchaseItemId, range.data.from, range.data.to);
    if (!data) {
      const p = notFound('purchase_not_found', 'Tautan paket tidak dikenal atau sudah tidak berlaku');
      return NextResponse.json(p, { status: p.status });
    }
    return NextResponse.json({ data });
  } catch (err) {
    return publicPackageErrorResponse(err);
  }
}
