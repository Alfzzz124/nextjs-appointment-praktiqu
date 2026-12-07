// Dipanggil cron: dorong janji yang sudah pasti ke Google Calendar psikolog,
// lalu rekonsiliasi apa yang seharusnya ada dengan apa yang tercatat.
//
// Pola yang sama dengan conflict-scan di sebelah, dan karena alasan yang sama:
// Action Scheduler di instalasi ini pernah mati diam-diam berbulan-bulan. Satu
// baris crontab sembuh sendiri — putaran yang gagal terlewat, putaran berikutnya
// tetap berjalan, dan rekonsiliasi menutup selisih yang terjadi sementara itu.
import { NextRequest, NextResponse } from 'next/server';
import { timingSafeEqual } from 'node:crypto';
import {
  runEventSweep,
  reconcileCalendarIntents,
} from '@/services/integrations/google-event-sync.service';
import { unauthorized, serviceUnavailable, problem } from '@/lib/problem-details';
import { logging } from '@/lib/logging';
import { LogLevel } from '@prisma/client';

export const dynamic = 'force-dynamic';

function secretMatches(diberikan: string | null, diharapkan: string): boolean {
  if (!diberikan) return false;
  const a = Buffer.from(diberikan);
  const b = Buffer.from(diharapkan);
  // Panjang diperiksa lebih dulu karena timingSafeEqual melempar bila berbeda,
  // dan panjang sebuah rahasia bukan rahasia.
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * Putaran yang gagal, dijawab dengan sebab yang bisa dibaca dari log cron.
 *
 * Tanpa ini Next menjawab 500 polos: skrip cron hanya mencatat kodenya, dan
 * stderr aplikasi ditimpa setiap deploy — dua 500 pada 2026-11-26 03:00 dan
 * 2026-11-28 14:00 UTC tidak meninggalkan apa pun untuk dibaca. Yang ikut di
 * badan hanya tahap, kelas galat dan kode Prisma (mis. P2024 = pool habis,
 * P1001 = MySQL tak terjangkau); PESANNYA tidak, karena pesan Prisma bisa
 * memuat potongan query dan badan ini berakhir di berkas log di server.
 */
function gagal(tahap: 'reconcile' | 'sweep', err: unknown, ms: number) {
  const errorName = err instanceof Error ? err.name : typeof err;
  const kode = (err as { code?: unknown } | null)?.code;
  const errorCode = typeof kode === 'string' ? kode : null;

  console.error('[gcal-event-sync] putaran gagal', { tahap, errorName, errorCode, ms, err });
  // Bisa ikut gagal kalau yang rusak justru basis datanya; jangan sampai itu
  // menelan jawaban yang membawa sebabnya.
  logging
    .error('[gcal-event-sync] putaran gagal', err, {
      action: 'google.event-sync',
      metadata: { stage: tahap, errorName, errorCode, ms },
    })
    .catch(() => undefined);

  const p = problem({
    type: 'about:blank',
    title: 'Internal Server Error',
    status: 500,
    code: 'event_sync_failed',
    stage: tahap,
    errorName,
    errorCode,
  });
  return NextResponse.json(p, { status: 500 });
}

export async function POST(req: NextRequest) {
  const diharapkan = process.env.CRON_SECRET;
  if (!diharapkan) {
    // Gagal tertutup, sama seperti conflict-scan: endpoint internal yang terbuka
    // karena satu variabel lupa diisi adalah kebocoran yang paling sunyi.
    console.error('[gcal-event-sync] CRON_SECRET belum diatur — permintaan ditolak');
    const p = serviceUnavailable('cron_not_configured', 'Sinkronisasi belum dikonfigurasi.');
    return NextResponse.json(p, { status: p.status });
  }

  if (!secretMatches(req.headers.get('x-cron-secret'), diharapkan)) {
    const p = unauthorized('invalid_cron_secret');
    return NextResponse.json(p, { status: p.status });
  }

  const mulai = Date.now();

  // Rekonsiliasi lebih dulu: baris yang ditemukannya ikut terkerjakan pada
  // putaran yang sama, bukan menunggu satu putaran lagi.
  let tahap: 'reconcile' | 'sweep' = 'reconcile';
  let rekonsiliasi: Awaited<ReturnType<typeof reconcileCalendarIntents>>;
  let sapuan: Awaited<ReturnType<typeof runEventSweep>>;
  try {
    rekonsiliasi = await reconcileCalendarIntents();
    tahap = 'sweep';
    sapuan = await runEventSweep();
  } catch (err) {
    return gagal(tahap, err, Date.now() - mulai);
  }

  const hasil = { ...rekonsiliasi, ...sapuan };
  logging.system('[gcal-event-sync] selesai', LogLevel.INFO, {
    action: 'google.event-sync',
    metadata: { ...hasil, ms: Date.now() - mulai },
  });

  return NextResponse.json({ data: hasil });
}
