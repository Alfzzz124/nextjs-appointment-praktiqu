// scripts/maintenance/sumber/ssh-sql.ts
export type Baris = Record<string, string | null>;

const AWAL = '@@AWAL:';
const AKHIR = '@@AKHIR:';

/** Satu batch untuk dialirkan ke `mysql --batch --raw`. Selalu read-only. */
export function susunBatch(kueri: Record<string, string>): string {
  const bagian = ['SET SESSION TRANSACTION READ ONLY;'];
  for (const [id, sql] of Object.entries(kueri)) {
    if (!/^[a-z0-9_]+$/.test(id)) throw new Error(`id kueri tidak valid: ${id}`);
    bagian.push(
      `SELECT '${AWAL}${id}' AS penanda;`,
      `${sql.trim().replace(/;\s*$/, '')};`,
      `SELECT '${AKHIR}${id}' AS penanda;`,
    );
  }
  return `${bagian.join('\n')}\n`;
}

/**
 * Mengurai keluaran `mysql --batch --raw`. Kueri hanya muncul di hasil bila penanda akhirnya
 * tercetak — kueri yang error (mysql berhenti) atau terpotong tidak muncul sama sekali.
 * mysql tidak mencetak baris judul kolom untuk hasil kosong, jadi kueri tanpa baris = [].
 */
export function uraiBatch(keluaran: string): Record<string, Baris[]> {
  const baris = keluaran.split('\n');
  const hasil: Record<string, Baris[]> = {};
  let id: string | null = null;
  let kepala: string[] | null = null;
  let isi: Baris[] = [];

  for (let i = 0; i < baris.length; i++) {
    const b = baris[i];
    if (b === 'penanda' && i + 1 < baris.length) {
      const n = baris[i + 1];
      if (n.startsWith(AWAL)) {
        id = n.slice(AWAL.length);
        kepala = null;
        isi = [];
        i++;
        continue;
      }
      if (n.startsWith(AKHIR)) {
        if (id !== null && n.slice(AKHIR.length) === id) hasil[id] = isi;
        id = null;
        i++;
        continue;
      }
    }
    if (id === null || b === '') continue;
    const sel = b.split('\t');
    if (kepala === null) {
      kepala = sel;
      continue;
    }
    const r: Baris = {};
    kepala.forEach((k, j) => {
      const v = sel[j];
      r[k] = v === undefined || v === 'NULL' ? null : v;
    });
    isi.push(r);
  }
  return hasil;
}

/**
 * Perintah jarak jauh.
 * JANGAN PERNAH menambahkan --force: dengan --force kueri yang error tetap lanjut dan kedua penanda
 * tercetak, sehingga uraiBatch membacanya sebagai "0 baris" = lolos palsu.
 */
/** Perintah jarak jauh. Kredensial dibaca dari file .cnf di $HOME Hostinger (chmod 600). */
export function perintahMysql(cnf: string): string {
  return `mysql --defaults-extra-file="$HOME/${cnf}" --batch --raw`;
}
