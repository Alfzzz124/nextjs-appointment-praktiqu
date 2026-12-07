// tests/unit/repositories/description-marker.test.ts
/**
 * Keterangan program di `wp_kc_service_doctor_mapping.extra`.
 *
 * Spec: docs/superpowers/specs/2026-12-07-keterangan-program-design.md §1
 */
import { describe, expect, it } from 'vitest';
import {
  DESCRIPTION_MAX_CHARS,
  DESCRIPTION_MAX_WORDS,
  charCount,
  countWords,
  normalizeDescription,
  readDescription,
  withDescription,
} from '@/repositories/wp/description-marker';

describe('readDescription', () => {
  it('membaca keterangan yang tersimpan', () => {
    expect(readDescription('{"praktiqu_description":"Sesi 1:1 untuk dewasa","product_id":12}')).toBe(
      'Sesi 1:1 untuk dewasa',
    );
  });

  it.each([
    ['null', null],
    ['undefined', undefined],
    ['string kosong', ''],
    ['teks bebas warisan', 'catatan admin'],
    ['array JSON', '[1,2]'],
    ['angka JSON', '42'],
    ['nilai bukan string', '{"praktiqu_description":5}'],
    ['hanya spasi', '{"praktiqu_description":"   "}'],
    ['kuncinya tidak ada', '{"product_id":12}'],
  ])('null untuk %s, tidak pernah melempar', (_label, extra) => {
    expect(readDescription(extra as string | null | undefined)).toBeNull();
  });
});

describe('withDescription', () => {
  it('menggabungkan tanpa membuang kunci lain', () => {
    const extra = JSON.stringify({ product_id: 12, praktiqu_price_usd: '55.00', praktiqu_duration_of: 501 });
    expect(JSON.parse(withDescription(extra, 'Halo'))).toEqual({
      product_id: 12,
      praktiqu_price_usd: '55.00',
      praktiqu_duration_of: 501,
      praktiqu_description: 'Halo',
    });
  });

  it('null menghapus kuncinya saja', () => {
    const extra = JSON.stringify({ product_id: 12, praktiqu_description: 'Lama' });
    expect(JSON.parse(withDescription(extra, null))).toEqual({ product_id: 12 });
  });

  it('string kosong sama dengan null', () => {
    expect(JSON.parse(withDescription('{"praktiqu_description":"Lama"}', ''))).toEqual({});
  });

  it('extra kosong menjadi objek baru', () => {
    expect(JSON.parse(withDescription(null, 'Halo'))).toEqual({ praktiqu_description: 'Halo' });
    expect(JSON.parse(withDescription('', 'Halo'))).toEqual({ praktiqu_description: 'Halo' });
  });

  it('teks bebas warisan disimpan utuh di praktiqu_legacy_extra, bukan dibuang', () => {
    expect(JSON.parse(withDescription('catatan admin', 'Halo'))).toEqual({
      praktiqu_legacy_extra: 'catatan admin',
      praktiqu_description: 'Halo',
    });
  });

  it('JSON yang bukan objek juga disimpan utuh sebagai teks', () => {
    expect(JSON.parse(withDescription('[1,2]', 'Halo'))).toEqual({
      praktiqu_legacy_extra: '[1,2]',
      praktiqu_description: 'Halo',
    });
  });
});

describe('normalizeDescription', () => {
  it('CRLF dan CR menjadi LF', () => {
    expect(normalizeDescription('a\r\nb\rc')).toBe('a\nb\nc');
  });

  it('paling banyak satu baris kosong di antara paragraf, ujung dipangkas', () => {
    expect(normalizeDescription('  a  \n\n\n\nb  ')).toBe('a\n\nb');
  });

  it('baris yang hanya berisi spasi ikut diringkas', () => {
    expect(normalizeDescription('a  \n \n \nb')).toBe('a\n\nb');
  });

  it('satu baris kosong dipertahankan', () => {
    expect(normalizeDescription('a\n\nb')).toBe('a\n\nb');
  });
});

describe('countWords', () => {
  it('kosong dan spasi saja = 0', () => {
    expect(countWords('')).toBe(0);
    expect(countWords('   \n\t ')).toBe(0);
  });

  it('pemisah apa pun dihitung sekali', () => {
    expect(countWords('satu dua\ttiga\nempat')).toBe(4);
    expect(countWords('a    b')).toBe(2);
  });
});

describe('charCount', () => {
  it('menghitung code point, bukan unit UTF-16', () => {
    expect(charCount('ééé')).toBe(3);
    expect(charCount('👍')).toBe(1);
  });
});

it('batasnya sesuai spec', () => {
  expect(DESCRIPTION_MAX_WORDS).toBe(200);
  expect(DESCRIPTION_MAX_CHARS).toBe(2000);
});
