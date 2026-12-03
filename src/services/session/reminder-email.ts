/**
 * Isi email pengingat sesi.
 *
 * Murni: tidak menyentuh database, jaringan, atau jam. Semua yang dibutuhkan masuk
 * sebagai argumen, jadi ia bisa diuji tanpa satu pun mock.
 *
 * Salinan berbahasa Indonesia — sengaja berbeda dari empat pengirim email lain yang
 * masih berbahasa Inggris. Menyeragamkan yang lain di luar cakupan; lihat §8 spec.
 *
 * Email untuk KLIEN punya versi bahasa Inggris, dipilih lewat `language` (bahasa pasien
 * dari wp_usermeta praktiqu_lang — lihat lib/patient-language.ts). Email untuk
 * profesional selalu berbahasa Indonesia.
 *
 * Nama hari dan bulan dipetakan di sini karena `formatDateTimeInTz` tidak menerima
 * locale. Menambah dukungan locale ke `lib/time.ts` akan menyentuh semua pemanggilnya,
 * dan tidak ada yang membutuhkannya selain email ini.
 *
 * Source of truth: docs/superpowers/specs/2026-09-08-session-reminders-design.md
 */
import { formatDateTimeInTz, getDayOfWeekInTz } from '@/lib/time';
import type { PatientLanguage } from '@/lib/patient-language';

export type ReminderOffset = 'email_24h' | 'email_1h';
export type ReminderRecipient = 'client' | 'professional';

export interface SessionReminderEmailInput {
  offset: ReminderOffset;
  recipient: ReminderRecipient;
  clientName: string;
  professionalName: string;
  /** Jam mulai sesi dalam UTC. */
  startsAtUtc: Date;
  /** Zona waktu klinik, mis. 'Asia/Jakarta'. */
  timezone: string;
  /** Tautan Meet janji ini bila ada; tanpa itu baris 'Link sesi online' tidak ditulis. */
  meetingUrl?: string | null;
  /** Bahasa klien. Hanya berlaku untuk `recipient: 'client'`; bawaan 'id'. */
  language?: PatientLanguage;
}

export interface BuiltEmail {
  subject: string;
  html: string;
  text: string;
}

const HARI = ['Minggu', 'Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu'];
const BULAN = [
  'Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni',
  'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember',
];

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTHS = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

/**
 * 'Kamis, 10 September 2026' + '09:30', pada zona waktu klinik. Dengan 'en':
 * 'Thursday, 10 September 2026' — urutan tanggal tetap hari-bulan-tahun supaya
 * tidak terbaca keliru oleh pembaca AS maupun Eropa.
 */
export function formatWaktu(
  startsAtUtc: Date,
  timezone: string,
  language: PatientLanguage = 'id',
): { tanggal: string; jam: string } {
  const [datePart, jam] = formatDateTimeInTz(startsAtUtc, timezone, 'yyyy-MM-dd HH:mm').split(' ');
  const [tahun, bulan, hariAngka] = datePart.split('-').map(Number);
  const dow = getDayOfWeekInTz(startsAtUtc, timezone);
  const [hari, namaBulan] = language === 'en' ? [DAYS[dow], MONTHS[bulan - 1]] : [HARI[dow], BULAN[bulan - 1]];
  return { tanggal: `${hari}, ${hariAngka} ${namaBulan} ${tahun}`, jam };
}

/**
 * Nama klien/profesional berasal dari wp_usermeta lewat public booking yang hanya
 * memvalidasi panjang (z.string().min(1).max(255)) — tidak ada larangan karakter.
 * Jadi harus di-escape sebelum masuk ke `html`; `text` tetap apa adanya.
 */
export function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function buildSessionReminderEmail(input: SessionReminderEmailInput): BuiltEmail {
  if (input.recipient === 'client' && input.language === 'en') return buildClientReminderEnglish(input);

  const { tanggal, jam } = formatWaktu(input.startsAtUtc, input.timezone);

  // Siapa yang disapa, dan siapa lawan bicaranya di sesi itu.
  const sapaan = input.recipient === 'client' ? input.clientName : input.professionalName;
  const lawan = input.recipient === 'client' ? input.professionalName : input.clientName;
  const peranLawan = input.recipient === 'client' ? 'psikolog' : 'klien';

  const kapan = input.offset === 'email_24h' ? 'besok' : '1 jam lagi';
  const subject =
    input.offset === 'email_24h'
      ? `Pengingat: sesi Anda besok, ${tanggal} pukul ${jam}`
      : `Pengingat: sesi Anda 1 jam lagi, pukul ${jam}`;

  const html = `<p>Halo ${escapeHtml(sapaan)},</p>
<p>Ini pengingat bahwa sesi Anda berlangsung <strong>${kapan}</strong>.</p>
<ul>
  <li>Tanggal: ${tanggal}</li>
  <li>Waktu: ${jam}</li>
  <li>Bersama ${peranLawan}: ${escapeHtml(lawan)}</li>${
    input.meetingUrl
      ? `\n  <li>Link sesi online: <a href="${escapeHtml(input.meetingUrl)}">${escapeHtml(input.meetingUrl)}</a></li>`
      : ''
  }
</ul>
<p>Kalau Anda perlu mengubah jadwal, hubungi klinik sesegera mungkin.</p>`;

  const text = `Halo ${sapaan},

Ini pengingat bahwa sesi Anda berlangsung ${kapan}.

Tanggal: ${tanggal}
Waktu: ${jam}
Bersama ${peranLawan}: ${lawan}${input.meetingUrl ? `\nLink sesi online: ${input.meetingUrl}` : ''}

Kalau Anda perlu mengubah jadwal, hubungi klinik sesegera mungkin.`;

  return { subject, html, text };
}

/**
 * Versi bahasa Inggris untuk klien. Jamnya diberi nama zona klinik: klien yang memilih
 * bahasa Inggris hampir selalu berada di luar Indonesia, dan "09:30" polos terbaca
 * sebagai jam lokalnya.
 */
function buildClientReminderEnglish(input: SessionReminderEmailInput): BuiltEmail {
  const { tanggal, jam } = formatWaktu(input.startsAtUtc, input.timezone, 'en');
  const when = input.offset === 'email_24h' ? 'tomorrow' : 'in 1 hour';
  const subject =
    input.offset === 'email_24h'
      ? `Reminder: your session is tomorrow, ${tanggal} at ${jam}`
      : `Reminder: your session starts in 1 hour, at ${jam}`;
  const waktu = `${jam} (${input.timezone})`;

  const html = `<p>Hello ${escapeHtml(input.clientName)},</p>
<p>This is a reminder that your session is <strong>${when}</strong>.</p>
<ul>
  <li>Date: ${tanggal}</li>
  <li>Time: ${escapeHtml(waktu)}</li>
  <li>With your psychologist: ${escapeHtml(input.professionalName)}</li>${
    input.meetingUrl
      ? `\n  <li>Online session link: <a href="${escapeHtml(input.meetingUrl)}">${escapeHtml(input.meetingUrl)}</a></li>`
      : ''
  }
</ul>
<p>If you need to change the time, please contact the clinic as soon as possible.</p>`;

  const text = `Hello ${input.clientName},

This is a reminder that your session is ${when}.

Date: ${tanggal}
Time: ${waktu}
With your psychologist: ${input.professionalName}${input.meetingUrl ? `\nOnline session link: ${input.meetingUrl}` : ''}

If you need to change the time, please contact the clinic as soon as possible.`;

  return { subject, html, text };
}
