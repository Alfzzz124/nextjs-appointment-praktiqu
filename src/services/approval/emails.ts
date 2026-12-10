/**
 * Email bodies for the psychologist-approval flow. Pure: everything arrives as
 * arguments — no database, network or clock — so every copy is testable without a mock.
 * Indonesian, like the session reminders. The two CLIENT emails also have an English
 * version, picked by the patient's language (lib/patient-language.ts); staff mails
 * (psychologist, admin) stay Indonesian.
 *
 * Source of truth: docs/superpowers/specs/2026-10-19-approval-psikolog-design.md §7.6
 */
import { escapeHtml, formatWaktu, type BuiltEmail } from '@/services/session/reminder-email';
import type { PatientLanguage } from '@/lib/patient-language';

export interface SessionMailFacts {
  clientName: string;
  professionalName: string;
  serviceName: string;
  /** Session start in UTC. */
  startsAtUtc: Date;
  /** Clinic zone, e.g. 'Asia/Jakarta'. */
  timezone: string;
}

function rincian(f: SessionMailFacts, language: PatientLanguage = 'id'): { html: string; text: string } {
  const { tanggal, jam } = formatWaktu(f.startsAtUtc, f.timezone, language);
  const rows: Array<[string, string]> =
    language === 'en'
      ? [
          ['Service', f.serviceName],
          ['Date', tanggal],
          ['Time', `${jam} (${f.timezone})`],
          ['Psychologist', f.professionalName],
          ['Client', f.clientName],
        ]
      : [
          ['Layanan', f.serviceName],
          ['Tanggal', tanggal],
          ['Waktu', jam],
          ['Psikolog', f.professionalName],
          ['Klien', f.clientName],
        ];
  return {
    html: `<ul>\n${rows.map(([k, v]) => `  <li>${k}: ${escapeHtml(v)}</li>`).join('\n')}\n</ul>`,
    text: rows.map(([k, v]) => `${k}: ${v}`).join('\n'),
  };
}

function tautan(link: string, label: string): { html: string; text: string } {
  return { html: `<p><a href="${escapeHtml(link)}">${label}</a></p>`, text: `${label}: ${link}` };
}

export function buildClientAwaitingEmail(
  f: SessionMailFacts,
  language: PatientLanguage = 'id',
  opts: { paket?: boolean } = {},
): BuiltEmail {
  if (language === 'en') {
    const r = rincian(f, 'en');
    const subject = opts.paket
      ? 'Your package session is waiting for the psychologist to confirm'
      : 'Payment received — waiting for the psychologist to confirm';
    const intro = opts.paket
      ? 'The session below from your package has been booked.'
      : 'We have received your payment for the session below.';
    const ifNot = opts.paket
      ? 'If the psychologist cannot take this time, this session goes back to your package and you can book another time.'
      : 'If the psychologist cannot take this time, the clinic will refund your payment.';
    const html = `<p>Hello ${escapeHtml(f.clientName)},</p>
<p>${intro}</p>
${r.html}
<p>Your psychologist, ${escapeHtml(f.professionalName)}, will confirm this time. We will email you again once it is confirmed.</p>
<p>${ifNot}</p>`;
    const text = `Hello ${f.clientName},

${intro}

${r.text}

Your psychologist, ${f.professionalName}, will confirm this time. We will email you again once it is confirmed.

${ifNot}`;
    return { subject, html, text };
  }

  const r = rincian(f);
  const subject = opts.paket
    ? 'Sesi paket Anda menunggu konfirmasi psikolog'
    : 'Pembayaran diterima — menunggu konfirmasi psikolog';
  const intro = opts.paket
    ? 'Sesi berikut dari paket Anda sudah kami catat.'
    : 'Pembayaran Anda untuk sesi berikut sudah kami terima.';
  const ifNot = opts.paket
    ? 'Kalau psikolog tidak dapat menerima jadwal ini, sesi ini kembali ke kuota paket Anda dan bisa dijadwalkan ulang.'
    : 'Kalau psikolog tidak dapat menerima jadwal ini, klinik akan mengembalikan dana Anda.';
  const html = `<p>Halo ${escapeHtml(f.clientName)},</p>
<p>${intro}</p>
${r.html}
<p>Psikolog ${escapeHtml(f.professionalName)} akan mengonfirmasi jadwal ini. Kami akan mengirim email lagi begitu jadwalnya dikonfirmasi.</p>
<p>${ifNot}</p>`;
  const text = `Halo ${f.clientName},

${intro}

${r.text}

Psikolog ${f.professionalName} akan mengonfirmasi jadwal ini. Kami akan mengirim email lagi begitu jadwalnya dikonfirmasi.

${ifNot}`;
  return { subject, html, text };
}

