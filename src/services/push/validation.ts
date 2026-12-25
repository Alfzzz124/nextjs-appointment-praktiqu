/** Badan permintaan rute langganan notifikasi (spec 2026-12-24-notifikasi-push §10). Dipakai juga oleh dokumen OpenAPI. */
import { z } from 'zod';
import { MAX_ENDPOINT_LENGTH, decodedBytes } from './endpoint';

const key = (bytes: number) =>
  z.string().refine((v) => decodedBytes(v)?.length === bytes, { message: `harus ${bytes} bita dalam base64url` });

/** `PushSubscription.toJSON()` milik browser, ditambah dua keterangan dari frontend. */
export const subscribeBodySchema = z.object({
  endpoint: z.string().min(1).max(MAX_ENDPOINT_LENGTH),
  keys: z.object({ p256dh: key(65), auth: key(16) }),
  /** Yang memanggil rute ini server Laravel, jadi header User-Agent permintaannya bukan milik perangkatnya. */
  userAgent: z.string().max(2048).nullish(),
  /** Kirim satu notifikasi uji ke perangkat ini, lalu laporkan hasilnya. */
  test: z.boolean().optional(),
});

/** sha256 heksadesimal huruf kecil dari `endpoint`. */
export const endpointHashSchema = z.string().regex(/^[0-9a-f]{64}$/);

export const publicKeyResponseSchema = z.object({ data: z.object({ publicKey: z.string().nullable() }) });
export const subscribeResponseSchema = z.object({ data: z.object({ test: z.enum(['sent', 'failed']).nullable() }) });
