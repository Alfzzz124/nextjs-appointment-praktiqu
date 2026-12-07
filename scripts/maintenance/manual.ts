// scripts/maintenance/manual.ts
import { parse, stringify } from 'yaml';
import { STATUS_VALID, type HasilItem, type ItemUji, type Status } from './kontrak';

export interface IsianManualItem {
  status: string;
  deskripsi: string;
  tindakLanjut: string;
  screenshot: string[];
}

export const STATUS_PERBAIKAN = ['live', 'menunggu', 'belum_live'] as const;
export type StatusPerbaikan = (typeof STATUS_PERBAIKAN)[number];

/** Satu perbaikan yang dikerjakan selama pengecekan minggu ini. */
export interface Perbaikan {
  judul: string;
  /** Id item yang terkait (mis. G3), boleh kosong. */
  item: string;
  status: string;
  keterangan: string;
}

export interface IsianManual {
  pemeriksa: string;
  kesimpulan: string;
  item: Record<string, IsianManualItem>;
  /** null bila `perbaikan` di yaml ada tetapi bukan daftar — ditolak periksaManual. */
  perbaikan: Perbaikan[] | null;
}

export function susunKerangkaManual(items: ItemUji[]): string {
  const isi: IsianManual = { pemeriksa: '', kesimpulan: '', item: {}, perbaikan: [] };
  for (const i of items) isi.item[i.id] = { status: 'tidak_diperiksa', deskripsi: '', tindakLanjut: '', screenshot: [] };
  const kepala = [
    '# Isian manual laporan maintenance mingguan.',
    '# status: lolos | catatan | gagal | tidak_diperiksa',
    '# screenshot: daftar nama berkas di folder manual/ (mis. [B2-klien.png, B2-psikolog.png])',
    '# kesimpulan: tulis dengan "kesimpulan: |" lalu paragraf di baris berikutnya, menjorok 2 spasi.',
    '# perbaikan: daftar { judul, item, status: live | menunggu | belum_live, keterangan } yang dikerjakan minggu ini.',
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
  return { pemeriksa: teks(d.pemeriksa), kesimpulan: teks(d.kesimpulan), item, perbaikan: bacaPerbaikan(d.perbaikan) };
}

function bacaPerbaikan(v: unknown): Perbaikan[] | null {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v)) return null;
  return v.map((p: any) => ({
    judul: teks(p?.judul),
    item: teks(p?.item),
    status: teks(p?.status),
    keterangan: teks(p?.keterangan),
  }));
}

const NAMA_BERKAS = /^[A-Za-z0-9_-][A-Za-z0-9_.-]*\.(png|jpe?g|webp)$/i;

export function periksaManual(isi: IsianManual, adaBerkas: (nama: string) => boolean, idDiharapkan?: string[]): string[] {
  const salah: string[] = [];
  if (!isi.pemeriksa) salah.push('pemeriksa belum diisi');
  if (!isi.kesimpulan) salah.push('kesimpulan belum diisi');
  if (isi.perbaikan === null) salah.push('perbaikan harus berupa daftar');
  (isi.perbaikan ?? []).forEach((p, n) => {
    if (!p.judul) salah.push(`perbaikan #${n + 1}: judul belum diisi`);
    if (!STATUS_PERBAIKAN.includes(p.status as StatusPerbaikan)) {
      salah.push(`perbaikan #${n + 1}: status "${p.status}" tidak dikenal (${STATUS_PERBAIKAN.join(' | ')})`);
    }
  });
  if (idDiharapkan) {
    for (const id of idDiharapkan) {
      if (!Object.prototype.hasOwnProperty.call(isi.item, id)) salah.push(`${id}: belum ada di manual.yaml`);
    }
    for (const id of Object.keys(isi.item)) {
      if (!idDiharapkan.includes(id)) salah.push(`${id}: id tidak dikenal (bukan item manual minggu ini)`);
    }
  }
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
      if (!NAMA_BERKAS.test(f) || f.includes('..')) salah.push(`${id}: nama berkas "${f}" tidak valid — pakai huruf, angka, _ - . saja dan akhiran .png/.jpg/.jpeg/.webp`);
      else if (!adaBerkas(f)) salah.push(`${id}: berkas manual/${f} tidak ada`);
    }
  }
  return salah;
}

/** Alasan item tidak boleh dinyatakan lolos/catatan/gagal, atau null bila isiannya lengkap. */
function alasanTidakValid(v: IsianManualItem): string | null {
  if (!STATUS_VALID.includes(v.status as Status)) return `status "${v.status}" tidak dikenal`;
  if (v.status === 'tidak_diperiksa') return null;
  if (!v.deskripsi) return 'deskripsi kosong';
  if (v.screenshot.length === 0) return 'tidak ada screenshot';
  if (v.status !== 'lolos' && !v.tindakLanjut) return 'tindakLanjut kosong untuk status bukan lolos';
  return null;
}

export function hasilDariManual(isi: IsianManual): HasilItem[] {
  return Object.entries(isi.item).map(([id, v]): HasilItem => {
    const tidakValid = alasanTidakValid(v);
    if (tidakValid) {
      return {
        id, status: 'tidak_diperiksa', oleh: 'manusia', bukti: [],
        deskripsi: 'Isian manual item ini tidak valid, jadi tidak bisa dinyatakan aman.',
        teknis: `Isian manual.yaml tidak lengkap: ${tidakValid}.`,
        tindakLanjut: 'Perbaiki isian item ini di manual.yaml lalu render ulang.',
      };
    }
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
