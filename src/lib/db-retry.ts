/**
 * Every Prisma query replays itself when the database refused the *connection*.
 *
 * Hostinger caps new MySQL connections at 20 per second for this account; bursts past it
 * are refused for a few seconds (~/.logs/mysql_connection_limit.log on the server lists
 * them: 2026-12-13, -20 and -22). Until now only the public booking route retried; every
 * other route answered a bare 500 for something that clears in milliseconds.
 *
 * The gate is `isRetrySafeFailure` — the failure must prove the statement was never sent
 * (could not reach the server, max_user_connections, too many connections, pool timeout).
 * A connection that dropped mid-statement is *not* replayed: a write may have landed.
 *
 * Never inside an interactive transaction: a replay there would run one statement twice
 * on a connection whose state the transaction owns. A refused connection cannot happen
 * mid-transaction anyway — the connection is already held.
 */

import type { Prisma } from '@prisma/client';
import { withRetry, type RetryOptions } from '@/lib/retry';

type Next = (params: Prisma.MiddlewareParams) => Promise<unknown>;

export async function retryBusyDb(params: Prisma.MiddlewareParams, next: Next, opts: RetryOptions = {}): Promise<unknown> {
  if (params.runInTransaction) return next(params);
  return withRetry(() => next(params), opts);
}
