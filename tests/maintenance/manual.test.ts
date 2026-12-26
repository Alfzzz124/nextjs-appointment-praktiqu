import { describe, expect, it } from 'vitest';
import type { ItemUji } from '../../scripts/maintenance/kontrak';
import { bacaManual, hasilDariManual, periksaManual, susunKerangkaManual } from '../../scripts/maintenance/manual';

const ITEMS: ItemUji[] = [
  { id: 'B2', area: 'B', judul: 'Email booking sampai', kritis: true, cara: 'manual', alasan: 'x.' },
  { id: 'S4', area: 'S', judul: 'Backup database terbaru ada', kritis: true, cara: 'manual', alasan: 'x.' },
];

describe('manual.yaml', () => {
  it('kerangka bisa dibaca ulang dan semua item tidak_diperiksa', () => {
    const teks = susunKerangkaManual(ITEMS);
    expect(teks).toContain('#   B2 — Email booking sampai');
    const isi = bacaManual(teks);
    expect(Object.keys(isi.item)).toEqual(['B2', 'S4']);
    expect(isi.item.B2.status).toBe('tidak_diperiksa');
    expect(isi.kesimpulan).toBe('');
  });

  it('periksaManual menuntut pemeriksa, kesimpulan, deskripsi, tindak lanjut, dan screenshot yang ada', () => {
    const isi = bacaManual(`
pemeriksa: ""
kesimpulan: ""
item:
  B2: { status: catatan, deskripsi: "", tindakLanjut: "", screenshot: [] }
  S4: { status: lolos, deskripsi: "Backup 6 Des", tindakLanjut: "", screenshot: [hilang.png, "../rahasia"] }
`);
    expect(periksaManual(isi, (f) => f !== 'hilang.png')).toEqual([
      'pemeriksa belum diisi',
      'kesimpulan belum diisi',
      'B2: deskripsi belum diisi',
      'B2: tindakLanjut wajib bila status bukan lolos',
      'B2: minimal satu screenshot',
      'S4: berkas manual/hilang.png tidak ada',
      'S4: nama berkas "../rahasia" tidak valid — pakai huruf, angka, _ - . saja dan akhiran .png/.jpg/.jpeg/.webp',
    ]);
  });

  it('periksaManual dengan idDiharapkan melaporkan id yang hilang dan id yang tidak dikenal', () => {
    const isi = bacaManual(`
pemeriksa: Ahmad
kesimpulan: Aman.
item:
  b2: { status: tidak_diperiksa }
`);
    expect(periksaManual(isi, () => true, ['B2'])).toEqual([
      'B2: belum ada di manual.yaml',
      'b2: id tidak dikenal (bukan item manual minggu ini)',
    ]);
  });

  it('periksaManual tanpa idDiharapkan tidak memeriksa kecocokan id', () => {
    const isi = bacaManual('pemeriksa: A\nkesimpulan: B\nitem:\n  b2: { status: tidak_diperiksa }\n');
    expect(periksaManual(isi, () => true)).toEqual([]);
  });

  it('nama berkas hanya boleh huruf, angka, _ - . dengan akhiran gambar', () => {
    const cek = (f: string) => {
      const isi = bacaManual(`pemeriksa: A\nkesimpulan: B\nitem:\n  B2: { status: lolos, deskripsi: "ok", screenshot: ["${f}"] }\n`);
      return periksaManual(isi, () => true);
    };
    expect(cek('Screenshot 1.png')).toEqual([
      'B2: nama berkas "Screenshot 1.png" tidak valid — pakai huruf, angka, _ - . saja dan akhiran .png/.jpg/.jpeg/.webp',
    ]);
    expect(cek('x.gif')).toEqual([
      'B2: nama berkas "x.gif" tidak valid — pakai huruf, angka, _ - . saja dan akhiran .png/.jpg/.jpeg/.webp',
    ]);
    expect(cek('.png')).toEqual([
      'B2: nama berkas ".png" tidak valid — pakai huruf, angka, _ - . saja dan akhiran .png/.jpg/.jpeg/.webp',
    ]);
    expect(cek('B2-klien.PNG')).toEqual([]);
  });

  it('hasilDariManual: lolos tanpa deskripsi jadi tidak_diperiksa', () => {
    const isi = bacaManual('pemeriksa: A\nkesimpulan: B\nitem:\n  B2: { status: lolos, deskripsi: "", screenshot: [B2.png] }\n');
    expect(hasilDariManual(isi)[0]).toMatchObject({
      id: 'B2', status: 'tidak_diperiksa', oleh: 'manusia', bukti: [],
      deskripsi: 'Isian manual item ini tidak valid, jadi tidak bisa dinyatakan aman.',
      tindakLanjut: 'Perbaiki isian item ini di manual.yaml lalu render ulang.',
    });
    expect(hasilDariManual(isi)[0].teknis).toContain('deskripsi');
  });

  it('hasilDariManual: status tidak dikenal (aman) jadi tidak_diperiksa', () => {
    const isi = bacaManual('pemeriksa: A\nkesimpulan: B\nitem:\n  B2: { status: aman, deskripsi: "ok", screenshot: [B2.png] }\n');
    expect(hasilDariManual(isi)[0]).toMatchObject({ id: 'B2', status: 'tidak_diperiksa', oleh: 'manusia', bukti: [] });
    expect(hasilDariManual(isi)[0].teknis).toContain('aman');
  });

  it('hasilDariManual: lolos tanpa screenshot jadi tidak_diperiksa', () => {
    const isi = bacaManual('pemeriksa: A\nkesimpulan: B\nitem:\n  B2: { status: lolos, deskripsi: "ok", screenshot: [] }\n');
    expect(hasilDariManual(isi)[0]).toMatchObject({ id: 'B2', status: 'tidak_diperiksa', oleh: 'manusia', bukti: [] });
    expect(hasilDariManual(isi)[0].teknis).toContain('screenshot');
  });

  it('status tidak dikenal ditolak', () => {
    const isi = bacaManual('pemeriksa: A\nkesimpulan: B\nitem:\n  B2: { status: aman }\n');
    expect(periksaManual(isi, () => true)).toEqual(['B2: status "aman" tidak dikenal']);
  });

  it('hasilDariManual: tidak_diperiksa tetap muncul, screenshot jadi bukti di folder manual/', () => {
    const isi = bacaManual(`
pemeriksa: Ahmad
kesimpulan: |
  Aman.
item:
  B2: { status: tidak_diperiksa }
  S4: { status: lolos, deskripsi: "Backup 6 Des 03.00", screenshot: [S4.png] }
`);
    const h = hasilDariManual(isi);
    expect(h[0]).toMatchObject({ id: 'B2', status: 'tidak_diperiksa', oleh: 'manusia' });
    expect(h[1]).toMatchObject({ id: 'S4', status: 'lolos', oleh: 'manusia', bukti: [{ jenis: 'screenshot', berkas: 'manual/S4.png', keterangan: 'S4.png' }] });
    expect(isi.kesimpulan).toBe('Aman.');
  });

  it('perbaikan: kosong bila tidak ada, dibaca dari yaml bila ada', () => {
    expect(bacaManual('pemeriksa: A\nkesimpulan: B\nitem: {}\n').perbaikan).toEqual([]);
    const isi = bacaManual(`
pemeriksa: A
kesimpulan: B
item: {}
perbaikan:
  - { judul: "Cache Google dimatikan", item: G3, status: live, keterangan: "PR #93" }
  - { judul: "Izin tulis kalender", status: menunggu }
`);
    expect(isi.perbaikan).toEqual([
      { judul: 'Cache Google dimatikan', item: 'G3', status: 'live', keterangan: 'PR #93' },
      { judul: 'Izin tulis kalender', item: '', status: 'menunggu', keterangan: '' },
    ]);
    expect(periksaManual(isi, () => true)).toEqual([]);
  });

  it('perbaikan: judul wajib dan status harus dikenal', () => {
    const isi = bacaManual(`
pemeriksa: A
kesimpulan: B
item: {}
perbaikan:
  - { judul: "", status: live }
  - { judul: "X", status: beres }
`);
    expect(periksaManual(isi, () => true)).toEqual([
      'perbaikan #1: judul belum diisi',
      'perbaikan #2: status "beres" tidak dikenal (live | menunggu | belum_live)',
    ]);
  });

  it('perbaikan bukan daftar ditolak, bukan diam-diam diabaikan', () => {
    const isi = bacaManual('pemeriksa: A\nkesimpulan: B\nitem: {}\nperbaikan: "ada"\n');
    expect(periksaManual(isi, () => true)).toEqual(['perbaikan harus berupa daftar']);
  });

  it('kerangka memuat perbaikan kosong', () => {
    expect(bacaManual(susunKerangkaManual(ITEMS)).perbaikan).toEqual([]);
  });
});
