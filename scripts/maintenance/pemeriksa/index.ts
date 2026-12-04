// scripts/maintenance/pemeriksa/index.ts
import type { Pemeriksa } from '../runner';
import { periksaD1, periksaD2, periksaD3, periksaD4, periksaG1, periksaP3 } from './data';
import { periksaJ1, periksaJ2, periksaJ3, periksaJ4 } from './otomatis';
import { periksaA3, periksaS1, periksaS2, periksaS3 } from './server';

/** Item yang diperiksa script. Item lain di DAFTAR dikerjakan manusia lewat manual.yaml. */
export const PEMERIKSA: Record<string, Pemeriksa> = {
  A3: periksaA3,
  P3: periksaP3,
  G1: periksaG1,
  J1: periksaJ1, J2: periksaJ2, J3: periksaJ3, J4: periksaJ4,
  D1: periksaD1, D2: periksaD2, D3: periksaD3, D4: periksaD4,
  S1: periksaS1, S2: periksaS2, S3: periksaS3,
};
