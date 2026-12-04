// scripts/maintenance/pemeriksa/otomatis.ts
import { ambilBerkas, ambilSql, type Konteks } from '../runner';
import type { HasilItem } from '../kontrak';
import { angka, hasil, satuBaris, tabelDari, wajib } from './bantu';

export function periksaJ1(k: Konteks): HasilItem {
  const rows = ambilSql(k, 'j1_reminder');
  const bukti = [tabelDari(rows, ['status', 'jumlah'])];
  const total = rows.filter((r) => r.status !== 'canceled').reduce((a, r) => a + wajib(r, 'jumlah'), 0);
  const selesai = angka(rows.find((r) => r.status === 'complete')?.jumlah);
  if (total === 0) {
    return hasil('J1', 'catatan', 'Tidak ada reminder sesi yang terjadwal 7 hari terakhir. Wajar bila memang tidak ada sesi, tapi tidak biasa.', {
      bukti,
      tindakLanjut: 'Cocokkan dengan jumlah janji minggu lalu. Bila ada janji, periksa penjadwalan reminder (docs/deploy/session-reminders-runbook.md).',
    });
  }
  const persen = Math.round((selesai / total) * 100);
  const metrik = { total, selesai, persen };
  const teks = `${selesai} dari ${total} reminder sesi terkirim (${persen}%).`;
  if (selesai === 0) {
    return hasil('J1', 'gagal', `${total} reminder terjadwal minggu ini, tidak satu pun terkirim.`, {
      bukti, metrik,
      tindakLanjut: 'Periksa Action Scheduler dan webhook jobs (docs/deploy/session-reminders-runbook.md).',
    });
  }
  if (selesai / total < 0.9) {
    return hasil('J1', 'catatan', teks, {
      bukti, metrik,
      tindakLanjut: "Lihat aksi praktiqu_session_send_reminder yang bukan 'complete' di wp_actionscheduler_actions dan lognya.",
    });
  }
  return hasil('J1', 'lolos', teks, { bukti, metrik });
}

export const HOOK_J2 = [
  'praktiqu_session_auto_complete',
  'praktiqu_payment_auto_cancel',
  'praktiqu_booking_unpaid_cancel',
  'praktiqu_approval_reminder',
];

export function periksaJ2(k: Konteks): HasilItem {
  const rows = ambilSql(k, 'j2_job').map((r) => {
    wajib(r, 'macet');
    wajib(r, 'gagal');
    wajib(r, 'selesai');
    return r;
  });
  const lengkap = HOOK_J2.map((hook) => rows.find((r) => r.hook === hook) ?? { hook, macet: '0', gagal: '0', selesai: '0' });
  const bukti = [tabelDari(lengkap, ['hook', 'macet', 'gagal', 'selesai'])];
  const bermasalah = lengkap.filter((r) => angka(r.macet) > 0 || angka(r.gagal) > 0);
  if (bermasalah.length) {
    return hasil('J2', 'gagal', `Job otomatis bermasalah: ${bermasalah.map((r) => `${r.hook} (macet ${angka(r.macet)}, gagal ${angka(r.gagal)})`).join('; ')}.`, {
      bukti,
      tindakLanjut: 'Buka WP Admin → Tools → Scheduled Actions, cari hook tersebut, baca lognya. Bila semua macet, periksa cron Action Scheduler.',
    });
  }
  const totalSelesai = lengkap.reduce((a, r) => a + angka(r.selesai), 0);
  if (totalSelesai === 0) {
    return hasil('J2', 'catatan', 'Tidak ada satu pun job otomatis (auto-complete, auto-cancel, unpaid-cancel, pengingat approval) yang selesai 7 hari terakhir. Bisa wajar bila memang sepi, tapi gejala ini persis bug Juli–September.', {
      bukti,
      tindakLanjut: 'Cocokkan dengan jumlah janji minggu lalu. Bila ada janji yang seharusnya selesai atau batal otomatis, periksa penjadwalan Action Scheduler.',
    });
  }
  return hasil('J2', 'lolos', 'Tidak ada job otomatis yang macet atau gagal 7 hari terakhir.', { bukti });
}

export function periksaJ3(k: Konteks): HasilItem {
  const r = satuBaris(ambilSql(k, 'j3_antrean'), 'j3_antrean');
  const macet = wajib(r, 'macet');
  const gagal = wajib(r, 'gagal');
  const klaimLama = wajib(r, 'klaim_lama');
  const bukti = [tabelDari([r], ['macet', 'gagal', 'klaim_lama'])];
  if (macet + gagal + klaimLama > 0) {
    return hasil('J3', 'catatan', `Antrean job: ${macet} macet > 1 jam, ${gagal} gagal minggu ini, ${klaimLama} klaim berumur > 1 jam.`, {
      bukti,
      tindakLanjut: 'Klaim lama = Action Scheduler pernah macet. Periksa cron Action Scheduler dan aksi yang gagal.',
    });
  }
  return hasil('J3', 'lolos', 'Antrean job WordPress bersih.', { bukti });
}

export function umurBarisLog(baris: string, sekarang: Date): { menit: number; http: string | null } | null {
  const m = baris.match(/^\[([^\]]+)\]/);
  if (!m) return null;
  const t = Date.parse(m[1]);
  if (Number.isNaN(t)) return null;
  const h = baris.match(/HTTP (\d{3})\s*$/);
  const menit = Math.round((sekarang.getTime() - t) / 60_000);
  // Waktu di masa depan (jam server salah atau data rusak) tidak bisa dipercaya: anggap tidak terbaca.
  if (menit < -5) return null;
  return { menit, http: h ? h[1] : null };
}

export function periksaJ4(k: Konteks): HasilItem {
  const cek = [
    { nama: 'Pemindaian bentrok jadwal (per jam)', baris: ambilBerkas(k, 'j4_jadwal'), batasMenit: 120 },
    { nama: 'Pemindaian bentrok Google (harian)', baris: ambilBerkas(k, 'j4_google'), batasMenit: 26 * 60 },
  ];
  const masalah: string[] = [];
  const tabel = cek.map((c) => {
    const u = umurBarisLog(c.baris, k.sekarang);
    if (!u) masalah.push(`${c.nama}: log kosong atau tidak terbaca`);
    else if (u.menit > c.batasMenit) masalah.push(`${c.nama}: run terakhir ${Math.round(u.menit / 60)} jam lalu`);
    else if (u.http !== '200') masalah.push(`${c.nama}: run terakhir HTTP ${u.http ?? '?'}`);
    return [c.nama, u ? `${u.menit} menit lalu` : '—', u?.http ?? '—'];
  });
  const bukti = [{ jenis: 'tabel' as const, kolom: ['cron', 'run terakhir', 'http'], baris: tabel }];
  if (masalah.length) {
    return hasil('J4', 'gagal', `${masalah.join('. ')}.`, {
      bukti,
      teknis: cek.map((c) => c.baris || '(kosong)').join('\n'),
      tindakLanjut: 'Periksa hPanel → Cron Jobs dan skrip ~/schedule-conflict-scan.sh / ~/google-conflict-scan.sh (docs/deploy/2026-10-21-schedule-conflict-scan-cron.md).',
    });
  }
  return hasil('J4', 'lolos', 'Kedua cron pemindaian bentrok berjalan sesuai jadwal dengan HTTP 200.', { bukti });
}
