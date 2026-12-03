/**
 * Murni, tanpa mock: sesi + penerima + offset → subjek dan isi.
 *
 * Yang dipaku di sini adalah hal-hal yang gampang rusak diam-diam: tanggal berbahasa
 * Indonesia, dan perbedaan sudut pandang antara email untuk klien ("sesi Anda dengan
 * Pamela Dewi") dan untuk profesional ("sesi Anda dengan Ada Lovelace").
 */
import { describe, expect, it } from 'vitest';
import { buildSessionReminderEmail } from '@/services/session/reminder-email';

// Kamis, 10 September 2026, 09:30 di Asia/Jakarta = 02:30 UTC.
const STARTS_AT = new Date('2026-09-10T02:30:00Z');

const base = {
  clientName: 'Ada Lovelace',
  professionalName: 'Pamela Dewi',
  startsAtUtc: STARTS_AT,
  timezone: 'Asia/Jakarta',
} as const;

describe('buildSessionReminderEmail', () => {
  it('menulis tanggal dan jam dalam Bahasa Indonesia pada zona waktu klinik', () => {
    const mail = buildSessionReminderEmail({ ...base, offset: 'email_24h', recipient: 'client' });

    expect(mail.text).toContain('Kamis, 10 September 2026');
    expect(mail.text).toContain('09:30');
  });

  it('memberi tahu klien nama profesionalnya', () => {
    const mail = buildSessionReminderEmail({ ...base, offset: 'email_24h', recipient: 'client' });

    expect(mail.text).toContain('Pamela Dewi');
    expect(mail.html).toContain('Ada Lovelace'); // sapaan
  });

  it('memberi tahu profesional nama kliennya', () => {
    const mail = buildSessionReminderEmail({ ...base, offset: 'email_24h', recipient: 'professional' });

    expect(mail.text).toContain('Ada Lovelace');
    expect(mail.html).toContain('Pamela Dewi'); // sapaan
  });

  it('membedakan subjek pengingat besok dari yang satu jam lagi', () => {
    const h24 = buildSessionReminderEmail({ ...base, offset: 'email_24h', recipient: 'client' });
    const h1 = buildSessionReminderEmail({ ...base, offset: 'email_1h', recipient: 'client' });

    expect(h24.subject).not.toBe(h1.subject);
    expect(h24.subject.toLowerCase()).toContain('besok');
    expect(h1.subject).toContain('1 jam');
  });

  it('mengisi ketiga bagian untuk setiap kombinasi', () => {
    for (const offset of ['email_24h', 'email_1h'] as const) {
      for (const recipient of ['client', 'professional'] as const) {
        const mail = buildSessionReminderEmail({ ...base, offset, recipient });
        expect(mail.subject.length).toBeGreaterThan(0);
        expect(mail.html.length).toBeGreaterThan(0);
        expect(mail.text.length).toBeGreaterThan(0);
      }
    }
  });

  it('menghormati zona waktu yang diberikan, bukan zona server', () => {
    const jakarta = buildSessionReminderEmail({ ...base, offset: 'email_1h', recipient: 'client' });
    const utc = buildSessionReminderEmail({ ...base, timezone: 'UTC', offset: 'email_1h', recipient: 'client' });

    expect(jakarta.text).toContain('09:30');
    expect(utc.text).toContain('02:30');
  });

  it('meng-escape markup pada nama sebelum masuk ke html, tapi membiarkan text apa adanya', () => {
    const namaJahat = '<img src=x onerror=alert(1)>Ada';
    const mail = buildSessionReminderEmail({
      ...base,
      clientName: namaJahat,
      offset: 'email_24h',
      recipient: 'professional', // klien jadi "lawan" di email profesional
    });

    expect(mail.html).not.toContain(namaJahat);
    expect(mail.html).toContain('&lt;img src=x onerror=alert(1)&gt;Ada');
    expect(mail.text).toContain(namaJahat);
  });
  describe('tautan sesi online', () => {
    const MEET = 'https://meet.google.com/abc-defg-hij';

    it.each(['email_24h', 'email_1h'] as const)('memuat baris Link sesi online (%s) bila ada tautan', (offset) => {
      for (const recipient of ['client', 'professional'] as const) {
        const mail = buildSessionReminderEmail({ ...base, offset, recipient, meetingUrl: MEET });

        expect(mail.text).toContain(`Link sesi online: ${MEET}`);
        expect(mail.html).toContain(`<a href="${MEET}">${MEET}</a>`);
      }
    });

    it('tidak memuat barisnya bila tidak ada tautan', () => {
      for (const meetingUrl of [undefined, null]) {
        const mail = buildSessionReminderEmail({ ...base, offset: 'email_24h', recipient: 'client', meetingUrl });

        expect(mail.text).not.toContain('Link sesi online');
        expect(mail.html).not.toContain('Link sesi online');
      }
    });

    it('meng-escape tautan di html', () => {
      const mail = buildSessionReminderEmail({
        ...base, offset: 'email_24h', recipient: 'client', meetingUrl: 'https://x.test/?a=1&b="2"',
      });

      expect(mail.html).toContain('a=1&amp;b=&quot;2&quot;');
    });
  });
});

describe('buildSessionReminderEmail — English for clients who chose English', () => {
  it('writes the client copy in English, date included', () => {
    const mail = buildSessionReminderEmail({ ...base, offset: 'email_24h', recipient: 'client', language: 'en' });

    expect(mail.subject).toBe('Reminder: your session is tomorrow, Thursday, 10 September 2026 at 09:30');
    expect(mail.text).toContain('Hello Ada Lovelace,');
    expect(mail.text).toContain('Date: Thursday, 10 September 2026');
    expect(mail.text).toContain('Time: 09:30 (Asia/Jakarta)');
    expect(mail.text).toContain('With your psychologist: Pamela Dewi');
    expect(mail.text).not.toMatch(/Halo|Tanggal|Kamis/);
  });

  it('1-hour reminder and meeting link in English', () => {
    const mail = buildSessionReminderEmail({
      ...base, offset: 'email_1h', recipient: 'client', language: 'en', meetingUrl: 'https://meet.google.com/abc',
    });

    expect(mail.subject).toBe('Reminder: your session starts in 1 hour, at 09:30');
    expect(mail.text).toContain('Online session link: https://meet.google.com/abc');
  });

  it('keeps the professional copy in Indonesian whatever the client chose', () => {
    const mail = buildSessionReminderEmail({ ...base, offset: 'email_24h', recipient: 'professional', language: 'en' });

    expect(mail.text).toContain('Kamis, 10 September 2026');
    expect(mail.text).toContain('Halo Pamela Dewi');
  });
});

