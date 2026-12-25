/**
 * Alamat push yang boleh kami panggil (spec 2026-12-24-notifikasi-push §10).
 *
 * Endpoint datang dari browser, lalu server ini memanggilnya. Tanpa daftar host, siapa pun
 * yang punya akun bisa menyuruh server memanggil alamat pilihannya.
 */
import { describe, expect, it } from 'vitest';
import { checkPushEndpoint, decodedBytes, endpointHash } from '@/services/push/endpoint';

describe('checkPushEndpoint', () => {
  it.each([
    'https://fcm.googleapis.com/fcm/send/abc:APA91b',
    'https://jmt17.google.com/fcm/send/abc',
    'https://updates.push.services.mozilla.com/wpush/v2/gAAAA',
    'https://web.push.apple.com/QGuQyavXutnMH8',
    'https://wns2-sg2p.notify.windows.com/w/?token=BQYAAAB',
    // Port bawaan yang ditulis tetap port bawaan.
    'https://fcm.googleapis.com:443/fcm/send/abc',
  ])('menerima %s', (endpoint) => {
    expect(checkPushEndpoint(endpoint).ok).toBe(true);
  });

  it.each([
    'https://fcm.googleapis.com.evil.example/fcm/send/abc',
    'https://evil.example/#fcm.googleapis.com',
    'https://evil.example/?h=web.push.apple.com',
    'https://evilpush.apple.com/x',
    'https://push.apple.com/x',
    'https://notify.windows.com.evil.example/w',
    'https://fcm.googleapis.com./fcm/send/abc',
    'https://10.0.0.1/x',
    'https://[::1]/x',
    'https://localhost/x',
  ])('menolak host di luar daftar: %s', (endpoint) => {
    expect(checkPushEndpoint(endpoint)).toEqual({ ok: false, reason: 'unsupported' });
  });

  it.each([
    ['bukan https', 'http://fcm.googleapis.com/fcm/send/abc'],
    ['nama pengguna di alamat', 'https://a@fcm.googleapis.com/x'],
    ['kata sandi di alamat', 'https://a:b@fcm.googleapis.com/x'],
    ['port lain', 'https://fcm.googleapis.com:8443/x'],
    ['bukan alamat', 'fcm.googleapis.com/x'],
    ['kosong', ''],
    ['terlalu panjang', `https://fcm.googleapis.com/${'a'.repeat(2048 - 27 + 1)}`],
  ])('menolak bentuk yang salah: %s', (_nama, endpoint) => {
    expect(checkPushEndpoint(endpoint)).toEqual({ ok: false, reason: 'invalid' });
  });

  it('menerima tepat 2.048 karakter', () => {
    const endpoint = `https://fcm.googleapis.com/${'a'.repeat(2048 - 27)}`;
    expect(endpoint).toHaveLength(2048);
    expect(checkPushEndpoint(endpoint).ok).toBe(true);
  });
});

describe('endpointHash', () => {
  it('sha256 heksadesimal dari teks mentahnya, sama dengan yang dihitung Laravel', () => {
    // printf 'https://web.push.apple.com/abc' | sha256sum
    expect(endpointHash('https://web.push.apple.com/abc')).toBe(
      '3333140aac13e319742cc23ced811fe20c92632f4fba808301416da9d9e50796',
    );
  });
});

describe('decodedBytes', () => {
  it('panjang asli kunci, dan null untuk teks di luar base64url', () => {
    expect(decodedBytes('AAECAwQFBgcICQoLDA0ODw')).toHaveLength(16);
    expect(decodedBytes('AAECAwQFBgcICQoLDA0ODw==')).toBeNull();
    expect(decodedBytes('AAEC+/8')).toBeNull();
    expect(decodedBytes('AAEC AwQ')).toBeNull();
  });
});
