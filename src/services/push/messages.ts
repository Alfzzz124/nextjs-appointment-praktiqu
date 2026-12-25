/**
 * Teks notifikasi (spec 2026-12-24-notifikasi-push §8).
 *
 * Notifikasi terbaca di layar kunci. Fungsi-fungsi di sini karena itu tidak menerima nama klien, nama
 * layanan, nama paket, atau nominal sama sekali: yang tidak masuk tidak bisa bocor. Murni, tanpa basis
 * data dan tanpa jam. Bagian yang tidak diketahui (jam yang tidak ada, nama kosong) tidak ditulis.
 */
import { formatWaktu } from '@/services/session/reminder-email';

export interface Text {
  title: string;
  body: string;
}

/** Pelaku, seperti ditulis di notifikasi. Admin, resepsionis, dan super admin semuanya "klinik". */
export type Party = 'klien' | 'klinik' | 'psikolog';

/** Kenapa sebuah janji batal, atau kenapa uangnya harus kembali. */
export type Cause =
  | { kind: 'cancelled'; by: Party }
  | { kind: 'rejected'; by: Party }
  /** Pembelian paketnya dilepas karena tidak dibayar. */
  | { kind: 'unpaid' }
  /** Uangnya baru masuk setelah janjinya batal. */
  | { kind: 'paid-late' };

/** Waktu janji yang sudah diformat (`formatWhen`), atau null bila tidak diketahui. */
type When = string | null;

/** Label zona Indonesia. Zona lain ditulis tanpa label. */
const ZONE_LABEL: Record<string, string> = {
  'Asia/Jakarta': 'WIB',
  'Asia/Pontianak': 'WIB',
  'Asia/Makassar': 'WITA',
  'Asia/Jayapura': 'WIT',
};

/**
 * 'Jumat, 25 Des · 10:00 WIB', di zona waktu janjinya. Tidak ada "besok" atau "hari ini": notifikasi
 * bisa dibaca belakangan. Null bila waktunya tidak ada atau rusak.
 */
export function formatWhen(startsAt: Date | null, timezone: string): string | null {
  if (!startsAt || Number.isNaN(startsAt.getTime())) return null;
  try {
    const { tanggal, jam } = formatWaktu(startsAt, timezone);
    const [hari, tanggalBulan] = tanggal.split(', ');
    const [angka, bulan] = tanggalBulan.split(' ');
    const label = ZONE_LABEL[timezone];
    return `${hari}, ${angka} ${bulan.slice(0, 3)} · ${jam}${label ? ` ${label}` : ''}`;
  } catch {
    // Zona waktu yang tidak dikenal membuat date-fns-tz melempar RangeError.
    return null;
  }
}

/** Nama yang lebih panjang dari ini tidak terbaca di notifikasi, dan isinya dibatasi 4 KB. */
const MAX_NAME = 80;

function shortName(name: string | null | undefined): string {
  const letters = [...(name ?? '').replace(/\s+/g, ' ').trim()];
  return letters.length > MAX_NAME ? `${letters.slice(0, MAX_NAME - 1).join('')}…` : letters.join('');
}

const join = (...parts: (string | null | undefined | false)[]): string => parts.filter(Boolean).join(' · ');
const shift = (from: When, to: When): string => [from, to].filter(Boolean).join(' → ');

function describe(cause: Cause): string {
  switch (cause.kind) {
    case 'cancelled':
      return `dibatalkan ${cause.by}`;
    case 'rejected':
      return `ditolak ${cause.by}`;
    case 'unpaid':
      return 'paketnya tidak dibayar';
    case 'paid-late':
      return 'dibayar setelah dibatalkan';
  }
}

const sentence = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);

const NEW_BOOKING_NOTE = { manual: 'dibuat klinik, belum lunas', staff: 'dibuat klinik' } as const;
const CONFIRMED_NOTE = { paid: 'sudah lunas', approved: 'disetujui klinik' } as const;

