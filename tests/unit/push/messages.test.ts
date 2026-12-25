/**
 * Teks notifikasi (spec 2026-12-24-notifikasi-push §8), baris demi baris.
 *
 * Notifikasi terbaca di layar kunci, jadi fungsi-fungsi ini tidak pernah menerima nama klien
 * atau nama layanan. Yang diuji di sini hanya kalimatnya.
 */
import { describe, expect, it } from 'vitest';
import { formatWhen, toClinic, toProfessional, withClinicName } from '@/services/push/messages';

const JUMAT = 'Jumat, 25 Des · 10:00 WIB';
const SABTU = 'Sabtu, 26 Des · 13:00 WIB';
const PSI = 'Pamela Dewi';

describe('formatWhen', () => {
  const start = new Date('2026-12-25T03:00:00Z');

  it.each([
    ['Asia/Jakarta', 'Jumat, 25 Des · 10:00 WIB'],
    ['Asia/Pontianak', 'Jumat, 25 Des · 10:00 WIB'],
    ['Asia/Makassar', 'Jumat, 25 Des · 11:00 WITA'],
    ['Asia/Jayapura', 'Jumat, 25 Des · 12:00 WIT'],
    // Zona lain ditulis tanpa label: 'WIB' yang salah lebih buruk daripada tidak ada.
    ['America/Los_Angeles', 'Kamis, 24 Des · 19:00'],
  ])('%s', (tz, expected) => {
    expect(formatWhen(start, tz)).toBe(expected);
  });

  it('bulan yang namanya sama panjang dengan singkatannya', () => {
    expect(formatWhen(new Date('2027-05-03T02:30:00Z'), 'Asia/Jakarta')).toBe('Senin, 3 Mei · 09:30 WIB');
    expect(formatWhen(new Date('2027-08-17T02:30:00Z'), 'Asia/Jakarta')).toBe('Selasa, 17 Agu · 09:30 WIB');
  });

  it.each([
    ['tanpa jam mulai', null, 'Asia/Jakarta'],
    ['tanggal rusak', new Date(NaN), 'Asia/Jakarta'],
    ['zona waktu rusak', start, 'Bukan/Zona'],
  ])('null, bukan "Invalid Date": %s', (_nama, startsAt, tz) => {
    expect(formatWhen(startsAt, tz)).toBeNull();
  });
});

describe('untuk psikolog', () => {
  it.each([
    [toProfessional.approvalNeeded(JUMAT), 'Perlu persetujuan Anda', 'Jumat, 25 Des · 10:00 WIB'],
    [toProfessional.newBooking(JUMAT), 'Booking baru', 'Jumat, 25 Des · 10:00 WIB'],
    [toProfessional.newBooking(JUMAT, 'manual'), 'Booking baru', 'Jumat, 25 Des · 10:00 WIB · dibuat klinik, belum lunas'],
    [toProfessional.newBooking(JUMAT, 'staff'), 'Booking baru', 'Jumat, 25 Des · 10:00 WIB · dibuat klinik'],
    [toProfessional.confirmed(JUMAT, 'paid'), 'Janji terjadwal', 'Jumat, 25 Des · 10:00 WIB · sudah lunas'],
    [toProfessional.confirmed(JUMAT, 'approved'), 'Janji terjadwal', 'Jumat, 25 Des · 10:00 WIB · disetujui klinik'],
    [toProfessional.cancelled(JUMAT, { kind: 'cancelled', by: 'klien' }), 'Janji dibatalkan', 'Jumat, 25 Des · 10:00 WIB · dibatalkan klien'],
    [toProfessional.cancelled(JUMAT, { kind: 'cancelled', by: 'klinik' }), 'Janji dibatalkan', 'Jumat, 25 Des · 10:00 WIB · dibatalkan klinik'],
    [toProfessional.cancelled(JUMAT, { kind: 'rejected', by: 'klinik' }), 'Janji dibatalkan', 'Jumat, 25 Des · 10:00 WIB · ditolak klinik'],
    [toProfessional.cancelled(JUMAT, { kind: 'unpaid' }), 'Janji dibatalkan', 'Jumat, 25 Des · 10:00 WIB · paketnya tidak dibayar'],
    [toProfessional.moved(JUMAT, SABTU), 'Jadwal dipindah', 'Jumat, 25 Des · 10:00 WIB → Sabtu, 26 Des · 13:00 WIB'],
    [toProfessional.newSessions(3, JUMAT, 0), '3 sesi baru', 'Paling dekat Jumat, 25 Des · 10:00 WIB'],
    [toProfessional.newSessions(3, JUMAT, 2), '3 sesi baru', 'Paling dekat Jumat, 25 Des · 10:00 WIB · 2 perlu persetujuan Anda'],
    [toProfessional.cancelledMany(5, JUMAT, { kind: 'cancelled', by: 'klinik' }), '5 janji dibatalkan', 'Dibatalkan klinik. Paling dekat Jumat, 25 Des · 10:00 WIB'],
    [toProfessional.cancelledMany(5, JUMAT, { kind: 'unpaid' }), '5 janji dibatalkan', 'Paketnya tidak dibayar. Paling dekat Jumat, 25 Des · 10:00 WIB'],
  ])('%#: %o', (text, title, body) => {
    expect(text).toEqual({ title, body });
  });
});

