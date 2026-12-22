// scripts/maintenance/pemeriksa/server.ts
import { ambilBerkas, ambilSql, DataTidakAda, type Konteks } from '../runner';
import type { HasilItem } from '../kontrak';
import { hasil, satuBaris, wajib } from './bantu';

export function periksaA3(k: Konteks): HasilItem {
  const aktif = ambilSql(k, 'a3_plugin')[0]?.aktif === '1';
  const versi = ambilBerkas(k, 'a3_versi').match(/Version:\s*([\d.]+)/)?.[1] ?? null;
  const http = ambilBerkas(k, 'a3_http').trim();
  const bukti = [{
    jenis: 'tabel' as const,
    kolom: ['pemeriksaan', 'hasil', 'diharapkan'],
    baris: [
      ['Plugin praktiqu-endpoint aktif', aktif ? 'ya' : 'TIDAK', 'ya'],
      ['Versi plugin', versi ?? '—', k.config.pluginVersion],
      [`${k.config.wpUrl}/wp-json/`, http || '—', '200'],
    ],
  }];
  if (!aktif) {
    return hasil('A3', 'gagal', 'Plugin praktiqu-endpoint TIDAK aktif. Semua login lewat aplikasi akan gagal.', {
      bukti, tindakLanjut: 'Aktifkan segera di WP Admin → Plugins, lalu uji login.',
    });
  }
  if (http !== '200') {
    return hasil('A3', 'gagal', `WordPress tidak menjawab normal (HTTP ${http || 'tanpa jawaban'}).`, {
      bukti, tindakLanjut: 'Buka situs WordPress; periksa error_log dan karantina keamanan hosting.',
    });
  }
  if (versi !== k.config.pluginVersion) {
    return hasil('A3', 'catatan', `Plugin aktif, tapi versinya ${versi ?? 'tidak terbaca'}, bukan ${k.config.pluginVersion}.`, {
      bukti, tindakLanjut: 'Bila memang ada rilis plugin baru, perbarui PLUGIN_VERSION di .env.maintenance; bila tidak, cari tahu siapa yang mengubahnya.',
    });
  }
  return hasil('A3', 'lolos', `WordPress hidup dan plugin praktiqu-endpoint ${versi} aktif.`, { bukti });
}

export function ambilCommitLive(baris: string | undefined): string | null {
  return baris?.match(/Checking out commit ([0-9a-f]{7,40})/)?.[1] ?? null;
}

export function periksaS1(k: Konteks): HasilItem {
  const live = ambilCommitLive(ambilBerkas(k, 's1_build'));
  if (!live) throw new DataTidakAda('Commit build aktif tidak ditemukan di log deploy Hostinger.');
  if (!k.mainHash) throw new DataTidakAda(`Hash main tidak terbaca. ${k.masalahSumber.git ?? ''}`);
  const bukti = [{ jenis: 'tabel' as const, kolom: ['', 'commit'], baris: [['Live di Hostinger', live], ['origin/main', k.mainHash.slice(0, 7)]] }];
  if (!k.mainHash.startsWith(live)) {
    return hasil('S1', 'catatan', `Versi live (${live}) berbeda dari kode terbaru main (${k.mainHash.slice(0, 7)}). Ada perubahan yang belum live.`, {
      bukti, tindakLanjut: 'Periksa build terakhir di hPanel. Auto-deploy pernah melewatkan merge; picu deploy ulang bila perlu.',
    });
  }
  return hasil('S1', 'lolos', `Versi live sama dengan main (${live}).`, { bukti });
}

const BULAN: Record<string, number> = { Jan: 0, Feb: 1, Mar: 2, Apr: 3, May: 4, Jun: 5, Jul: 6, Aug: 7, Sep: 8, Oct: 9, Nov: 10, Dec: 11 };

export function waktuErrorLogWp(baris: string): number | null {
  const m = baris.match(/^\[(\d{2})-([A-Za-z]{3})-(\d{4}) (\d{2}):(\d{2}):(\d{2}) UTC\]$/);
  if (!m || BULAN[m[2]] === undefined) return null;
  return Date.UTC(+m[3], BULAN[m[2]], +m[1], +m[4], +m[5], +m[6]);
}

