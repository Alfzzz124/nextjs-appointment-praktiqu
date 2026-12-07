// scripts/maintenance/render/html.ts
import { NAMA_AREA, URUTAN_AREA, type Bukti, type HasilItem, type ItemUji, type Status } from '../kontrak';
import { mingguIso, periodeMinggu, tanggalPanjang } from '../tanggal';
import type { Perbaikan } from '../manual';
import { hitungVerdict, statusArea, statusItem, type Verdict } from '../verdict';

export interface DataLaporan {
  tanggal: string;
  pemeriksa: string;
  commitLive: string | null;
  kesimpulan: string;
  /** Perbaikan yang dikerjakan minggu ini; bagian ini tidak muncul bila kosong. */
  perbaikan?: Perbaikan[];
  items: ItemUji[];
  hasil: HasilItem[];
}

export function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

const LABEL_STATUS: Record<Status, string> = { lolos: 'Lolos', catatan: 'Catatan', gagal: 'Gagal', tidak_diperiksa: 'Tidak diperiksa' };
const KELAS_STATUS: Record<Status, string> = { lolos: 'hijau', catatan: 'kuning', gagal: 'merah', tidak_diperiksa: 'abu' };
const LABEL_VERDICT: Record<Verdict, string> = { aman: 'Aman', aman_dengan_catatan: 'Aman dengan catatan', tidak_aman: 'Tidak aman' };
const KELAS_VERDICT: Record<Verdict, string> = { aman: 'hijau', aman_dengan_catatan: 'kuning', tidak_aman: 'merah' };

/** Ikon SVG inline — mesin render tidak punya font emoji. */
const IKON: Record<string, string> = {
  hijau: '<svg viewBox="0 0 16 16" width="14" height="14"><circle cx="8" cy="8" r="7" fill="currentColor"/><path d="M4.5 8.2l2.2 2.2 4.8-4.8" stroke="#fff" stroke-width="1.8" fill="none"/></svg>',
  kuning: '<svg viewBox="0 0 16 16" width="14" height="14"><path d="M8 1l7 13H1z" fill="currentColor"/><rect x="7.2" y="5.5" width="1.6" height="4.5" fill="#fff"/><rect x="7.2" y="11" width="1.6" height="1.6" fill="#fff"/></svg>',
  merah: '<svg viewBox="0 0 16 16" width="14" height="14"><circle cx="8" cy="8" r="7" fill="currentColor"/><path d="M5 5l6 6M11 5l-6 6" stroke="#fff" stroke-width="1.8"/></svg>',
  abu: '<svg viewBox="0 0 16 16" width="14" height="14"><circle cx="8" cy="8" r="7" fill="currentColor"/><rect x="5.5" y="4.5" width="1.8" height="7" fill="#fff"/><rect x="8.7" y="4.5" width="1.8" height="7" fill="#fff"/></svg>',
};

const LABEL_PERBAIKAN: Record<string, string> = { live: 'Sudah live', menunggu: 'Live, menunggu tindakan', belum_live: 'Belum live' };
const KELAS_PERBAIKAN: Record<string, string> = { live: 'hijau', menunggu: 'kuning', belum_live: 'abu' };

function bagianPerbaikan(daftar: Perbaikan[] | undefined): string {
  if (!daftar || daftar.length === 0) return '';
  const baris = daftar.map((p) => {
    const kelas = KELAS_PERBAIKAN[p.status] ?? 'abu';
    const label = LABEL_PERBAIKAN[p.status] ?? p.status;
    return `<tr><td>${esc(p.judul)}</td><td class="id">${esc(p.item)}</td><td><span class="pil ${kelas}">${IKON[kelas]} ${esc(label)}</span></td><td>${esc(p.keterangan)}</td></tr>`;
  }).join('');
  return `<h2>Perbaikan minggu ini</h2>
<table class="perbaikan"><thead><tr><th>Perbaikan</th><th>Item</th><th>Status</th><th>Keterangan</th></tr></thead><tbody>${baris}</tbody></table>`;
}

