const BULAN_PENDEK = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];
const BULAN_PANJANG = ['Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni', 'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'];
const HARI = ['Minggu', 'Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu'];

const keUtc = (tgl: string): Date => new Date(`${tgl}T00:00:00Z`);
const tambahHari = (d: Date, n: number): Date => new Date(d.getTime() + n * 86_400_000);

/** Tanggal kalender WIB (UTC+7) dalam format YYYY-MM-DD. */
export function tanggalWib(d: Date): string {
  return new Date(d.getTime() + 7 * 3_600_000).toISOString().slice(0, 10);
}

/** Nomor minggu ISO-8601 untuk tanggal YYYY-MM-DD. */
export function mingguIso(tgl: string): number {
  const d = keUtc(tgl);
  const hari = (d.getUTCDay() + 6) % 7; // Senin = 0
  const kamis = tambahHari(d, 3 - hari);
  const awalTahun = Date.UTC(kamis.getUTCFullYear(), 0, 1);
  return 1 + Math.floor((kamis.getTime() - awalTahun) / (7 * 86_400_000));
}

/** "30 Nov – 6 Des 2026": Senin s.d. Minggu sebelum tanggal laporan. */
export function periodeMinggu(tgl: string): string {
  const akhir = tambahHari(keUtc(tgl), -1);
  const awal = tambahHari(keUtc(tgl), -7);
  const pendek = (d: Date) => `${d.getUTCDate()} ${BULAN_PENDEK[d.getUTCMonth()]}`;
  const tahunAwal = awal.getUTCFullYear() !== akhir.getUTCFullYear() ? ` ${awal.getUTCFullYear()}` : '';
  return `${pendek(awal)}${tahunAwal} – ${pendek(akhir)} ${akhir.getUTCFullYear()}`;
}

/** "Senin, 7 Desember 2026". */
export function tanggalPanjang(tgl: string): string {
  const d = keUtc(tgl);
  return `${HARI[d.getUTCDay()]}, ${d.getUTCDate()} ${BULAN_PANJANG[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
}
