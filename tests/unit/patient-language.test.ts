/**
 * Bahasa pasien (spec: docs/riset/2026-12-02-bahasa-otomatis-geolokasi.md, Fase 2).
 * Disimpan di wp_usermeta `praktiqu_lang`; apa pun selain 'en' dibaca sebagai 'id',
 * karena pasien tanpa pilihan adalah pasien lama, dan mereka selama ini menerima
 * email berbahasa Indonesia.
 */
import { describe, expect, it } from 'vitest';
import { PATIENT_LANGUAGE_META_KEY, toPatientLanguage } from '@/lib/patient-language';

describe('toPatientLanguage', () => {
  it('reads en as English and everything else as Indonesian', () => {
    expect(toPatientLanguage('en')).toBe('en');
    expect(toPatientLanguage('id')).toBe('id');
    for (const v of [null, undefined, '', 'EN', 'en-GB', 'jv', 1]) expect(toPatientLanguage(v)).toBe('id');
  });

  it('uses our own meta key, not WordPress core `locale`', () => {
    // `locale` is the wp-admin UI language of the account; patients never see wp-admin,
    // and reusing it would switch the language of any staff account that books.
    expect(PATIENT_LANGUAGE_META_KEY).toBe('praktiqu_lang');
  });
});
