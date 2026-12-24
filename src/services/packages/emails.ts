// src/services/packages/emails.ts
/**
 * Email paket sesi (spec 2026-12-08 §3). Murni: semua masuk sebagai argumen, tanggal dan jam
 * sudah diformat pemanggil (formatWaktu), jadi setiap salinan teruji tanpa mock.
 */
import type { PatientLanguage } from '@/lib/patient-language';
import { escapeHtml, type BuiltEmail } from '@/services/session/reminder-email';

export type PackageConfirmationInput = {
  clientName: string;
  packageName: string;
  professionalName: string;
  sessions: { serviceName: string; tanggal: string; jam: string }[];
  /** Sesi yang masih ditahan menunggu persetujuan psikolog (belum terjadwal). */
  awaitingApproval?: { serviceName: string; tanggal: string; jam: string }[];
  /** Sesi yang masih bisa dijadwalkan. */
  remaining: number;
  /** Tanggal kedaluwarsa yang sudah diformat, atau null (tanpa batas). */
  expiresOn: string | null;
  link: string;
};

export function buildPackageConfirmationEmail(f: PackageConfirmationInput, language: PatientLanguage = 'id'): BuiltEmail {
  const en = language === 'en';
  const subject = en ? `Your package ${f.packageName} is active` : `Paket ${f.packageName} sudah aktif`;
  const hello = en ? `Hello ${f.clientName},` : `Halo ${f.clientName},`;
  const intro = en
    ? `We have received your payment for ${f.packageName} with ${f.professionalName}.`
    : `Pembayaran paket ${f.packageName} bersama ${f.professionalName} sudah kami terima.`;
  const head = f.sessions.length === 0 ? null : en ? 'Your scheduled sessions:' : 'Sesi yang sudah dijadwalkan:';
  const list = f.sessions.map((s) =>
    en ? `${s.serviceName}: ${s.tanggal}, ${s.jam} (clinic time)` : `${s.serviceName}: ${s.tanggal}, pukul ${s.jam} (waktu klinik)`,
  );
  const waiting = f.awaitingApproval ?? [];
  const waitHead = waiting.length === 0 ? null : en ? 'Awaiting psychologist approval:' : 'Menunggu persetujuan psikolog:';
  const waitList = waiting.map((s) =>
    en ? `${s.serviceName}: ${s.tanggal}, ${s.jam} (clinic time)` : `${s.serviceName}: ${s.tanggal}, pukul ${s.jam} (waktu klinik)`,
  );
  const waitNote = waitHead
    ? en
      ? 'These sessions are not confirmed yet. We will email you once the psychologist responds.'
      : 'Sesi ini belum pasti. Kami akan mengabari Anda lewat email setelah psikolog menanggapi.'
    : null;
  const rest =
    f.remaining > 0
      ? en
        ? `You can book ${f.remaining} more session(s) at any time with the link below.`
        : `${f.remaining} sesi lagi bisa Anda jadwalkan kapan saja lewat tautan di bawah.`
      : en
        ? 'All sessions are scheduled. The link below still lets you view or cancel them.'
        : 'Semua sesi sudah dijadwalkan. Tautan di bawah tetap bisa dipakai untuk melihat atau membatalkan jadwal.';
  const valid = f.expiresOn
    ? en
      ? `The package is valid until ${f.expiresOn}. Every session has to take place before then.`
      : `Paket berlaku sampai ${f.expiresOn}. Semua sesi harus berlangsung sebelum tanggal itu.`
    : null;
  const cancel = en
    ? 'You can cancel a session yourself up to 24 hours before it starts; after that it counts as used.'
    : 'Anda bisa membatalkan sesi sendiri paling lambat 24 jam sebelum sesi dimulai; setelah itu sesi dihitung terpakai.';
  const label = en ? 'Manage your package' : 'Atur jadwal paket';
  const keep = en
    ? 'Keep this email: the link is the key to your package. Do not forward it.'
    : 'Simpan email ini: tautannya adalah kunci paket Anda. Jangan diteruskan ke orang lain.';

  const text = [
    hello,
    intro,
    head ? [head, ...list.map((l) => `- ${l}`)].join('\n') : null,
    waitHead ? [waitHead, ...waitList.map((l) => `- ${l}`)].join('\n') : null,
    waitNote,
    rest,
    valid,
    cancel,
    `${label}: ${f.link}`,
    keep,
  ]
    .filter((p): p is string => p !== null)
    .join('\n\n');

  const p = (s: string) => `<p>${escapeHtml(s)}</p>`;
  const html = [
    p(hello),
    p(intro),
    head ? `${p(head)}\n<ul>\n${list.map((l) => `  <li>${escapeHtml(l)}</li>`).join('\n')}\n</ul>` : null,
    waitHead ? `${p(waitHead)}\n<ul>\n${waitList.map((l) => `  <li>${escapeHtml(l)}</li>`).join('\n')}\n</ul>` : null,
    waitNote ? p(waitNote) : null,
    p(rest),
    valid ? p(valid) : null,
    p(cancel),
    `<p><a href="${escapeHtml(f.link)}">${escapeHtml(label)}</a></p>`,
    p(keep),
  ]
    .filter((s): s is string => s !== null)
    .join('\n');

  return { subject, html, text };
}

