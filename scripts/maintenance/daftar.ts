// scripts/maintenance/daftar.ts
import type { ItemUji } from './kontrak';

/** 28 item uji, spec §5. Urutan di sini = urutan di laporan. */
export const DAFTAR: ItemUji[] = [
  { id: 'A1', area: 'A', judul: 'Login akun admin sampai dasbor', kritis: true, cara: 'otomatis', alasan: 'Kalau admin tidak bisa masuk, jadwal dan janji klinik tidak bisa dikelola.' },
  { id: 'A2', area: 'A', judul: 'Login psikolog uji sampai dasbor', kritis: true, cara: 'otomatis', alasan: 'Psikolog harus bisa masuk untuk melihat dan menyetujui sesi.' },
  { id: 'A3', area: 'A', judul: 'WordPress hidup dan plugin praktiqu-endpoint aktif', kritis: true, cara: 'otomatis', alasan: 'Plugin ini jembatan login; pernah terlepas dan login mati 7 minggu.' },
  { id: 'B1', area: 'B', judul: 'Booking publik di klinik uji', kritis: true, cara: 'otomatis', alasan: 'Kalau ini gagal, klien tidak bisa membuat janji sama sekali.' },
  { id: 'B2', area: 'B', judul: 'Email booking sampai ke klien dan psikolog', kritis: true, cara: 'manual', alasan: 'Klien dan psikolog mengandalkan email untuk tahu jadwalnya.' },
  { id: 'B3', area: 'B', judul: 'Janji uji muncul di dasbor admin dan psikolog', kritis: true, cara: 'otomatis', alasan: 'Janji yang tidak terlihat staf sama saja dengan janji yang hilang.' },
  { id: 'B4', area: 'B', judul: 'Pindah jadwal lalu batal, slot terbuka lagi', kritis: false, cara: 'otomatis', alasan: 'Slot yang tidak terbuka lagi setelah batal mengurangi kapasitas psikolog.' },
  { id: 'B5', area: 'B', judul: 'Psikolog menyetujui booking yang sudah dibayar', kritis: true, cara: 'otomatis', alasan: 'Booking berbayar baru terjadwal setelah disetujui psikolog.' },
  { id: 'P1', area: 'P', judul: 'Halaman pembayaran Xendit terbuka dengan nominal benar', kritis: true, cara: 'otomatis', alasan: 'Klien tidak bisa membayar bila halaman ini gagal atau nominalnya salah.' },
  { id: 'P2', area: 'P', judul: 'Harga USD klinik internasional benar', kritis: false, cara: 'otomatis', alasan: 'Klinik internasional menagih dalam dolar.' },
  { id: 'P3', area: 'P', judul: 'Tidak ada pembayaran nyangkut', kritis: true, cara: 'otomatis', alasan: 'Klien yang sudah membayar harus mendapat jadwal.' },
  { id: 'P4', area: 'P', judul: 'Pembayaran sungguhan booking uji diterima', kritis: true, cara: 'semi', alasan: 'Membuktikan uang masuk dan sistem mengenalinya sebagai lunas.' },
  { id: 'P5', area: 'P', judul: 'Refund booking uji sudah diajukan', kritis: false, cara: 'manual', alasan: 'Uang uji harus kembali supaya pembukuan bersih.' },
  { id: 'G1', area: 'G', judul: 'Koneksi Google Calendar semua psikolog', kritis: false, cara: 'otomatis', alasan: 'Koneksi yang putus membuat acara pribadi psikolog tidak menutup slot booking.' },
  { id: 'G2', area: 'G', judul: 'Booking uji muncul di Google Calendar psikolog', kritis: false, cara: 'manual', alasan: 'Psikolog melihat jadwalnya dari Google Calendar.' },
  { id: 'G3', area: 'G', judul: 'Acara di Google Calendar menutup slot booking', kritis: true, cara: 'semi', alasan: 'Mencegah klien memesan jam saat psikolog punya acara lain.' },
  { id: 'J1', area: 'J', judul: 'Reminder sesi terkirim', kritis: true, cara: 'otomatis', alasan: 'Klien yang tidak diingatkan lebih sering tidak datang.' },
  { id: 'J2', area: 'J', judul: 'Job otomatis tidak macet', kritis: true, cara: 'otomatis', alasan: 'Pembatalan dan penyelesaian otomatis pernah mati diam-diam selama dua bulan.' },
  { id: 'J3', area: 'J', judul: 'Antrean job WordPress sehat', kritis: false, cara: 'otomatis', alasan: 'Antrean yang macet menunda semua proses otomatis.' },
  { id: 'J4', area: 'J', judul: 'Cron pemindaian bentrok hidup', kritis: false, cara: 'otomatis', alasan: 'Pemindaian ini memberi tahu staf bila ada jadwal bentrok.' },
  { id: 'D1', area: 'D', judul: 'Janji pending yang sudah lewat waktunya', kritis: false, cara: 'otomatis', alasan: 'Janji menggantung membingungkan klien dan laporan.' },
  { id: 'D2', area: 'D', judul: 'Janji bentrok', kritis: true, cara: 'otomatis', alasan: 'Dua klien di jam yang sama untuk satu psikolog berarti salah satunya dirugikan.' },
  { id: 'D3', area: 'D', judul: 'Janji mendatang tanpa harga layanan', kritis: false, cara: 'otomatis', alasan: 'Janji yang layanannya hilang tidak bisa ditagih dengan benar.' },
  { id: 'D4', area: 'D', judul: 'Booking menunggu persetujuan terlalu lama', kritis: false, cara: 'otomatis', alasan: 'Klien yang sudah membayar menunggu kepastian jadwal.' },
  { id: 'S1', area: 'S', judul: 'Versi live sama dengan kode terbaru', kritis: false, cara: 'otomatis', alasan: 'Perbaikan yang sudah di-merge belum tentu sudah live.' },
  { id: 'S2', area: 'S', judul: 'Error di log aplikasi', kritis: false, cara: 'otomatis', alasan: 'Lonjakan error adalah tanda awal masalah.' },
  { id: 'S3', area: 'S', judul: 'Kapasitas disk, database, dan koneksi', kritis: false, cara: 'otomatis', alasan: 'Disk yang penuh membuat aplikasi berhenti.' },
  { id: 'S4', area: 'S', judul: 'Backup database terbaru ada', kritis: true, cara: 'manual', alasan: 'Tanpa backup, data yang rusak tidak bisa dipulihkan.' },
];
