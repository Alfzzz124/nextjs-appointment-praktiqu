// tests/maintenance/render-html.test.ts
import { describe, expect, it } from 'vitest';
import { DAFTAR } from '../../scripts/maintenance/daftar';
import type { HasilItem } from '../../scripts/maintenance/kontrak';
import { esc, susunHtml } from '../../scripts/maintenance/render/html';

const semua = (status: HasilItem['status']): HasilItem[] =>
  DAFTAR.map((i) => ({ id: i.id, status, deskripsi: `hasil ${i.id}`, bukti: [], oleh: 'script' }));

const dasar = { tanggal: '2026-12-07', pemeriksa: 'Ahmad', commitLive: 'a51ae17', kesimpulan: 'Semua aman.\nBaris dua.', items: DAFTAR };

describe('susunHtml', () => {
  it('halaman 1: judul, minggu, periode, verdict, kesimpulan', () => {
    const html = susunHtml({ ...dasar, hasil: semua('lolos') });
    expect(html).toContain('Laporan pemeliharaan mingguan Praktiqu');
    expect(html).toContain('Minggu ke-50');
    expect(html).toContain('Senin, 7 Desember 2026');
    expect(html).toContain('30 Nov – 6 Des 2026');
    expect(html).toContain('>Aman<');
    expect(html).toContain('28 dari 28 uji lolos');
    expect(html).toContain('Semua aman.<br>Baris dua.');
    expect(html).toContain('a51ae17');
  });

  it('verdict tidak aman bila ada kritis gagal', () => {
    const hasil = semua('lolos').map((h) => (h.id === 'D2' ? { ...h, status: 'gagal' as const } : h));
    expect(susunHtml({ ...dasar, hasil })).toContain('>Tidak aman<');
  });

  it('satu kartu lampiran per item, urut sesuai DAFTAR', () => {
    const html = susunHtml({ ...dasar, hasil: semua('lolos') });
    const urutan = [...html.matchAll(/data-item="([A-Z]\d)"/g)].map((m) => m[1]);
    expect(urutan).toEqual(DAFTAR.map((i) => i.id));
  });

  it('item tanpa hasil tampil sebagai tidak diperiksa', () => {
    const html = susunHtml({ ...dasar, hasil: [] });
    expect(html).toContain('>Aman dengan catatan<');
    expect(html).toContain('0 dari 28 uji lolos');
  });

  it('meng-escape isi dari data', () => {
    const hasil = semua('lolos').map((h) => (h.id === 'A1' ? { ...h, deskripsi: '<script>alert(1)</script>' } : h));
    const html = susunHtml({ ...dasar, hasil });
    expect(html).not.toContain('<script>alert(1)');
    expect(html).toContain('&lt;script&gt;');
  });

  it('merender tabel bukti, tabel kosong, dan screenshot', () => {
    const hasil = semua('lolos').map((h) => {
      if (h.id === 'D1') return { ...h, bukti: [{ jenis: 'tabel' as const, kolom: ['janji', 'tanggal'], baris: [] }] };
      if (h.id === 'S4') return { ...h, bukti: [{ jenis: 'screenshot' as const, berkas: 'manual/S4.png', keterangan: 'S4.png' }] };
      return h;
    });
    const html = susunHtml({ ...dasar, hasil });
    expect(html).toContain('(tidak ada baris)');
    expect(html).toContain('src="manual/S4.png"');
  });

  it('esc', () => expect(esc(`a&b<"'>`)).toBe('a&amp;b&lt;&quot;&#39;&gt;'));

  it('bagian Perbaikan: tabel ter-escape sesudah kesimpulan, sebelum ringkasan', () => {
    const html = susunHtml({
      ...dasar, hasil: semua('lolos'),
      perbaikan: [
        { judul: 'Cache <b>Google</b>', item: 'G3', status: 'live', keterangan: 'PR #93 & #94' },
        { judul: 'Izin tulis', item: '', status: 'menunggu', keterangan: 'Menunggu Dianda' },
        { judul: 'Terjemahan', item: 'B2', status: 'belum_live', keterangan: '' },
      ],
    });
    expect(html).toContain('<h2>Perbaikan minggu ini</h2>');
    expect(html).toContain('Cache &lt;b&gt;Google&lt;/b&gt;');
    expect(html).toContain('PR #93 &amp; #94');
    expect(html).toContain('Sudah live');
    expect(html).toContain('Live, menunggu tindakan');
    expect(html).toContain('Belum live');
    const i = (t: string) => html.indexOf(t);
    expect(i('<h2>Kesimpulan</h2>')).toBeLessThan(i('<h2>Perbaikan minggu ini</h2>'));
    expect(i('<h2>Perbaikan minggu ini</h2>')).toBeLessThan(i('<h2>Ringkasan per area</h2>'));
  });

  it('tanpa perbaikan, bagian Perbaikan tidak muncul', () => {
    expect(susunHtml({ ...dasar, hasil: semua('lolos') })).not.toContain('Perbaikan minggu ini');
    expect(susunHtml({ ...dasar, hasil: semua('lolos'), perbaikan: [] })).not.toContain('Perbaikan minggu ini');
  });
});
