/**
 * GET /api/v1/professionals/specialties — the active specialization list (KiviCare's
 * wp_kc_static_data), for the profile form. A static segment, so it wins over [id].
 */
import { NextRequest, NextResponse } from 'next/server';
import { withAuth, type Actor } from '@/lib/auth';
import { forbidden } from '@/lib/problem-details';
import { listSpecializations } from '@/repositories/wp/static-data.repo';

export const GET = withAuth(async (_req: NextRequest, ctx) => {
  const { actor } = ctx as { actor: Actor };
  if (actor.role !== 'SUPER_ADMIN' && actor.role !== 'PROFESSIONAL') {
    return NextResponse.json(forbidden('forbidden', 'Not available for this role'), { status: 403 });
  }
  const rows = await listSpecializations();
  return NextResponse.json({
    data: rows
      .filter((r) => (r.label ?? '').trim() !== '')
      .map((r) => ({ id: Number(r.id), label: (r.label as string).trim() })),
  });
});