export const toProfessional = {
  approvalNeeded: (when: When): Text => ({ title: 'Perlu persetujuan Anda', body: join(when) }),
  /** `manual`: Janji Manual yang belum lunas. `staff`: dibuat klinik dan sudah terjadwal. */
  newBooking: (when: When, by?: keyof typeof NEW_BOOKING_NOTE): Text => ({
    title: 'Booking baru',
    body: join(when, by && NEW_BOOKING_NOTE[by]),
  }),
  confirmed: (when: When, reason: keyof typeof CONFIRMED_NOTE): Text => ({
    title: 'Janji terjadwal',
    body: join(when, CONFIRMED_NOTE[reason]),
  }),
  cancelled: (when: When, cause: Cause): Text => ({ title: 'Janji dibatalkan', body: join(when, describe(cause)) }),
  moved: (from: When, to: When): Text => ({ title: 'Jadwal dipindah', body: shift(from, to) }),
  newSessions: (count: number, nearest: When, awaiting: number): Text => ({
    title: `${count} sesi baru`,
    body: join(nearest && `Paling dekat ${nearest}`, awaiting > 0 && `${awaiting} perlu persetujuan Anda`),
  }),
  cancelledMany: (count: number, nearest: When, cause: Cause): Text => ({
    title: `${count} janji dibatalkan`,
    body: [sentence(describe(cause)), nearest && `Paling dekat ${nearest}`].filter(Boolean).join('. '),
  }),
};

export const toClinic = {
  paid: (when: When, professional: string, o: { awaitingApproval?: boolean; free?: boolean }): Text => ({
    title: o.free ? 'Booking baru' : 'Pembayaran masuk',
    body: join(when, shortName(professional), o.awaitingApproval && 'menunggu persetujuan psikolog'),
  }),
  packagePaid: (professional: string, free: boolean): Text => ({
    title: free ? 'Paket baru' : 'Pembayaran masuk',
    body: join('Paket sesi', shortName(professional)),
  }),
  billPaid: (professional: string): Text => ({
    title: 'Pembayaran masuk',
    body: join('Tagihan sesi', shortName(professional)),
  }),
  refund: (when: When, professional: string, cause: Cause): Text => ({
    title: 'Perlu refund',
    body: join(when, shortName(professional), describe(cause) + (cause.kind === 'cancelled' ? ' setelah lunas' : '')),
  }),
  packageRefund: (professional: string, cause: Cause): Text => ({
    title: 'Perlu refund',
    body: join('Paket sesi', shortName(professional), describe(cause)),
  }),
  approvalUnanswered: (when: When, professional: string): Text => ({
    title: 'Persetujuan belum dijawab',
    body: join(when, shortName(professional)),
  }),
  cancelled: (when: When, professional: string, cause: Cause): Text => ({
    title: 'Janji dibatalkan',
    body: join(when, shortName(professional), describe(cause)),
  }),
  moved: (from: When, to: When, professional: string): Text => ({
    title: 'Jadwal dipindah',
    body: join(shift(from, to), shortName(professional)),
  }),
  cancelledMany: (count: number, professionals: string[], refunds: number): Text => ({
    title: `${count} janji dibatalkan`,
    body: join(
      new Set(professionals).size > 1 ? 'Beberapa psikolog' : shortName(professionals[0]),
      refunds > 0 && `${refunds} perlu refund`,
    ),
  }),
};

/** Nama klinik di akhir, untuk penerima yang bekerja di lebih dari satu klinik. */
export function withClinicName(text: Text, clinicName: string | null): Text {
  return clinicName ? { ...text, body: join(text.body, shortName(clinicName)) } : text;
}

/** Notifikasi percobaan sesudah tombol "Nyalakan notifikasi" ditekan. */
export const TEST_MESSAGE: Text = { title: 'Notifikasi aktif', body: 'Kabar jadwal akan muncul di perangkat ini' };
