// scripts/maintenance/kontrak.ts
/** Kontrak bersama laporan maintenance mingguan. Spec: docs/superpowers/specs/2026-12-02-laporan-maintenance-mingguan-design.md */

export type Status = 'lolos' | 'catatan' | 'gagal' | 'tidak_diperiksa';
export type Area = 'A' | 'B' | 'P' | 'G' | 'J' | 'D' | 'S';
export type Cara = 'otomatis' | 'manual' | 'semi';

export type Bukti =
  | { jenis: 'screenshot'; berkas: string; keterangan: string }
  | { jenis: 'tabel'; kolom: string[]; baris: string[][] };

export interface HasilItem {
  id: string;
  status: Status;
  /** Bahasa awam, 1–3 kalimat. */
  deskripsi: string;
  bukti: Bukti[];
  /** Endpoint, kode, ID, pesan error. Untuk dev. */
  teknis?: string;
  /** Wajib bila status bukan 'lolos'. */
  tindakLanjut?: string;
  /** Siapa yang benar-benar memeriksa item ini minggu ini. */
  oleh: 'script' | 'manusia';
  /** Angka untuk dibandingkan dengan minggu lalu (mis. S2). */
  metrik?: Record<string, number>;
}

export interface ItemUji {
  id: string;
  area: Area;
  judul: string;
  kritis: boolean;
  /** Cara yang dituju spec. Minggu ini bisa saja dikerjakan manusia — lihat HasilItem.oleh. */
  cara: Cara;
  /** "Kenapa dicek", satu kalimat awam. */
  alasan: string;
}

/** Isi hasil.json yang ditulis `jalankan.ts`. */
export interface BerkasHasil {
  tanggal: string;
  dibuat: string;
  commitLive: string | null;
  hasil: HasilItem[];
}

export const URUTAN_AREA: Area[] = ['A', 'B', 'P', 'G', 'J', 'D', 'S'];

export const NAMA_AREA: Record<Area, string> = {
  A: 'Akses dan login',
  B: 'Booking',
  P: 'Pembayaran',
  G: 'Sinkron Google Calendar',
  J: 'Proses otomatis',
  D: 'Kesehatan data',
  S: 'Server dan rilis',
};

export const STATUS_VALID: Status[] = ['lolos', 'catatan', 'gagal', 'tidak_diperiksa'];
