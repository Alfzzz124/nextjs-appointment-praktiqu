// Dipanggil cron server tiap jam: kuota paket sesi menyusul perubahan janji dari luar API kita.
// Spec: docs/superpowers/specs/2026-12-08-paket-sesi-design.md §4
import { NextRequest, NextResponse } from 'next/server';
import { LogLevel } from '@prisma/client';
import { checkCronSecret } from '@/lib/cron-secret';
import { logging } from '@/lib/logging';
import { problem } from '@/lib/problem-details';
import { reconcilePackageSessions } from '@/services/packages/reconcile.service';

export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest) {
  const ditolak = checkCronSecret(req, 'package-sessions-reconcile');
  if (ditolak) return ditolak;

  const mulai = Date.now();
  try {
    const hasil = await reconcilePackageSessions();
    await logging.system('[package-sessions-reconcile] selesai', LogLevel.INFO, {
      action: 'package.sessions-reconcile',
      metadata: { ...hasil, ms: Date.now() - mulai },
    });
    return NextResponse.json({ data: hasil });
  } catch (err) {
    await logging.error('[package-sessions-reconcile] gagal', err, { action: 'package.sessions-reconcile' });
    const p = problem({
      type: 'about:blank',
      title: 'Internal Server Error',
      status: 500,
      code: 'reconcile_failed',
      detail: 'Rekonsiliasi sesi paket gagal.',
    });
    return NextResponse.json(p, { status: 500 });
  }
}
