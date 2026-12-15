import { describe, expect, it } from 'vitest';
import { specialtyItemsOf } from '@/repositories/wp/doctors.repo';

describe('specialtyItemsOf', () => {
  it('keeps KiviCare ids and labels', () => {
    expect(specialtyItemsOf([{ id: '27', label: 'Psikolog' }, { id: 30, label: 'Psikoterapis' }])).toEqual([
      { id: 27, label: 'Psikolog' },
      { id: 30, label: 'Psikoterapis' },
    ]);
  });

  it('reads plain strings as label-only items', () => {
    expect(specialtyItemsOf(['Psikolog Anak'])).toEqual([{ id: null, label: 'Psikolog Anak' }]);
  });

  it('drops entries without a label and a non-positive id', () => {
    expect(specialtyItemsOf([{ id: '5' }, { id: '0', label: 'X' }, null])).toEqual([{ id: null, label: 'X' }]);
  });

  it('treats KiviCare\'s empty string as no specialties', () => {
    expect(specialtyItemsOf('')).toEqual([]);
  });
});
