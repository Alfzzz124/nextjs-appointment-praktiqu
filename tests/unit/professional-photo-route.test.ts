import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const auth = vi.hoisted(() => ({ actor: { id: 'a1', role: 'PROFESSIONAL', practiceId: null } as { id: string; role: string; practiceId: null } }));
const scope = vi.hoisted(() => ({ value: { isSelf: true, sharesClinic: false } as null | { isSelf: boolean; sharesClinic: boolean } }));
const uploadMedia = vi.hoisted(() => vi.fn());
const updateDoctor = vi.hoisted(() => vi.fn());
const listSpecializations = vi.hoisted(() => vi.fn());

vi.mock('@/lib/auth', async (orig) => ({
  ...(await orig<typeof import('@/lib/auth')>()),
  withAuth: (h: any) => (req: any, ctx?: any) => h(req, { actor: auth.actor, params: ctx?.params ?? {} }),
}));
vi.mock('@/services/professional/route-scope', async (orig) => ({
  ...(await orig<typeof import('@/services/professional/route-scope')>()),
  scopeFor: vi.fn(async () => (scope.value ? { kc: {}, ...scope.value } : null)),
}));
vi.mock('@/lib/wp-endpoint', async (orig) => ({ ...(await orig<typeof import('@/lib/wp-endpoint')>()), uploadMedia }));
vi.mock('@/repositories/wp/doctors.write', () => ({ createDoctor: vi.fn(), updateDoctor }));
vi.mock('@/repositories/wp/doctor-photos.repo', () => ({ findDoctorPhotoUrl: vi.fn(async () => 'https://wp.test/u/kivicare-uploads/f.jpg'), findDoctorPhotoUrls: vi.fn() }));
vi.mock('@/repositories/wp/static-data.repo', async (orig) => ({ ...(await orig<typeof import('@/repositories/wp/static-data.repo')>()), listSpecializations }));
vi.mock('@/lib/audit', async (orig) => ({ ...(await orig<typeof import('@/lib/audit')>()), professionalAudit: vi.fn(async () => undefined) }));

const { POST, DELETE } = await import('@/app/api/v1/professionals/[id]/photo/route');
const { GET: SPECIALTIES } = await import('@/app/api/v1/professionals/specialties/route');

const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46, 0, 1]);
const GIF = new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 1, 0, 1, 0]);

function upload(bytes: Uint8Array, name: string, type: string) {
  const form = new FormData();
  form.append('file', new File([new Uint8Array(bytes)], name, { type }));
  return new NextRequest('http://x/api/v1/professionals/1070/photo', { method: 'POST', body: form });
}
const params = { params: { id: '1070' } };

beforeEach(() => {
  vi.clearAllMocks();
  auth.actor = { id: 'a1', role: 'PROFESSIONAL', practiceId: null };
  scope.value = { isSelf: true, sharesClinic: false };
  uploadMedia.mockResolvedValue({ mediaId: 555, url: 'https://old.example/f.jpg', name: 'f' });
  updateDoctor.mockResolvedValue({ id: 1070 });
  listSpecializations.mockResolvedValue([{ id: 27n, label: 'Psikolog' }, { id: 30n, label: null }]);
});

describe('POST /professionals/{id}/photo', () => {
  it('a professional uploads their own photo', async () => {
    const res = await POST(upload(JPEG, 'foto.jpg', 'image/jpeg'), params);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ photoUrl: 'https://wp.test/u/kivicare-uploads/f.jpg' });
    expect(uploadMedia).toHaveBeenCalledWith(expect.objectContaining({ context: 'profile-photo', contentType: 'image/jpeg', filename: expect.stringMatching(/^profile-1070-\d+\.jpg$/) }));
    expect(updateDoctor).toHaveBeenCalledWith(1070, { profileImageId: 555 });
  });

  it('accepts a real JPEG with an unusual extension and never forwards the client filename', async () => {
    const res = await POST(upload(JPEG, 'KTP_Gisella.jfif', 'image/jpeg'), params);
    expect(res.status).toBe(200);
    const arg = uploadMedia.mock.calls[0][0];
    expect(arg.filename).toMatch(/^profile-1070-\d+\.jpg$/);
    expect(arg.filename).not.toContain('Gisella');
  });

  it.each([
    ['another professional', 'PROFESSIONAL', false],
    ['a clinic admin', 'CLINIC_ADMIN', false],
    ['a receptionist', 'RECEPTIONIST', false],
  ])('%s is refused', async (_l, role, isSelf) => {
    auth.actor = { id: 'a2', role, practiceId: null };
    scope.value = { isSelf, sharesClinic: true };
    expect((await POST(upload(JPEG, 'foto.jpg', 'image/jpeg'), params)).status).toBe(403);
    expect(uploadMedia).not.toHaveBeenCalled();
  });

  it('super admin may upload for anyone', async () => {
    auth.actor = { id: 's', role: 'SUPER_ADMIN', practiceId: null };
    scope.value = { isSelf: false, sharesClinic: false };
    expect((await POST(upload(JPEG, 'foto.jpg', 'image/jpeg'), params)).status).toBe(200);
  });

  it('unknown professional is 404', async () => {
    scope.value = null;
    expect((await POST(upload(JPEG, 'foto.jpg', 'image/jpeg'), params)).status).toBe(404);
  });

  it.each([
    ['a GIF', GIF, 'a.gif', 'image/gif'],
    ['a PDF named .jpg (magic bytes)', new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d]), 'a.jpg', 'image/jpeg'],
    ['over 2 MB', (() => { const b = new Uint8Array(2 * 1024 * 1024 + 1); b.set(JPEG); return b; })(), 'big.jpg', 'image/jpeg'],
  ])('rejects %s with 422 on `file`', async (_l, bytes, name, type) => {
    const res = await POST(upload(bytes, name, type), params);
    expect(res.status).toBe(422);
    expect((await res.json()).fields.file[0]).toEqual(expect.any(String));
    expect(uploadMedia).not.toHaveBeenCalled();
  });

  it('missing file is 422', async () => {
    const req = new NextRequest('http://x/api/v1/professionals/1070/photo', { method: 'POST', body: new FormData() });
    expect((await POST(req, params)).status).toBe(422);
  });
});

describe('DELETE /professionals/{id}/photo', () => {
  it('clears the photo', async () => {
    const res = await DELETE(new NextRequest('http://x', { method: 'DELETE' }), params);
    expect(res.status).toBe(204);
    expect(updateDoctor).toHaveBeenCalledWith(1070, { profileImageId: 0 });
  });

  it('clinic admin is refused', async () => {
    auth.actor = { id: 'c', role: 'CLINIC_ADMIN', practiceId: null };
    scope.value = { isSelf: false, sharesClinic: true };
    expect((await DELETE(new NextRequest('http://x', { method: 'DELETE' }), params)).status).toBe(403);
  });
});

describe('GET /professionals/specialties', () => {
  it('lists active specialties with a label', async () => {
    const res = await SPECIALTIES(new NextRequest('http://x'), { params: {} });
    expect(await res.json()).toEqual({ data: [{ id: 27, label: 'Psikolog' }] });
  });

  it('clinic admin is refused', async () => {
    auth.actor = { id: 'c', role: 'CLINIC_ADMIN', practiceId: null };
    expect((await SPECIALTIES(new NextRequest('http://x'), { params: {} })).status).toBe(403);
  });
});
