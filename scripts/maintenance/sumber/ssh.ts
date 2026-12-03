// scripts/maintenance/sumber/ssh.ts
import { spawn } from 'node:child_process';

export interface HasilSsh {
  stdout: string;
  stderr: string;
  /** null bila proses dibunuh (timeout). -1 bila `ssh` tidak bisa dijalankan. */
  kode: number | null;
}

/** Menjalankan `perintah` di host lewat ssh, mengalirkan `stdin`. Tidak pernah reject. */
export function jalankanSsh(host: string, perintah: string, stdin: string, timeoutMs = 180_000): Promise<HasilSsh> {
  return new Promise((resolve) => {
    const anak = spawn('ssh', ['-o', 'ConnectTimeout=20', '-o', 'BatchMode=yes', host, perintah]);
    let stdout = '';
    let stderr = '';
    let selesai = false;
    const akhiri = (kode: number | null) => {
      if (selesai) return;
      selesai = true;
      clearTimeout(jam);
      resolve({ stdout, stderr, kode });
    };
    const jam = setTimeout(() => {
      stderr += `\n[timeout setelah ${timeoutMs} ms]`;
      anak.kill('SIGKILL');
    }, timeoutMs);
    anak.stdout.setEncoding('utf8');
    anak.stderr.setEncoding('utf8');
    anak.stdout.on('data', (d) => (stdout += d));
    anak.stderr.on('data', (d) => (stderr += d));
    anak.on('error', (e) => {
      stderr += String(e);
      akhiri(-1);
    });
    anak.on('close', (kode) => akhiri(kode));
    // ssh yang keluar lebih awal membuat stdin EPIPE; tanpa handler Node crash. `close` tetap yang me-resolve.
    anak.stdin.on('error', (e) => {
      stderr += `\n[stdin: ${String(e)}]`;
    });
    anak.stdin.end(stdin);
  });
}

/** Pesan untuk laporan bila SSH/perintah tidak bersih, atau null bila kode 0. */
export function pesanSsh(h: HasilSsh): string | null {
  if (h.kode === 0) return null;
  // stderr sengaja tidak dimasukkan: pesan ini mengalir ke laporan klien dan stderr bisa memuat nama user DB.
  if (h.kode === 255 || h.kode === -1 || h.kode === null) {
    return `SSH ke Hostinger gagal (kode ${h.kode}). Matikan Cloudflare WARP lalu jalankan ulang.`;
  }
  return `Perintah di Hostinger berakhir dengan kode ${h.kode}; lihat keluaran konsol.`;
}
