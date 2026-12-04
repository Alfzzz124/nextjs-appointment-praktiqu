// scripts/maintenance/verdict.ts
import type { Area, HasilItem, ItemUji, Status } from './kontrak';

export type Verdict = 'aman' | 'aman_dengan_catatan' | 'tidak_aman';

export interface Ringkasan {
  verdict: Verdict;
  total: number;
  lolos: number;
  kritisGagal: number;
  /** Item yang bukan lolos dan bukan kritis-gagal. */
  catatan: number;
}

const PERINGKAT: Record<Status, number> = { lolos: 0, catatan: 1, tidak_diperiksa: 2, gagal: 3 };

export function statusTerburuk(daftar: Status[]): Status {
  if (daftar.length === 0) return 'tidak_diperiksa';
  return daftar.reduce((a, b) => (PERINGKAT[b] > PERINGKAT[a] ? b : a));
}

export function statusItem(id: string, hasil: HasilItem[]): Status {
  return hasil.find((h) => h.id === id)?.status ?? 'tidak_diperiksa';
}

export function statusArea(area: Area, items: ItemUji[], hasil: HasilItem[]): Status {
  return statusTerburuk(items.filter((i) => i.area === area).map((i) => statusItem(i.id, hasil)));
}

export function hitungVerdict(items: ItemUji[], hasil: HasilItem[]): Ringkasan {
  let lolos = 0;
  let kritisGagal = 0;
  for (const item of items) {
    const s = statusItem(item.id, hasil);
    if (s === 'lolos') lolos++;
    else if (s === 'gagal' && item.kritis) kritisGagal++;
  }
  const total = items.length;
  const verdict: Verdict =
    kritisGagal > 0 ? 'tidak_aman' : total > 0 && lolos === total ? 'aman' : 'aman_dengan_catatan';
  return { verdict, total, lolos, kritisGagal, catatan: total - lolos - kritisGagal };
}