describe('untuk klinik', () => {
  it.each([
    [toClinic.paid(JUMAT, PSI, {}), 'Pembayaran masuk', 'Jumat, 25 Des · 10:00 WIB · Pamela Dewi'],
    [toClinic.paid(JUMAT, PSI, { awaitingApproval: true }), 'Pembayaran masuk', 'Jumat, 25 Des · 10:00 WIB · Pamela Dewi · menunggu persetujuan psikolog'],
    [toClinic.paid(JUMAT, PSI, { free: true }), 'Booking baru', 'Jumat, 25 Des · 10:00 WIB · Pamela Dewi'],
    [toClinic.packagePaid(PSI, false), 'Pembayaran masuk', 'Paket sesi · Pamela Dewi'],
    [toClinic.packagePaid(PSI, true), 'Paket baru', 'Paket sesi · Pamela Dewi'],
    [toClinic.billPaid(PSI), 'Pembayaran masuk', 'Tagihan sesi · Pamela Dewi'],
    [toClinic.refund(JUMAT, PSI, { kind: 'cancelled', by: 'klien' }), 'Perlu refund', 'Jumat, 25 Des · 10:00 WIB · Pamela Dewi · dibatalkan klien setelah lunas'],
    [toClinic.refund(JUMAT, PSI, { kind: 'cancelled', by: 'psikolog' }), 'Perlu refund', 'Jumat, 25 Des · 10:00 WIB · Pamela Dewi · dibatalkan psikolog setelah lunas'],
    [toClinic.refund(JUMAT, PSI, { kind: 'cancelled', by: 'klinik' }), 'Perlu refund', 'Jumat, 25 Des · 10:00 WIB · Pamela Dewi · dibatalkan klinik setelah lunas'],
    [toClinic.refund(JUMAT, PSI, { kind: 'rejected', by: 'psikolog' }), 'Perlu refund', 'Jumat, 25 Des · 10:00 WIB · Pamela Dewi · ditolak psikolog'],
    [toClinic.refund(JUMAT, PSI, { kind: 'paid-late' }), 'Perlu refund', 'Jumat, 25 Des · 10:00 WIB · Pamela Dewi · dibayar setelah dibatalkan'],
    [toClinic.packageRefund(PSI, { kind: 'cancelled', by: 'klinik' }), 'Perlu refund', 'Paket sesi · Pamela Dewi · dibatalkan klinik'],
    [toClinic.packageRefund(PSI, { kind: 'paid-late' }), 'Perlu refund', 'Paket sesi · Pamela Dewi · dibayar setelah dibatalkan'],
    [toClinic.approvalUnanswered(JUMAT, PSI), 'Persetujuan belum dijawab', 'Jumat, 25 Des · 10:00 WIB · Pamela Dewi'],
    [toClinic.cancelled(JUMAT, PSI, { kind: 'cancelled', by: 'psikolog' }), 'Janji dibatalkan', 'Jumat, 25 Des · 10:00 WIB · Pamela Dewi · dibatalkan psikolog'],
    [toClinic.cancelled(JUMAT, PSI, { kind: 'rejected', by: 'psikolog' }), 'Janji dibatalkan', 'Jumat, 25 Des · 10:00 WIB · Pamela Dewi · ditolak psikolog'],
    [toClinic.cancelled(JUMAT, PSI, { kind: 'unpaid' }), 'Janji dibatalkan', 'Jumat, 25 Des · 10:00 WIB · Pamela Dewi · paketnya tidak dibayar'],
    [toClinic.moved(JUMAT, SABTU, PSI), 'Jadwal dipindah', 'Jumat, 25 Des · 10:00 WIB → Sabtu, 26 Des · 13:00 WIB · Pamela Dewi'],
    [toClinic.cancelledMany(5, [PSI, PSI], 0), '5 janji dibatalkan', 'Pamela Dewi'],
    [toClinic.cancelledMany(5, [PSI, 'Dianda'], 2), '5 janji dibatalkan', 'Beberapa psikolog · 2 perlu refund'],
  ])('%#: %o', (text, title, body) => {
    expect(text).toEqual({ title, body });
  });
});

describe('data yang tidak lengkap', () => {
  it('bagian yang tidak diketahui tidak ditulis', () => {
    expect(toClinic.paid(null, PSI, { awaitingApproval: true }).body).toBe('Pamela Dewi · menunggu persetujuan psikolog');
    expect(toClinic.refund(null, '  ', { kind: 'paid-late' }).body).toBe('dibayar setelah dibatalkan');
    expect(toClinic.moved(null, SABTU, PSI).body).toBe('Sabtu, 26 Des · 13:00 WIB · Pamela Dewi');
    expect(toProfessional.moved(null, SABTU).body).toBe('Sabtu, 26 Des · 13:00 WIB');
  });

  it('nama yang sangat panjang dipotong utuh per huruf, baris baru diratakan', () => {
    const body = toClinic.packagePaid(`Dr.\n${'🧠'.repeat(250)}`, false).body;
    expect(body).toBe(`Paket sesi · Dr. ${'🧠'.repeat(75)}…`);
  });

  it('nama klinik ditambahkan di akhir hanya bila ada', () => {
    const text = toClinic.packagePaid(PSI, false);
    expect(withClinicName(text, 'Klinik Teduh')).toEqual({ title: 'Pembayaran masuk', body: 'Paket sesi · Pamela Dewi · Klinik Teduh' });
    expect(withClinicName(text, null)).toEqual(text);
  });
});