const pil = (status: Status) => `<span class="pil ${KELAS_STATUS[status]}">${IKON[KELAS_STATUS[status]]} ${LABEL_STATUS[status]}</span>`;

function renderBukti(b: Bukti): string {
  if (b.jenis === 'screenshot') {
    return `<figure><img src="${esc(b.berkas)}" alt="${esc(b.keterangan)}"><figcaption>${esc(b.keterangan)}</figcaption></figure>`;
  }
  const kepala = b.kolom.map((k) => `<th>${esc(k)}</th>`).join('');
  const isi = b.baris.length
    ? b.baris.map((r) => `<tr>${r.map((v) => `<td>${esc(v)}</td>`).join('')}</tr>`).join('')
    : `<tr><td colspan="${Math.max(b.kolom.length, 1)}" class="kosong">(tidak ada baris)</td></tr>`;
  return `<table class="bukti"><thead><tr>${kepala}</tr></thead><tbody>${isi}</tbody></table>`;
}

function kartu(item: ItemUji, h: HasilItem | undefined): string {
  const status = h?.status ?? 'tidak_diperiksa';
  const oleh = h ? (h.oleh === 'script' ? 'diperiksa script' : 'diperiksa manusia') : 'belum diperiksa';
  const shots = (h?.bukti ?? []).filter((b) => b.jenis === 'screenshot');
  const tabel = (h?.bukti ?? []).filter((b) => b.jenis === 'tabel');
  return `
<section class="kartu" data-item="${item.id}">
  <div class="kartu-kepala">
    <h3><span class="id">${item.id}</span> ${esc(item.judul)}</h3>
    <div>${pil(status)} <span class="label">${item.kritis ? 'kritis' : 'non-kritis'} · ${oleh}</span></div>
  </div>
  <p class="alasan">Kenapa dicek: ${esc(item.alasan)}</p>
  ${shots.length ? `<div class="galeri">${shots.map(renderBukti).join('')}</div>` : ''}
  ${tabel.map(renderBukti).join('')}
  <p class="hasil">${esc(h?.deskripsi ?? 'Item ini tidak punya hasil minggu ini.')}</p>
  ${h?.tindakLanjut ? `<p class="tindak"><b>Tindak lanjut:</b> ${esc(h.tindakLanjut)}</p>` : ''}
  ${h?.teknis ? `<pre class="teknis">${esc(h.teknis)}</pre>` : ''}
</section>`;
}