export function periksaS2(k: Konteks): HasilItem {
  const batas = k.sekarang.getTime() - 7 * 86_400_000;
  const garbled = (sumber: string, baris: string[], waktu: (b: string) => number | null): number[] => {
    const rusak = baris.filter((b) => b.trim() !== '' && waktu(b) === null);
    if (rusak.length) {
      throw new DataTidakAda(`Log ${sumber}: ${rusak.length} baris tak terbaca waktunya (contoh: "${rusak[0].slice(0, 80)}").`);
    }
    return baris.map(waktu).filter((t): t is number => t !== null);
  };
  const api = garbled('s2_api', ambilBerkas(k, 's2_api').split('\n').filter((b) => b.trim() !== ''), (b) => {
    const t = Date.parse(b.match(/"timestamp":"([^"]+)"/)?.[1] ?? '');
    return Number.isNaN(t) ? null : t;
  }).filter((t) => t >= batas).length;
  const wp = garbled('s2_wp', ambilBerkas(k, 's2_wp').split('\n'), waktuErrorLogWp).filter((t) => t >= batas).length;
  const total = api + wp;
  const laluTotal = k.mingguLalu?.find((h) => h.id === 'S2')?.metrik?.total;
  const bukti = [{
    jenis: 'tabel' as const,
    kolom: ['sumber', 'error 7 hari'],
    baris: [['Aplikasi (API)', String(api)], ['WordPress', String(wp)], ['Minggu lalu (total)', laluTotal === undefined ? '—' : String(laluTotal)]],
  }];
  const metrik = { api, wp, total };
  const teknis = 'Log API (console.log) dimulai kosong lagi setiap deploy; angka API hanya mencakup sejak build terakhir. Baris "lsnode: no request" tidak dihitung.';
  const naik = laluTotal !== undefined && total > laluTotal * 1.5;
  if (total > k.config.ambangErrorLog || naik) {
    return hasil('S2', 'catatan', `${total} error tercatat 7 hari terakhir${naik ? `, naik dari ${laluTotal} minggu lalu` : ''}.`, {
      bukti, metrik, teknis,
      tindakLanjut: 'Baca hbuilds/current/nodejs/console.log dan error_log WordPress; kelompokkan error yang paling sering.',
    });
  }
  return hasil('S2', 'lolos', `${total} error tercatat 7 hari terakhir, dalam batas normal.`, { bukti, metrik, teknis });
}

export function periksaS3(k: Konteks): HasilItem {
  const mentah = ambilBerkas(k, 's3_du').trim();
  if (!/^\d+$/.test(mentah)) throw new DataTidakAda(`Pemakaian disk tidak terbaca: "${mentah}"`);
  const pakaiGb = Number(mentah) / 1024 / 1024;
  const persen = Math.round((pakaiGb / k.config.diskLimitGb) * 100);
  const db = satuBaris(ambilSql(k, 's3_db'), 's3_db');
  const ukuranMb = wajib(db, 'ukuran_mb');
  const batasKoneksi = wajib(db, 'batas_koneksi');
  const koneksiUser = wajib(db, 'koneksi_user');
  const bukti = [{
    jenis: 'tabel' as const,
    kolom: ['', 'nilai'],
    baris: [
      ['Disk terpakai', `${pakaiGb.toFixed(1)} GB dari ${k.config.diskLimitGb} GB (${persen}%)`],
      ['Ukuran database', `${ukuranMb} MB`],
      ['Koneksi DB user ini / batas per user', `${koneksiUser} / ${batasKoneksi}`],
    ],
  }];
  const tolak = tolakanKoneksi(k);
  bukti[0].baris.push(['Koneksi DB ditolak hosting (7 hari)', tolak ? `${tolak.kejadian} kali, ${tolak.koneksi} koneksi` : 'tidak terbaca']);
  const metrik: Record<string, number> = { diskPersen: persen, dbMb: ukuranMb };
  if (tolak) Object.assign(metrik, { tolakKejadian: tolak.kejadian, tolakKoneksi: tolak.koneksi });
  if (persen >= 90) {
    return hasil('S3', 'gagal', `Disk hampir penuh: ${persen}% terpakai.`, { bukti, metrik, tindakLanjut: 'Bersihkan backup/log lama di Hostinger atau naikkan paket, segera.' });
  }
  if (persen >= 80) {
    return hasil('S3', 'catatan', `Disk ${persen}% terpakai.`, { bukti, metrik, tindakLanjut: 'Rencanakan pembersihan backup/log lama sebelum melewati 90%.' });
  }
  if (tolak && tolak.kejadian > 0) {
    return hasil('S3', 'catatan', `Disk ${persen}% terpakai; database ${ukuranMb} MB. Hosting menolak koneksi database ${tolak.kejadian} kali minggu ini (${tolak.koneksi} koneksi), terakhir ${tolak.terakhir}.`, {
      bukti, metrik,
      tindakLanjut: 'Cek Access Log hPanel di jam penolakan untuk melihat sumber lonjakan; API sudah mencoba ulang otomatis dan menjawab 503 bila tetap sibuk.',
    });
  }
  return hasil('S3', 'lolos', `Disk ${persen}% terpakai; database ${ukuranMb} MB.`, { bukti, metrik });
}

/**
 * Penolakan koneksi MySQL oleh Hostinger dalam 7 hari terakhir, dari ~/.logs/mysql_connection_limit.log.
 * null = tidak terbaca (bagian tidak ada, atau ada baris yang waktunya tak terurai) — tidak pernah dianggap 0.
 */
function tolakanKoneksi(k: Konteks): { kejadian: number; koneksi: number; terakhir: string } | null {
  const mentah = k.berkas.s3_tolak;
  if (mentah === undefined) return null;
  const batas = k.sekarang.getTime() - 7 * 86_400_000;
  let kejadian = 0;
  let koneksi = 0;
  let terakhir = '';
  for (const baris of mentah.split('\n')) {
    if (baris.trim() === '') continue;
    const t = waktuErrorLogWp(baris.match(/^\[[^\]]*\]/)?.[0] ?? '');
    if (t === null) return null;
    if (t < batas) continue;
    kejadian += 1;
    koneksi += Number(baris.match(/(\d+) refused/)?.[1] ?? 0);
    terakhir = baris.slice(1, baris.indexOf(']'));
  }
  return { kejadian, koneksi, terakhir };
}