/** Untuk admin klinik: uang masuk untuk pembelian yang sudah dibatalkan. Refund manual. */
export function buildPurchasePaidAfterCancelEmail(f: {
  name: string;
  clientName: string;
  packageName: string;
  purchaseId: string;
  wcOrderId: number;
  gateway: string;
  amount: string;
}): BuiltEmail {
  const paragraphs = [
    `Halo ${f.name},`,
    `${f.clientName} membayar paket ${f.packageName} setelah pembeliannya dibatalkan (tidak dibayar tepat waktu). Uangnya sudah masuk, tetapi paketnya tetap batal, jadi pembayaran ini perlu dikembalikan ke klien.`,
    `Jumlah: ${f.amount}. Order WooCommerce #${f.wcOrderId} (${f.gateway}). Id pembelian: ${f.purchaseId}.`,
    'Proses pengembaliannya secara manual seperti refund lain.',
  ];
  return {
    subject: `Pembayaran masuk untuk paket yang sudah dibatalkan: ${f.clientName}`,
    text: paragraphs.join('\n\n'),
    html: paragraphs.map((s) => `<p>${escapeHtml(s)}</p>`).join('\n'),
  };
}

export type PackageReminderInput = {
  clientName: string;
  packageName: string;
  professionalName: string;
  /** Tanggal kedaluwarsa yang sudah diformat (formatWaktu, zona klinik). */
  expiresOn: string;
  remaining: number;
  link: string;
};

/** Pengingat masa berlaku H-14 / H-3 (spec 2026-12-18 §3). Gaya sama dengan email konfirmasi paket. */
export function buildPackageReminderEmail(f: PackageReminderInput, language: PatientLanguage = 'id'): BuiltEmail {
  const en = language === 'en';
  const subject = en ? `Your package ${f.packageName} is valid until ${f.expiresOn}` : `Paket ${f.packageName} berlaku sampai ${f.expiresOn}`;
  const hello = en ? `Hello ${f.clientName},` : `Halo ${f.clientName},`;
  const main = en
    ? `Your package ${f.packageName} with ${f.professionalName} is valid until ${f.expiresOn}; ${f.remaining} session(s) left.`
    : `Paket Anda (${f.packageName} bersama ${f.professionalName}) berlaku sampai ${f.expiresOn}; sisa ${f.remaining} sesi.`;
  const rule = en
    ? 'Every session has to take place by that date. Sessions not used by then expire.'
    : 'Semua sesi harus berlangsung paling lambat tanggal itu. Sesi yang belum terpakai setelahnya hangus.';
  const label = en ? 'Book your sessions' : 'Jadwalkan sesi';
  const keep = en
    ? 'The link is the key to your package. Do not forward it.'
    : 'Tautan ini adalah kunci paket Anda. Jangan diteruskan ke orang lain.';

  const text = [hello, main, rule, `${label}: ${f.link}`, keep].join('\n\n');
  const p = (s: string) => `<p>${escapeHtml(s)}</p>`;
  const html = [p(hello), p(main), p(rule), `<p><a href="${escapeHtml(f.link)}">${escapeHtml(label)}</a></p>`, p(keep)].join('\n');
  return { subject, html, text };
}
