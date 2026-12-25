/**
 * DELETE /api/v1/push/subscriptions/{hash} — lupakan satu perangkat pemanggil. `hash` = sha256 dari
 * endpoint-nya: endpoint itu sendiri rahasia, dan alamat permintaan masuk log akses.
 *
 * Milik orang lain dijawab sama dengan yang sudah tidak ada. Tetap berjalan saat env VAPID kosong,
 * supaya keluar dari akun selalu membersihkan perangkatnya.
 */
import { NextRequest, NextResponse } from 'next/server';
import { withAuth } from '@/lib/auth';
import { notFound } from '@/lib/problem-details';
import { removeDevice } from '@/services/push/store';
import { endpointHashSchema } from '@/services/push/validation';
import { pushAccount } from '../../account';

export const dynamic = 'force-dynamic';

export const DELETE = withAuth<{ hash: string }>(async (_req: NextRequest, { actor, params }) => {
  const account = await pushAccount(actor);
  if ('response' in account) return account.response;
  if (!endpointHashSchema.safeParse(params.hash).success) {
    return NextResponse.json(notFound('not_found', 'Perangkat tidak ditemukan'), { status: 404 });
  }
  await removeDevice(account.wpUserId, params.hash);
  return new NextResponse(null, { status: 204 });
});
