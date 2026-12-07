// POST /api/v1/sessions/bulk/delete
import { NextRequest, NextResponse } from 'next/server';
import { sessionActorFromRequest } from '@/lib/auth/session-actor';
import { AuthError } from '@/lib/auth';
import { unauthorized } from '@/lib/problem-details';
import { UserRole } from '@prisma/client';
import { resolveKcActor } from '@/services/billing/kc-actor';
import { bulkCancelSessions, sessionIdsOutsideScope } from '@/services/session/session.service';
import { z } from 'zod';


const schema = z.object({ ids: z.array(z.coerce.number().int().positive()).min(1) });

export async function POST(req: NextRequest): Promise<NextResponse> {
  try {
    const actor = await sessionActorFromRequest(req);
    if (!([UserRole.SUPER_ADMIN, UserRole.CLINIC_ADMIN, UserRole.RECEPTIONIST] as string[]).includes(actor.role)) {
      return NextResponse.json({ type: '/errors/forbidden', title: 'Forbidden', status: 403 }, { status: 403 });
    }
    const body = await req.json().catch(() => ({}));
    const parsed = schema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { type: '/errors/validation', title: 'Invalid input', status: 400, detail: parsed.error.issues[0]?.message },
        { status: 400 },
      );
    }
    // All or nothing: one id outside the actor's clinic refuses the batch, so nothing is
    // half-applied and the single-id clinic rule cannot be bypassed in bulk.
    const outside = await sessionIdsOutsideScope(actor, parsed.data.ids);
    if (outside.length > 0) {
      return NextResponse.json(
        {
          type: '/errors/forbidden',
          title: 'Forbidden',
          status: 403,
          detail: `${outside.length} of the selected sessions are outside your clinic`,
        },
        { status: 403 },
      );
    }
    const kc = await resolveKcActor(actor);
    const count = await bulkCancelSessions(parsed.data.ids, {
      userId: actor.id,
      wpUserId: Number(kc.wpUserId),
      role: actor.role,
    });
    return NextResponse.json({ message: `${count} sessions cancelled`, data: { updated: count } });
  } catch (err) {
    if (err instanceof AuthError) {
      return NextResponse.json(unauthorized('unauthorized', err.message), {
        status: err.status,
        headers: { 'Content-Type': 'application/problem+json' },
      });
    }
    console.error('[POST /sessions/bulk/delete]', err);
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}
