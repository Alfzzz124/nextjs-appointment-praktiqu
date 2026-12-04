// scripts/maintenance/pemeriksa/data.ts
import { ambilSql, type Konteks } from '../runner';
import type { HasilItem, Status } from '../kontrak';
import type { Baris } from '../sumber/ssh-sql';
import { hasil, tabelDari, wajib } from './bantu';

/** Tabel bukti dibatasi 20 baris supaya lampiran tetap terbaca; jumlah lengkap ada di deskripsi. */
const MAKS_BARIS = 20;

function daftarBaris(
  id: string, rows: Baris[], kolom: string[], batasKueri: number,
  jikaAda: { status: Status; teks: (jumlah: string) => string; tindakLanjut: string },
  jikaKosong: string,
): HasilItem {
  const bukti = [tabelDari(rows.slice(0, MAKS_BARIS), kolom)];
  if (rows.length === 0) return hasil(id, 'lolos', jikaKosong, { bukti, metrik: { jumlah: 0 } });
  const jumlah = rows.length >= batasKueri ? `${batasKueri}+` : String(rows.length);
  return hasil(id, jikaAda.status, jikaAda.teks(jumlah), {
    bukti,
    metrik: { jumlah: rows.length },
    teknis: rows.length > MAKS_BARIS ? `Tabel hanya menampilkan ${MAKS_BARIS} baris pertama.` : undefined,
    tindakLanjut: jikaAda.tindakLanjut,
  });
}

export function periksaD1(k: Konteks): HasilItem {
  return daftarBaris('D1', ambilSql(k, 'd1_pending_lewat'), ['janji', 'psikolog', 'klinik', 'tanggal'], 200, {
    status: 'catatan',
    teks: (n) => `${n} janji dalam 90 hari terakhir masih berstatus pending padahal tanggalnya sudah lewat.`,
    tindakLanjut: 'Minta staf klinik terkait menandai janji tersebut selesai atau batal.',
  }, 'Tidak ada janji pending yang tanggalnya sudah lewat dalam 90 hari terakhir.');
}

export function periksaD2(k: Konteks): HasilItem {
  return daftarBaris('D2', ambilSql(k, 'd2_bentrok'), ['janji_a', 'janji_b', 'psikolog', 'tanggal', 'mulai_a', 'mulai_b'], 100, {
    status: 'gagal',
    teks: (n) => `${n} pasang janji mendatang bentrok: psikolog sama, jam tumpang tindih.`,
    tindakLanjut: 'Hubungi klinik untuk memindahkan salah satu janji, lalu cari tahu kenapa slot itu bisa dipesan dua kali.',
  }, 'Tidak ada janji mendatang yang bentrok.');
}

export function periksaD3(k: Konteks): HasilItem {
  return daftarBaris('D3', ambilSql(k, 'd3_tanpa_harga'), ['janji', 'psikolog', 'klinik', 'layanan', 'tanggal'], 100, {
    status: 'catatan',
    teks: (n) => `${n} janji mendatang memakai layanan yang sudah nonaktif atau tidak ada lagi.`,
    tindakLanjut: 'Aktifkan kembali layanannya atau ganti layanan di janji tersebut sebelum ditagih.',
  }, 'Semua janji mendatang memakai layanan yang masih aktif.');
}

export function periksaD4(k: Konteks): HasilItem {
  return daftarBaris('D4', ambilSql(k, 'd4_approval_lama'), ['janji', 'psikolog', 'umur_jam'], 100, {
    status: 'catatan',
    teks: (n) => `${n} booking berbayar menunggu persetujuan psikolog lebih dari 24 jam.`,
    tindakLanjut: 'Ingatkan psikolog terkait untuk menyetujui atau menolak; klien sudah membayar.',
  }, 'Tidak ada booking yang menunggu persetujuan lebih dari 24 jam.');
}

export function periksaP3(k: Konteks): HasilItem {
  return daftarBaris('P3', ambilSql(k, 'p3_bayar_nyangkut'), ['order_wc', 'janji', 'dibayar_utc'], 100, {
    status: 'gagal',
    teks: (n) => `${n} pembayaran lunas minggu ini belum menjadi jadwal maupun menunggu persetujuan.`,
    tindakLanjut: 'Buka janji tersebut di dasbor; jalankan ulang verifikasi pembayaran (/public/payment-verify) atau jadwalkan manual.',
  }, 'Semua pembayaran lunas minggu ini sudah terjadwal atau menunggu persetujuan.');
}

export function periksaG1(k: Konteks): HasilItem {
  const rows = ambilSql(k, 'g1_google');
  const bukti = [tabelDari(rows, ['nama', 'status', 'error_terakhir_utc'])];
  const bermasalah = rows.filter((r) => r.status !== 'active' || wajib(r, 'error_minggu_ini') > 0);
  if (rows.length === 0) {
    return hasil('G1', 'catatan', 'Belum ada psikolog yang menghubungkan Google Calendar.', {
      bukti, tindakLanjut: 'Pastikan tabel google_calendar_connections memang kosong, bukan gagal dibaca.',
    });
  }
  if (bermasalah.length) {
    return hasil('G1', 'catatan', `${bermasalah.length} dari ${rows.length} psikolog bermasalah: ${bermasalah.map((r) => `${r.nama} (${r.status})`).join(', ')}. Selama itu, acara pribadinya tidak menutup slot booking.`, {
      bukti, tindakLanjut: 'Minta psikolog tersebut menyambungkan ulang Google Calendar dari dasbornya.',
    });
  }
  return hasil('G1', 'lolos', `Semua ${rows.length} koneksi Google Calendar aktif tanpa error minggu ini.`, { bukti });
}