const CSS = `
@page { size: A4; }
* { box-sizing: border-box; }
body { font-family: Ubuntu, "DejaVu Sans", sans-serif; color: #1f1f1f; font-size: 11pt; line-height: 1.5; margin: 0; }
h1 { font-size: 17pt; font-weight: 500; margin: 0 0 2px; }
h2 { font-size: 13pt; font-weight: 500; margin: 18px 0 8px; }
h3 { font-size: 11.5pt; font-weight: 500; margin: 0; }
.meta { color: #5f5e5a; font-size: 9.5pt; }
.kepala { display: flex; justify-content: space-between; gap: 12px; }
.verdict { margin: 14px 0; padding: 12px 14px; border-radius: 8px; display: flex; gap: 12px; align-items: center; }
.verdict .judul { font-size: 14pt; font-weight: 500; margin: 0; }
.verdict p { margin: 0; }
.hijau { color: #27500a; } .kuning { color: #633806; } .merah { color: #791f1f; } .abu { color: #444441; }
.verdict.hijau { background: #eaf3de; } .verdict.kuning { background: #faeeda; } .verdict.merah { background: #fcebeb; }
.verdict svg { width: 26px; height: 26px; }
table { width: 100%; border-collapse: collapse; font-size: 9.5pt; }
th { text-align: left; color: #5f5e5a; font-weight: 500; }
th, td { padding: 4px 6px; border-top: 0.5px solid #d3d1c7; vertical-align: top; }
.pil { display: inline-flex; align-items: center; gap: 4px; font-size: 9pt; }
.pil svg { vertical-align: -2px; }
.lampiran { page-break-before: always; }
.kartu { border: 0.5px solid #d3d1c7; border-radius: 10px; padding: 10px 12px; margin: 0 0 10px; page-break-inside: avoid; }
.kartu-kepala { display: flex; justify-content: space-between; gap: 8px; align-items: baseline; }
.id { font-family: "DejaVu Sans Mono", monospace; color: #888780; font-weight: 400; }
.label { color: #5f5e5a; font-size: 8.5pt; }
.alasan { color: #5f5e5a; font-size: 9.5pt; margin: 4px 0 8px; }
.hasil { margin: 8px 0 0; }
.tindak { margin: 4px 0 0; font-size: 9.5pt; }
.teknis { font-family: "DejaVu Sans Mono", monospace; font-size: 8pt; color: #5f5e5a; white-space: pre-wrap; margin: 6px 0 0; }
.galeri { display: grid; grid-template-columns: repeat(auto-fit, minmax(160px, 1fr)); gap: 8px; }
figure { margin: 0; } figure img { width: 100%; border: 0.5px solid #d3d1c7; border-radius: 6px; }
figcaption { font-size: 8pt; color: #888780; }
table.bukti { margin-top: 6px; }
.kosong { color: #888780; font-style: italic; }
table.perbaikan td:first-child { width: 30%; } table.perbaikan td:nth-child(3) { white-space: nowrap; }
`;

export function susunHtml(d: DataLaporan): string {
  const r = hitungVerdict(d.items, d.hasil);
  const kelas = KELAS_VERDICT[r.verdict];
  const barisArea = URUTAN_AREA.map((area) => {
    const items = d.items.filter((i) => i.area === area);
    const lolos = items.filter((i) => statusItem(i.id, d.hasil) === 'lolos').length;
    return `<tr><td>${NAMA_AREA[area]}</td><td>${pil(statusArea(area, d.items, d.hasil))}</td><td>${lolos}/${items.length} lolos</td></tr>`;
  }).join('');
  const kartuSemua = d.items.map((i) => kartu(i, d.hasil.find((h) => h.id === i.id))).join('');

  return `<!doctype html>
<html lang="id"><head><meta charset="utf-8"><title>Laporan pemeliharaan ${d.tanggal}</title><style>${CSS}</style></head>
<body>
<header class="kepala">
  <div>
    <h1>Laporan pemeliharaan mingguan Praktiqu</h1>
    <div class="meta">Minggu ke-${mingguIso(d.tanggal)} · ${tanggalPanjang(d.tanggal)} · periode ${periodeMinggu(d.tanggal)}</div>
  </div>
  <div class="meta" style="text-align:right">Pemeriksa: ${esc(d.pemeriksa)}<br>Versi live: ${esc(d.commitLive ?? 'tidak terbaca')}</div>
</header>
<div class="verdict ${kelas}">
  ${IKON[kelas]}
  <div><p class="judul">${LABEL_VERDICT[r.verdict]}</p><p>${r.lolos} dari ${r.total} uji lolos · ${r.kritisGagal} kritis gagal · ${r.catatan} catatan</p></div>
</div>
<h2>Kesimpulan</h2>
<p>${esc(d.kesimpulan).replace(/\n/g, '<br>')}</p>
${bagianPerbaikan(d.perbaikan)}
<h2>Ringkasan per area</h2>
<table><thead><tr><th>Area</th><th>Status</th><th>Catatan</th></tr></thead><tbody>${barisArea}</tbody></table>
<div class="lampiran"><h2>Lampiran — bukti per item</h2>${kartuSemua}</div>
</body></html>
`;
}
