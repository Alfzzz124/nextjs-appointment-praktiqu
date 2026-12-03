import { readFileSync } from 'node:fs';

export interface Config {
  sshHost: string;
  /** Path relatif $HOME di Hostinger. */
  mysqlCnf: string;
  wpDir: string;
  apiDir: string;
  wpUrl: string;
  testClinicId: number;
  testDoctorId: number;
  testPatientId: number;
  pluginVersion: string;
  diskLimitGb: number;
  ambangErrorLog: number;
  gitRemote: string;
  outputDir: string;
}

export function uraiEnv(teks: string): Record<string, string> {
  const hasil: Record<string, string> = {};
  for (const baris of teks.split(/\r?\n/)) {
    const t = baris.trim();
    if (!t || t.startsWith('#')) continue;
    const i = t.indexOf('=');
    if (i <= 0) continue;
    let v = t.slice(i + 1).trim();
    if (v.length >= 2 && ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'")))) {
      v = v.slice(1, -1);
    }
    hasil[t.slice(0, i).trim()] = v;
  }
  return hasil;
}

/** Nilai yang ikut masuk ke perintah shell jarak jauh. */
const AMAN_SHELL = /^[A-Za-z0-9_.\/-]+$/;

export function muatConfig(env: Record<string, string>): Config {
  const salah: string[] = [];

  const teks = (k: string, bawaan?: string): string => {
    const v = env[k] || bawaan;
    if (!v) {
      salah.push(`${k} wajib diisi`);
      return '';
    }
    if (!AMAN_SHELL.test(v)) salah.push(`${k} hanya boleh berisi huruf, angka, _ . / -`);
    return v;
  };

  const angka = (k: string, bawaan?: number): number => {
    const mentah = env[k];
    if (mentah === undefined || mentah === '') {
      if (bawaan === undefined) salah.push(`${k} wajib diisi`);
      return bawaan ?? 0;
    }
    const n = Number(mentah);
    if (!Number.isInteger(n) || n <= 0) {
      salah.push(`${k} harus bilangan bulat positif`);
      return 0;
    }
    return n;
  };

  const wpUrl = env.WP_URL || 'https://api-appointment.praktiqu.com';
  if (!/^https:\/\/[a-z0-9.-]+$/.test(wpUrl)) salah.push('WP_URL harus berbentuk https://domain tanpa garis miring di akhir');

  const config: Config = {
    sshHost: teks('SSH_HOST', 'praktiqu-hostinger'),
    mysqlCnf: teks('MYSQL_CNF', '.praktiqu-maintenance.cnf'),
    wpDir: teks('WP_DIR', 'domains/api-appointment.praktiqu.com/public_html'),
    apiDir: teks('API_DIR', 'domains/endpoint.praktiqu.com'),
    wpUrl,
    testClinicId: angka('TEST_CLINIC_ID'),
    testDoctorId: angka('TEST_DOCTOR_ID', 120),
    testPatientId: angka('TEST_PATIENT_ID', 920),
    pluginVersion: teks('PLUGIN_VERSION'),
    diskLimitGb: angka('DISK_LIMIT_GB'),
    ambangErrorLog: angka('AMBANG_ERROR_LOG', 20),
    gitRemote: teks('GIT_REMOTE', 'origin'),
    outputDir: teks('OUTPUT_DIR', 'laporan-maintenance'),
  };

  if (salah.length) throw new Error(`.env.maintenance tidak lengkap atau salah:\n- ${salah.join('\n- ')}`);
  return config;
}

export function bacaConfig(path = '.env.maintenance'): Config {
  let teks: string;
  try {
    teks = readFileSync(path, 'utf8');
  } catch {
    throw new Error(`${path} tidak ditemukan. Salin .env.maintenance.example ke ${path} lalu isi.`);
  }
  return muatConfig(uraiEnv(teks));
}
