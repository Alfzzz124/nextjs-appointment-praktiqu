// src/app/api/v1/public/package-purchases/by-token/[token]/sessions/route.ts
/**
 * POST …/by-token/{token}/sessions { purchaseItemId, date, startTime } — jadwalkan satu sesi dari kuota.
 * Header `X-Praktiqu-Register: 1` (hanya server FE) menambahkan data penerbitan nomor register.
 */
import { NextRequest, NextResponse } from 'next/server';
import { validationError } from '@/lib/problem-details';
import { scheduleFromLink } from '@/services/packages/link.service';
import { linkSessionSchema } from '@/services/packages/public-validation';
import { publicPackageErrorResponse } from '../../../errors';
import { linkRateLimit } from '../../guard';

export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest, { params }: { params: { token: string } }) {
  const limited = linkRateLimit(req);
  if (limited) return limited;
  const parsed = linkSessionSchema.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) {
    const p = validationError('invalid_input', parsed.error.issues[0]?.message ?? 'Data tidak sah');
    return NextResponse.json(p, { status: p.status });
  }
  try {
    const register = req.headers.get('x-praktiqu-register') === '1';
    const data = await scheduleFromLink(params.token, parsed.data, new Date(), { register });
    return NextResponse.json({ data }, { status: 201 });
  } catch (err) {
    return publicPackageErrorResponse(err);
  }
}
