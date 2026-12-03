// scripts/maintenance/manual.ts
import { parse, stringify } from 'yaml';
import { STATUS_VALID, type HasilItem, type ItemUji, type Status } from './kontrak';

export interface IsianManualItem {
  status: string;
  deskripsi: string;
  tindakLanjut: string;
  screenshot: string[];
}

export interface IsianManual {
  pemeriksa: string;
  kesimpulan: string;
  item: Record<string, IsianManualItem>;
}

export function susunKerangkaManual(items: ItemUji[]): string {
  const isi: IsianManual = { pemeriksa: '', kesimpulan: '', item: {} };
  for (const i of items) isi.item[i.id] = { status: 'tidak_diperiksa', deskripsi: '', tindakLanjut: '', screenshot: [] };
  const kepala = [
    '# Isian manual laporan maintenance mingguan.',
    '# status: lolos | catatan | gagal | tidak_diperiksa',
    '# screenshot: daftar nama berkas di folder manual/ (mis. [B2-klien.png, B2-psikolog.png])',
    '# kesimpulan: tulis dengan "kesimpulan: |" lalu paragraf di baris berikutnya, menjorok 2 spasi.',
    '# Item yang dikerjakan manusia minggu ini:',
    ...items.map((i) => `#   ${i.id} — ${i.judul}`),
    '',
  ].join('\n');
  return `${kepala}\n${stringify(isi)}`;
}

const teks = (v: unknown): string => (v === undefined || v === null ? '' : String(v).trim());

export function bacaManual(isiYaml: string): IsianManual {
  const d = (parse(isiYaml) ?? {}) as Record<string, any>;
  const item: Record<string, IsianManualItem> = {};
  for (const [id, v] of Object.entries((d.item ?? {}) as Record<string, any>)) {
    item[id] = {
      status: teks(v?.status) || 'tidak_diperiksa',
      deskripsi: teks(v?.deskripsi),
      tindakLanjut: teks(v?.tindakLanjut),
      screenshot: Array.isArray(v?.screenshot) ? v.screenshot.map((s: unknown) => teks(s)).filter(Boolean) : [],
    };
  }
  return { pemeriksa: teks(d.pemeriksa), kesimpulan: teks(d.kesimpulan), item };
}

export function periksaManual(isi: IsianManual, adaBerkas: (nama: string) => boolean): string[] {
  const salah: string[] = [];
  if (!isi.pemeriksa) salah.push('pemeriksa belum diisi');
  if (!isi.kesimpulan) salah.push('kesimpulan belum diisi');
  for (const [id, v] of Object.entries(isi.item)) {
    if (!STATUS_VALID.includes(v.status as Status)) {
      salah.push(`${id}: status "${v.status}" tidak dikenal`);
      continue;
    }
    if (v.status === 'tidak_diperiksa') continue;
    if (!v.deskripsi) salah.push(`${id}: deskripsi belum diisi`);
    if (v.status !== 'lolos' && !v.tindakLanjut) salah.push(`${id}: tindakLanjut wajib bila status bukan lolos`);
    if (v.screenshot.length === 0) salah.push(`${id}: minimal satu screenshot`);
    for (const f of v.screenshot) {
      if (!/^[A-Za-z0-9_.-]+$/.test(f) || f.includes('..')) salah.push(`${id}: nama berkas "${f}" tidak boleh berisi / atau ..`);
      else if (!adaBerkas(f)) salah.push(`${id}: berkas manual/${f} tidak ada`);
    }
  }
  return salah;
}

export function hasilDariManual(isi: IsianManual): HasilItem[] {
  return Object.entries(isi.item).map(([id, v]): HasilItem => {
    if (v.status === 'tidak_diperiksa') {
      return {
        id, status: 'tidak_diperiksa', oleh: 'manusia', bukti: [],
        deskripsi: 'Item manual ini belum dikerjakan minggu ini.',
        tindakLanjut: 'Kerjakan item ini, isi manual.yaml, lalu render ulang.',
      };
    }
    return {
      id, status: v.status as Status, oleh: 'manusia',
      deskripsi: v.deskripsi,
      bukti: v.screenshot.map((f) => ({ jenis: 'screenshot' as const, berkas: `manual/${f}`, keterangan: f })),
      tindakLanjut: v.tindakLanjut || undefined,
    };
  });
}