export interface ProfessionalRequestInput extends SessionMailFacts {
  /** The dashboard page for this request (login required). */
  link: string;
  /**
   * The no-login page for this request (spec 2026-10-29): `?aksi=tolak` opens it on the
   * reject form. Opening it decides nothing — the page needs a button press.
   */
  actionLink: string;
  /** Null for the first mail; when the booking was paid, for a reminder. */
  waitingSince: Date | null;
}

export function buildProfessionalRequestEmail(f: ProfessionalRequestInput): BuiltEmail {
  const r = rincian(f);
  const t = tautan(f.link, 'Buka di dashboard');
  const tolakLink = `${f.actionLink}?aksi=tolak`;
  const aksiHtml = `<p><a href="${escapeHtml(f.actionLink)}">Setujui jadwal</a> · <a href="${escapeHtml(tolakLink)}">Tolak permintaan</a></p>`;
  const aksiText = `Setujui jadwal: ${f.actionLink}\nTolak permintaan: ${tolakLink}`;
  const peringatan = 'Tautan ini khusus untuk Anda, jangan diteruskan. Berlaku sampai booking diputuskan atau sesi dimulai.';
  const { tanggal, jam } = formatWaktu(f.startsAtUtc, f.timezone);

  let subject: string;
  let pembukaHtml: string;
  let pembukaText: string;
  if (f.waitingSince === null) {
    subject = `Booking baru menunggu persetujuan Anda: ${tanggal} pukul ${jam}`;
    pembukaHtml = `${escapeHtml(f.clientName)} sudah membayar sesi berikut dan menunggu persetujuan Anda.`;
    pembukaText = `${f.clientName} sudah membayar sesi berikut dan menunggu persetujuan Anda.`;
  } else {
    const sejak = formatWaktu(f.waitingSince, f.timezone);
    subject = `Pengingat: booking ${f.clientName} masih menunggu persetujuan Anda`;
    pembukaHtml = `Booking dari ${escapeHtml(f.clientName)} masih menunggu persetujuan Anda sejak ${sejak.tanggal} pukul ${sejak.jam}.`;
    pembukaText = `Booking dari ${f.clientName} masih menunggu persetujuan Anda sejak ${sejak.tanggal} pukul ${sejak.jam}.`;
  }

  const penutup = 'Jadwal ini tetap terkunci sampai Anda menyetujui atau menolaknya. Klien baru menerima konfirmasi setelah Anda menyetujui.';
  const html = `<p>Halo ${escapeHtml(f.professionalName)},</p>
<p>${pembukaHtml}</p>
${r.html}
${aksiHtml}
<p>${peringatan}</p>
${t.html}
<p>${penutup}</p>`;
  const text = `Halo ${f.professionalName},

${pembukaText}

${r.text}

${aksiText}

${peringatan}

${t.text}

${penutup}`;
  return { subject, html, text };
}

export interface AdminEscalationInput extends SessionMailFacts {
  adminName: string;
  link: string;
  requestedAt: Date;
}

