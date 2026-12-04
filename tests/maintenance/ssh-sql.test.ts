import { describe, expect, it } from 'vitest';
import { perintahMysql, susunBatch, uraiBatch } from '../../scripts/maintenance/sumber/ssh-sql';

describe('susunBatch', () => {
  it('diawali READ ONLY dan membungkus tiap kueri dengan penanda awal/akhir', () => {
    const b = susunBatch({ j1: 'SELECT 1 AS a;', d2: 'SELECT 2 AS b' });
    const baris = b.trim().split('\n');
    expect(baris[0]).toBe('SET SESSION TRANSACTION READ ONLY;');
    expect(baris.slice(1)).toEqual([
      "SELECT '@@AWAL:j1' AS penanda;", 'SELECT 1 AS a;', "SELECT '@@AKHIR:j1' AS penanda;",
      "SELECT '@@AWAL:d2' AS penanda;", 'SELECT 2 AS b;', "SELECT '@@AKHIR:d2' AS penanda;",
    ]);
  });

  it('menolak id yang bisa merusak SQL', () => {
    expect(() => susunBatch({ "x'; DROP": 'SELECT 1' })).toThrow(/id kueri tidak valid/);
  });
});

describe('uraiBatch', () => {
  const keluaran = [
    'penanda', '@@AWAL:j1',
    'status\tjumlah', 'complete\t24', 'failed\tNULL',
    'penanda', '@@AKHIR:j1',
    'penanda', '@@AWAL:d2',
    'penanda', '@@AKHIR:d2',
    'penanda', '@@AWAL:rusak',
    '',
  ].join('\n');

  it('memetakan baris ke objek dan NULL ke null', () => {
    expect(uraiBatch(keluaran).j1).toEqual([
      { status: 'complete', jumlah: '24' },
      { status: 'failed', jumlah: null },
    ]);
  });

  it('kueri tanpa baris → array kosong', () => {
    expect(uraiBatch(keluaran).d2).toEqual([]);
  });

  it('kueri tanpa penanda akhir (error/terpotong) → tidak ada', () => {
    expect(uraiBatch(keluaran)).not.toHaveProperty('rusak');
  });
});

describe('perintahMysql', () => {
  it('membaca kredensial dari file di $HOME, bukan argumen', () => {
    expect(perintahMysql('.praktiqu-maintenance.cnf')).toBe('mysql --defaults-extra-file="$HOME/.praktiqu-maintenance.cnf" --batch --raw');
  });
});
