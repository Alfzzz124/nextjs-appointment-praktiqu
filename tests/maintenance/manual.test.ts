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
      'S4: nama berkas "../rahasia" tidak boleh berisi / atau ..',
    ]);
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
});
