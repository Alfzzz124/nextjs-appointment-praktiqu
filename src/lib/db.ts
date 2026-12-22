/**
 * Singleton Prisma client — the only one. `@/lib/prisma` re-exports it.
 *
 * In dev, the same Next.js process can re-import this module many times
 * (HMR). Re-using a cached instance prevents exhausting the MySQL pool.
 *
 * There used to be two clients (this one and `@/lib/prisma`), so production held two
 * connection pools. One pool means fewer connections opened, which matters on a host
 * that refuses more than 20 new connections per second.
 *
 * Every query goes through `retryBusyDb`: a refused connection is replayed instead of
 * surfacing as a 500 (see src/lib/db-retry.ts).
 */

import { PrismaClient } from '@prisma/client';
import { retryBusyDb } from '@/lib/db-retry';

declare global {
  // eslint-disable-next-line no-var
  var __prisma: PrismaClient | undefined;
}

function createClient(): PrismaClient {
  const client = new PrismaClient({
    log: process.env.PRISMA_LOG_QUERIES === 'true' ? ['query', 'error', 'warn'] : ['error', 'warn'],
  });
  // Guarded only for test doubles that fake PrismaClient without $use. The real client
  // always has it in Prisma 5; if an upgrade ever drops it, the type check fails here.
  if (typeof client.$use === 'function') client.$use((params, next) => retryBusyDb(params, next));
  return client;
}

export const prisma: PrismaClient = globalThis.__prisma ?? createClient();

if (process.env.NODE_ENV !== 'production') {
  globalThis.__prisma = prisma;
}
