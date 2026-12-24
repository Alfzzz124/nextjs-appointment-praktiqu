// tests/unit/packages/emails.test.ts
import { describe, expect, it } from 'vitest';
import { buildPackageConfirmationEmail, buildPackageReminderEmail, buildPurchasePaidAfterCancelEmail } from '@/services/packages/emails';

const base = {
  clientName: 'Ada <b>', packageName: 'Paket Terapi 4 Sesi', professionalName: 'Dianda',
  sessions: [{ serviceName: 'Tes Psikologi', tanggal: 'Kamis, 10 Desember 2026', jam: '09:00' }],
  remaining: 3, expiresOn: 'Senin, 8 Maret 2027',
  link: 'https://appointment.praktiqu.test/paket/AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-_AbCdE',
};

describe('email konfirmasi paket', () => {
  it('menyebut sesi terjadwal, sisa sesi, masa berlaku, batas batal, dan tautan', () => {
    const e = buildPackageConfirmationEmail(base, 'id');
    expect(e.subject).toBe('Paket Paket Terapi 4 Sesi sudah aktif');
    expect(e.text).toContain('Tes Psikologi: Kamis, 10 Desember 2026, pukul 09:00 (waktu klinik)');
    expect(e.text).toContain('3 sesi lagi bisa Anda jadwalkan');
    expect(e.text).toContain('Paket berlaku sampai Senin, 8 Maret 2027');
    expect(e.text).toContain('24 jam sebelum sesi dimulai');
    expect(e.text).toContain(base.link);
    expect(e.html).toContain(`href="${base.link}"`);
    expect(e.html).toContain('Ada &lt;b&gt;');
  });
  it('semua sesi sudah dijadwalkan, tanpa masa berlaku', () => {
    const e = buildPackageConfirmationEmail({ ...base, remaining: 0, expiresOn: null }, 'id');
    expect(e.text).toContain('Semua sesi sudah dijadwalkan');
    expect(e.text).not.toContain('berlaku sampai');
  });
  it('bahasa Inggris', () => {
    const e = buildPackageConfirmationEmail(base, 'en');
    expect(e.subject).toBe('Your package Paket Terapi 4 Sesi is active');
    expect(e.text).toContain('3 more session(s)');
  });
});

describe('email paket dibayar setelah batal', () => {
  it('untuk admin klinik: harus direfund manual', () => {
    const e = buildPurchasePaidAfterCancelEmail({
      name: 'Admin', clientName: 'Ada', packageName: 'Paket Terapi', purchaseId: 'clp1', wcOrderId: 4001, gateway: 'xendit', amount: 'Rp 1.500.000',
    });
    expect(e.subject).toBe('Pembayaran masuk untuk paket yang sudah dibatalkan: Ada');
    expect(e.text).toContain('Rp 1.500.000');
    expect(e.text).toContain('#4001');
  });
});

describe('email pengingat masa berlaku (spec 2026-12-18 §3)', () => {
  const f = {
    clientName: 'Ada <b>', packageName: 'Paket Terapi 4 Sesi', professionalName: 'Dianda',
    expiresOn: 'Senin, 1 Maret 2027', remaining: 2,
    link: 'https://appointment.praktiqu.test/paket/AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-_AbCdE',
  };
  it('menyebut tanggal berlaku, sisa sesi, dan tautan penjadwalan', () => {
    const e = buildPackageReminderEmail(f, 'id');
    expect(e.subject).toBe('Paket Paket Terapi 4 Sesi berlaku sampai Senin, 1 Maret 2027');
    expect(e.text).toContain('berlaku sampai Senin, 1 Maret 2027; sisa 2 sesi');
    expect(e.text).toContain('hangus');
    expect(e.text).toContain(f.link);
    expect(e.html).toContain(`href="${f.link}"`);
    expect(e.html).toContain('Ada &lt;b&gt;');
  });
  it('bahasa Inggris', () => {
    const e = buildPackageReminderEmail(f, 'en');
    expect(e.subject).toBe('Your package Paket Terapi 4 Sesi is valid until Senin, 1 Maret 2027');
    expect(e.text).toContain('2 session(s) left');
  });
});
