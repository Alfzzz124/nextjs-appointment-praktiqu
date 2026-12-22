// scripts/maintenance/sumber/ssh-berkas.ts
import type { Config } from '../config';

const PENANDA = '@@BERKAS:';

/** Skrip bash (dialirkan ke `bash -s`) yang membaca log/berkas server. Hanya membaca. */
export function susunSkripBerkas(c: Config): string {
  const api = `"$HOME/${c.apiDir}"`;
  const wp = `"$HOME/${c.wpDir}"`;
  return [
    'set -u',
    `p() { printf '\\n${PENANDA}%s\\n' "$1"; }`,
    `p s1_build; B=$(basename "$(readlink ${api}/hbuilds/current)"); grep -h -m1 'Checking out commit' ${api}/hbuilds/logs/"$B"/*_deploy.log 2>/dev/null`,
    // s2_api dan s2_wp hanya dicetak bila lognya terbaca. Bagian yang tidak ada = kunci hilang = tidak_diperiksa,
    // bukan "0 error". Pengecualian: error_log WordPress baru dibuat saat ada error, jadi berkas yang tidak ada = 0 error.
    `F=${api}/hbuilds/current/nodejs/console.log; if [ -r "$F" ]; then p s2_api; grep '"level":"ERROR"' "$F" 2>/dev/null | grep -v 'lsnode: no request in' | grep -o '"timestamp":"[^"]*"'; fi`,
    `F=${wp}/error_log; if [ ! -e "$F" ]; then p s2_wp; elif [ -r "$F" ]; then p s2_wp; grep -o '^\\[[^]]*\\]' "$F"; fi`,
    `p s3_du; du -sk "$HOME" 2>/dev/null | cut -f1`,
    // Hostinger menulis berkas ini hanya saat menolak koneksi MySQL (> 20 baru per detik). Tidak ada = 0;
    // ada tapi tidak terbaca = bagian tidak dicetak = "tidak terbaca" di laporan.
    `F="$HOME/.logs/mysql_connection_limit.log"; if [ ! -e "$F" ]; then p s3_tolak; elif [ -r "$F" ]; then p s3_tolak; cat "$F"; fi`,
    `p j4_jadwal; tail -n 1 "$HOME/schedule-conflict-scan.log" 2>/dev/null`,
    `p j4_google; tail -n 1 "$HOME/google-conflict-scan.log" 2>/dev/null`,
    `p a3_versi; grep -m1 'Version:' ${wp}/wp-content/plugins/praktiqu-endpoint/praktiqu-endpoint.php 2>/dev/null`,
    `p a3_http; curl -s -o /dev/null -w '%{http_code}' --max-time 20 ${c.wpUrl}/wp-json/ 2>/dev/null`,
    'p selesai',
  ].join('\n') + '\n';
}

/** Memotong keluaran per penanda. Bagian terakhir dibuang bila `selesai` tidak tercetak. */
export function uraiBerkas(keluaran: string): Record<string, string> {
  const potong = keluaran.split(new RegExp(`\\n?${PENANDA}([a-z0-9_]+)\\n`));
  const hasil: Record<string, string> = {};
  const id: string[] = [];
  for (let i = 1; i + 1 < potong.length; i += 2) {
    hasil[potong[i]] = potong[i + 1].replace(/\n+$/, '');
    id.push(potong[i]);
  }
  const terakhir = id[id.length - 1];
  if (terakhir !== undefined && terakhir !== 'selesai') delete hasil[terakhir];
  return hasil;
}
