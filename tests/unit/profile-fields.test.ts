import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseProfileFields } from '@/services/professional/profile-fields';

const PNG = 'data:image/png;base64,' + Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]).toString('base64');
const none = { timezone: null };

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-16T05:00:00Z'));
});
afterEach(() => {
  vi.useRealTimers();
});

function ok(input: Record<string, unknown>) {
  const r = parseProfileFields(input, none);
  expect(r.errors).toEqual({});
  return r.payload;
}
const bad = (input: Record<string, unknown>) => parseProfileFields(input, none).errors;

describe('parseProfileFields', () => {
  it('leaves absent fields absent', () => {
    expect(ok({ biography: 'not mine', specialtyIds: [1] })).toEqual({});
  });

  it('names: firstName 1–60 and required when sent, lastName 0–120, both trimmed', () => {
    expect(ok({ firstName: ' Gisella ', lastName: '' })).toEqual({ firstName: 'Gisella', lastName: '' });
    expect(ok({ firstName: 'x'.repeat(60), lastName: 'y'.repeat(120) })).toEqual({ firstName: 'x'.repeat(60), lastName: 'y'.repeat(120) });
    expect(bad({ firstName: '  ' })).toHaveProperty('firstName');
    expect(bad({ firstName: 'x'.repeat(61) })).toHaveProperty('firstName');
    expect(bad({ lastName: 'y'.repeat(121) })).toHaveProperty('lastName');
  });

  it('gender is male, female or other', () => {
    for (const g of ['male', 'female', 'other']) expect(ok({ gender: g })).toEqual({ gender: g });
    expect(bad({ gender: 'Male' })).toHaveProperty('gender');
    expect(bad({ gender: '' })).toHaveProperty('gender');
  });

  it('dateOfBirth: a real date from 1900-01-01 up to yesterday; empty clears', () => {
    expect(ok({ dateOfBirth: '1900-01-01' })).toEqual({ dateOfBirth: '1900-01-01' });
    expect(ok({ dateOfBirth: '2026-12-15' })).toEqual({ dateOfBirth: '2026-12-15' });
    expect(ok({ dateOfBirth: '' })).toEqual({ dateOfBirth: '' });
    for (const v of ['1899-12-31', '2026-12-16', '2027-01-01', '2026-02-30', '16-12-1990', '1990/05/01']) {
      expect(bad({ dateOfBirth: v }), v).toHaveProperty('dateOfBirth');
    }
  });

  it('dateOfBirth follows the Jakarta calendar, not UTC', () => {
    vi.setSystemTime(new Date('2026-12-16T20:00:00Z')); // already 2026-12-17 in Jakarta
    expect(ok({ dateOfBirth: '2026-12-16' })).toEqual({ dateOfBirth: '2026-12-16' });
    expect(bad({ dateOfBirth: '2026-12-17' })).toHaveProperty('dateOfBirth');
  });

  it('yearsOfExperience: integer 0–70, null clears; sent to the plugin as text', () => {
    expect(ok({ yearsOfExperience: 0 })).toEqual({ yearsOfExperience: '0' });
    expect(ok({ yearsOfExperience: 70 })).toEqual({ yearsOfExperience: '70' });
    expect(ok({ yearsOfExperience: null })).toEqual({ yearsOfExperience: '' });
    for (const v of [-1, 71, 2.5, '10']) expect(bad({ yearsOfExperience: v }), String(v)).toHaveProperty('yearsOfExperience');
  });

  it('address fields: 255/100/100/20, empty clears', () => {
    expect(ok({ address: 'a'.repeat(255), city: 'b'.repeat(100), country: 'c'.repeat(100), postalCode: '1'.repeat(20) }))
      .toEqual({ address: 'a'.repeat(255), city: 'b'.repeat(100), country: 'c'.repeat(100), postalCode: '1'.repeat(20) });
    expect(ok({ address: '', city: '', country: '', postalCode: '' })).toEqual({ address: '', city: '', country: '', postalCode: '' });
    expect(Object.keys(bad({ address: 'a'.repeat(256), city: 'b'.repeat(101), country: 'c'.repeat(101), postalCode: '1'.repeat(21) })).sort())
      .toEqual(['address', 'city', 'country', 'postalCode']);
  });

  it('googleMapUrl: https only, at most 500, empty clears', () => {
    const long = 'https://maps.google.com/?q=' + 'a'.repeat(500 - 27);
    expect(long.length).toBe(500);
    expect(ok({ googleMapUrl: 'https://maps.app.goo.gl/abc' })).toEqual({ googleMapUrl: 'https://maps.app.goo.gl/abc' });
    expect(ok({ googleMapUrl: long })).toEqual({ googleMapUrl: long });
    expect(ok({ googleMapUrl: '' })).toEqual({ googleMapUrl: '' });
    for (const v of ['http://maps.google.com', 'javascript:alert(1)', 'maps.google.com', long + 'a']) {
      expect(bad({ googleMapUrl: v }), v).toHaveProperty('googleMapUrl');
    }
  });

  it('timezone: a known IANA name, empty clears, the stored one always passes', () => {
    expect(ok({ timezone: 'Asia/Jakarta' })).toEqual({ timezone: 'Asia/Jakarta' });
    expect(ok({ timezone: '' })).toEqual({ timezone: '' });
    expect(bad({ timezone: 'Mars/Olympus' })).toHaveProperty('timezone');
    expect(parseProfileFields({ timezone: 'Legacy/Zone' }, { timezone: 'Legacy/Zone' })).toEqual({ payload: { timezone: 'Legacy/Zone' }, errors: {} });
  });

  it('signature: a real PNG data URL up to 200 KB; empty clears', () => {
    const big = 'data:image/png;base64,' + Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(160 * 1024)]).toString('base64');
    expect(big.length).toBeGreaterThan(200 * 1024);
    expect(ok({ signature: PNG })).toEqual({ signature: PNG });
    expect(ok({ signature: '' })).toEqual({ signature: '' });
    for (const v of [
      'data:image/jpeg;base64,/9j/4AAQ',
      'data:image/png;base64,@@@@',
      'data:image/png;base64,' + Buffer.from('hello world!').toString('base64'),
      'tanda tangan',
      big,
    ]) {
      expect(bad({ signature: v }), v.slice(0, 30)).toHaveProperty('signature');
    }
  });

  it('qualifications: up to 10 rows, degree or university, free-text year, file passed through', () => {
    expect(ok({ qualifications: [{ degree: ' S2 Profesi ', university: 'UI', year: '2006', file: '77' }, { degree: 'S1' }] })).toEqual({
      qualifications: [
        { degree: 'S2 Profesi', university: 'UI', year: '2006', file: '77' },
        { degree: 'S1', university: '', year: '', file: '' },
      ],
    });
    expect(ok({ qualifications: [{ university: 'UI', year: '2010-2014' }] })).toEqual({ qualifications: [{ degree: '', university: 'UI', year: '2010-2014', file: '' }] });
    expect(ok({ qualifications: [{ degree: 'S3', year: '2027' }] })).toEqual({ qualifications: [{ degree: 'S3', university: '', year: '2027', file: '' }] });
    expect(ok({ qualifications: [] })).toEqual({ qualifications: [] });
    expect(bad({ qualifications: [{ degree: '' }] })).toHaveProperty(['qualifications.0.degree']);
    expect(bad({ qualifications: [{ degree: 'S1', year: '1949' }] })).toHaveProperty(['qualifications.0.year']);
    expect(bad({ qualifications: [{ degree: 'S1', year: '1800' }] })).toHaveProperty(['qualifications.0.year']);
    expect(bad({ qualifications: [{ degree: 'S1', year: '2028' }] })).toHaveProperty(['qualifications.0.year']);
    expect(bad({ qualifications: [{ degree: 'S1', university: 'u'.repeat(161) }] })).toHaveProperty(['qualifications.0.university']);
    expect(bad({ qualifications: Array.from({ length: 11 }, () => ({ degree: 'S1' })) })).toHaveProperty('qualifications');
    expect(bad({ qualifications: 'S1' })).toHaveProperty('qualifications');
  });

  it('contactNumber: "+code number" without a leading 0, or empty', () => {
    expect(ok({ contactNumber: ' +62 81514736123 ' })).toEqual({ contactNumber: '+62 81514736123' });
    expect(ok({ contactNumber: '+971 501234567' })).toEqual({ contactNumber: '+971 501234567' });
    expect(ok({ contactNumber: '' })).toEqual({ contactNumber: '' });
    expect(ok({ contactNumber: null })).toEqual({ contactNumber: '' });
    // Legacy shapes the old page resends are normalised, not rejected.
    expect(ok({ contactNumber: '081514736123' })).toEqual({ contactNumber: '+62 81514736123' });
    expect(ok({ contactNumber: '+62 812-3456-7890' })).toEqual({ contactNumber: '+62 81234567890' });
    expect(ok({ contactNumber: '+62 0812 3456 7890' })).toEqual({ contactNumber: '+62 81234567890' });
    for (const v of ['abc', '+0 8151473612', '+62 81234', '+62 8123456789012345', '+12345 812345678']) {
      expect(bad({ contactNumber: v }), v).toHaveProperty('contactNumber');
    }
  });

  it('reports every bad field at once', () => {
    expect(Object.keys(bad({ firstName: '', gender: 'x', googleMapUrl: 'http://a' })).sort()).toEqual(['firstName', 'gender', 'googleMapUrl']);
  });
});
