/** GET /api/v1/push/public-key — kunci VAPID publik untuk `pushManager.subscribe`, atau null selama env belum dipasang. */
import { NextRequest, NextResponse } from 'next/server';
import { withAuth } from '@/lib/auth';
import { pushConfig } from '@/services/push/vapid';
import { pushRole } from '../account';

export const dynamic = 'force-dynamic';

export const GET = withAuth(async (_req: NextRequest, { actor }) => {
  const allowed = pushRole(actor);
  if ('response' in allowed) return allowed.response;
  return NextResponse.json({ data: { publicKey: pushConfig()?.publicKey ?? null } });
});