export function buildAdminEscalationEmail(f: AdminEscalationInput): BuiltEmail {
  const r = rincian(f);
  const t = tautan(f.link, 'Buka antrean persetujuan');
  const { tanggal } = formatWaktu(f.startsAtUtc, f.timezone);
  const sejak = formatWaktu(f.requestedAt, f.timezone);

  const subject = `Booking menunggu persetujuan psikolog: ${f.professionalName}, ${tanggal}`;
  const isiText = `Booking berikut sudah dibayar klien, tetapi belum disetujui psikolog ${f.professionalName} sejak ${sejak.tanggal} pukul ${sejak.jam}.`;
  const isiHtml = `Booking berikut sudah dibayar klien, tetapi belum disetujui psikolog ${escapeHtml(f.professionalName)} sejak ${sejak.tanggal} pukul ${sejak.jam}.`;
  const penutup = 'Anda bisa menyetujui atau menolaknya atas nama psikolog.';
  const html = `<p>Halo ${escapeHtml(f.adminName)},</p>
<p>${isiHtml}</p>
${r.html}
${t.html}
<p>${penutup}</p>`;
  const text = `Halo ${f.adminName},

${isiText}

${r.text}

${t.text}

${penutup}`;
  return { subject, html, text };
}

export interface ClientRejectedInput extends SessionMailFacts {
  clinicName: string;
  clinicEmail: string | null;
  clinicPhone: string | null;
}

/** The psychologist's reason is internal (spec §2) and deliberately not an input here. */
export function buildClientRejectedEmail(
  f: ClientRejectedInput,
  language: PatientLanguage = 'id',
  opts: { paket?: boolean } = {},
): BuiltEmail {
  const kontak = [f.clinicEmail, f.clinicPhone].filter((v): v is string => !!v && v.trim() !== '').join(' · ');
  if (language === 'en') {
    const r = rincian(f, 'en');
    const about = opts.paket ? 'For help choosing another time' : 'For questions about the refund, or to choose another time';
    const contactText = `${about}, contact ${f.clinicName}${kontak ? `: ${kontak}` : ''}.`;
    const contactHtml = `${about}, contact ${escapeHtml(f.clinicName)}${kontak ? `: ${escapeHtml(kontak)}` : ''}.`;
    const money = opts.paket
      ? 'This session goes back to your package. Choose another time through the package link we sent when you bought it.'
      : `Your payment will be refunded by ${f.clinicName}.`;
    const moneyHtml = opts.paket ? escapeHtml(money) : `Your payment will be refunded by ${escapeHtml(f.clinicName)}.`;
    const subject = 'Your session time could not be accepted';
    const html = `<p>Hello ${escapeHtml(f.clientName)},</p>
<p>We are sorry — your psychologist, ${escapeHtml(f.professionalName)}, cannot take the session below.</p>
${r.html}
<p>${moneyHtml}</p>
<p>${contactHtml}</p>`;
    const text = `Hello ${f.clientName},

We are sorry — your psychologist, ${f.professionalName}, cannot take the session below.

${r.text}

${money}

${contactText}`;
    return { subject, html, text };
  }

  const r = rincian(f);
  const tentang = opts.paket
    ? 'Untuk bantuan memilih jadwal lain'
    : 'Untuk pertanyaan tentang pengembalian dana atau untuk memilih jadwal lain';
  const hubungiText = kontak ? `${tentang}, hubungi ${f.clinicName}: ${kontak}.` : `${tentang}, hubungi ${f.clinicName}.`;
  const hubungiHtml = kontak
    ? `${tentang}, hubungi ${escapeHtml(f.clinicName)}: ${escapeHtml(kontak)}.`
    : `${tentang}, hubungi ${escapeHtml(f.clinicName)}.`;
  const uang = opts.paket
    ? 'Sesi ini kembali ke kuota paket Anda. Pilih jadwal lain lewat tautan paket yang kami kirim saat pembelian.'
    : `Pembayaran Anda akan dikembalikan oleh ${f.clinicName}.`;
  const uangHtml = opts.paket ? escapeHtml(uang) : `Pembayaran Anda akan dikembalikan oleh ${escapeHtml(f.clinicName)}.`;

  const subject = 'Jadwal sesi Anda tidak dapat diterima';
  const html = `<p>Halo ${escapeHtml(f.clientName)},</p>
<p>Mohon maaf, psikolog ${escapeHtml(f.professionalName)} tidak dapat menerima jadwal berikut.</p>
${r.html}
<p>${uangHtml}</p>
<p>${hubungiHtml}</p>`;
  const text = `Halo ${f.clientName},

Mohon maaf, psikolog ${f.professionalName} tidak dapat menerima jadwal berikut.

${r.text}

${uang}

${hubungiText}`;
  return { subject, html, text };
}
