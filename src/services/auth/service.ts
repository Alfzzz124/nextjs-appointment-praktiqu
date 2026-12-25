/**
 * Auth service — core business logic for login, refresh, logout, password
 * change/reset, and registration. Routes are thin wrappers around this.
 */
// @ts-nocheck

import { createHash, randomBytes } from 'node:crypto';
import { Prisma, RefreshTokenStatus, UserRole, WebhookEventName } from '@prisma/client';
import { prisma } from '@/lib/db';
import {
  listAdminClinics,
  listPracticeClinics,
  resolveClinicId,
  type AdminClinic,
  type PracticeClinic,
} from '@/services/billing/kc-actor';
import { listOwnedClinics, type OwnedClinic } from '@/services/clinic-owner/service';
import { getClientIp } from '@/lib/client-ip';
import { logging } from '@/lib/logging';
import { findWpAccountStatus } from '@/repositories/wp/account-status.repo';
import {
  issueAccessToken,
  issueRefreshToken,
  hashToken,
  JWT_CONFIG,
  verifyAccessToken,
  type AccessTokenClaims,
} from '@/lib/auth/jwt';
import { toUserUpsertData, wpAuthenticate, wpChangePassword, wpGetUser, wpLookupByEmail, type WpAuthSuccess, type WpAuthError } from '@/lib/auth/wp-auth';
import { WP_ROLES } from '@/lib/auth/role-mapping';
import { createPatient } from '@/repositories/wp/patients.write';
import { WpEndpointError } from '@/lib/wp-endpoint';
import { audit, type LoginFailureMeta } from '@/services/audit';
import { forgetDevices } from '@/services/push/store';
import { createRateLimiter, DEFAULT_RATE_LIMIT_CONFIG, SUBJECT_RATE_LIMIT_CONFIG, subjectKey, tupleKey, worstVerdict, type RateLimiter, type RateLimitVerdict } from '@/lib/rate-limit';

// ─── Errors ──────────────────────────────────────────────────────────────

export class AuthError extends Error {
  constructor(public readonly code: string, public readonly status: number, message?: string) {
    super(message ?? code);
  }
}

export class InvalidCredentialsError extends AuthError {
  constructor() {
    super('invalid_credentials', 401, 'Email or password is incorrect');
  }
}
export class InactiveUserError extends AuthError {
  constructor() {
    super('inactive', 403, 'Account is inactive');
  }
}
export class LockedError extends AuthError {
  constructor() {
    super('locked', 403, 'Account is locked');
  }
}
export class RateLimitedError extends AuthError {
  constructor(public readonly retryAfterMs: number) {
    super('rate_limited', 429, 'Too many attempts');
  }
}
export class TokenExpiredError extends AuthError {
  constructor() {
    super('token_expired', 401, 'Token expired');
  }
}
export class TokenRevokedError extends AuthError {
  constructor() {
    super('token_revoked', 401, 'Token revoked');
  }
}
export class WeakPasswordError extends AuthError {
  constructor(detail: string) {
    super('weak_password', 400, detail);
  }
}
export class DuplicateEmailError extends AuthError {
  constructor() {
    super('duplicate_email', 409, 'Email already registered');
  }
}
export class WpUnavailableError extends AuthError {
  constructor() {
    super('service_unavailable', 503, 'Authentication service unavailable');
  }
}
export class AccountInactiveError extends AuthError {
  constructor() {
    super('account_inactive', 401, 'Account inactive — please log in again');
  }
}

// ─── Rate limiter (process-singleton) ───────────────────────────────────

let _rateLimiter: RateLimiter | null = null;
function getRateLimiter(): RateLimiter {
  if (!_rateLimiter) {
    _rateLimiter = createRateLimiter({ config: DEFAULT_RATE_LIMIT_CONFIG });
  }
  return _rateLimiter;
}

/** The address-only layer beside `(ip, email)` — see `subjectKey`. */
let _subjectLimiter: RateLimiter | null = null;
function getSubjectLimiter(): RateLimiter {
  if (!_subjectLimiter) {
    _subjectLimiter = createRateLimiter({ config: SUBJECT_RATE_LIMIT_CONFIG });
  }
  return _subjectLimiter;
}

/** Reset the rate limiter — test-only hook. */
export function _resetRateLimiterForTests(): void {
  _rateLimiter = createRateLimiter({ config: DEFAULT_RATE_LIMIT_CONFIG });
  _subjectLimiter = createRateLimiter({ config: SUBJECT_RATE_LIMIT_CONFIG });
}

// ─── Helpers ─────────────────────────────────────────────────────────────

const PASSWORD_MIN_LENGTH = 8;
const PASSWORD_REGEX = /[A-Za-z]/; // at least one letter
const PASSWORD_NUMBER_REGEX = /\d/; // at least one number

/** Validate password strength. Throws `WeakPasswordError` if weak. */
export function validatePasswordStrength(pwd: string): void {
  if (typeof pwd !== 'string' || pwd.length < PASSWORD_MIN_LENGTH) {
    throw new WeakPasswordError(`Password must be at least ${PASSWORD_MIN_LENGTH} characters`);
  }
  if (!PASSWORD_REGEX.test(pwd) || !PASSWORD_NUMBER_REGEX.test(pwd)) {
    throw new WeakPasswordError('Password must include letters and numbers');
  }
}

function normaliseEmail(email: string): string {
  return email.trim().toLowerCase();
}

function ensureUserActive(user: { status: number }, email: string): void {
  if (user.status === 0) {
    throw new InactiveUserError();
  }
}


// ─── Login ───────────────────────────────────────────────────────────────

export interface LoginInput {
  email: string;
  password: string;
  ip: string;
  userAgent: string;
}

export interface LoginResult {
  user: {
    id: string;
    email: string;
    username: string;
    firstName: string;
    lastName: string;
    displayName: string;
    role: UserRole;
    wpUserId: bigint | null;
    /** See `scopeClinics`. */
    clinicId: number | null;
    /** See `scopeClinics`. Only a CLINIC_ADMIN carries it. */
    clinics?: AdminClinic[];
    /** See `scopeClinics`. Only a PROFESSIONAL carries it. */
    ownedClinics?: OwnedClinic[];
    /** See `scopeClinics`. Only a PROFESSIONAL carries it. */
    practiceClinics?: PracticeClinic[];
  };
  accessToken: string;
  accessTokenExpiresAt: Date;
  refreshToken: string;
  refreshTokenExpiresAt: Date;
}

export async function login(input: LoginInput): Promise<LoginResult> {
  const email = normaliseEmail(input.email);
  const key = tupleKey(input.ip, email);
  const subject = subjectKey(email);

  // Pre-check rate limit. Record it: an attempt turned away here never reaches
  // WordPress, and leaving it unaudited hid whole lockouts from the audit log.
  const pre = worstVerdict(getRateLimiter().check(key), getSubjectLimiter().check(subject));
  if (pre.kind !== 'allow') {
    await audit.loginFailure(
      {
        attemptedEmail: email,
        timestamp: new Date().toISOString(),
        ip: input.ip,
        userAgent: input.userAgent,
        reason: 'rate_limited',
      },
      { ip: input.ip, userAgent: input.userAgent },
    );
    throw rateLimitToError(pre);
  }

  const wp = await wpAuthenticate(email, input.password);
  if (!wp.ok) {
    // Only an answer about the account counts toward the lockout. A WordPress
    // that was slow or unreachable says nothing about the password, and counting
    // it got staff rate-limited on top of the outage while they retried.
    const post = isWpInfraFailure(wp.error.code)
      ? ({ kind: 'allow' } as const)
      : worstVerdict(
          getRateLimiter().recordFailure(key),
          getSubjectLimiter().recordFailure(subject),
        );
    await audit.loginFailure(
      {
        attemptedEmail: email,
        timestamp: new Date().toISOString(),
        ip: input.ip,
        userAgent: input.userAgent,
        reason: wpErrorToAuditReason(wp.error.code),
      },
      { ip: input.ip, userAgent: input.userAgent },
    );
    if (post.kind !== 'allow') throw rateLimitToError(post);
    switch (wp.error.code) {
      case 'inactive':
        throw new InactiveUserError();
      case 'blocked':
        throw new LockedError();
      case 'invalid_credentials':
        throw new InvalidCredentialsError();
      default:
        throw new WpUnavailableError();
    }
  }

  // Sync user into PraktiQU DB.
  const upsert = toUserUpsertData(wp.user);
  const user = await prisma.user.upsert(upsert);

  ensureUserActive(user, email);

  // Issue tokens.
  const tokens = await issueTokensForUser(user, input.ip, input.userAgent);
  getRateLimiter().recordSuccess(key);
  getSubjectLimiter().recordSuccess(subject);

  await audit.loginSuccess(
    {
      userId: user.id,
      timestamp: new Date().toISOString(),
      ip: input.ip,
      userAgent: input.userAgent,
      method: 'password',
    },
    { ip: input.ip, userAgent: input.userAgent },
  );

  return {
    user: {
      id: user.id,
      email: user.email,
      username: user.username,
      firstName: user.firstName,
      lastName: user.lastName,
      displayName: user.displayName,
      role: user.role,
      wpUserId: user.wpUserId,
      ...(await scopeClinics(user.role, user.wpUserId)),
    },
    ...tokens,
  };
}

/**
 * A psychologist's clinic list must never take a login or /auth/me down: a failing query (a
 * missing `clinic_owners` table, a half-migrated DB) is logged and answered with [], and the
 * FE retries on its next refresh. Each list fails on its own.
 */
async function optionalClinicList<T>(what: string, wpUserId: bigint, load: () => Promise<T[]>): Promise<T[]> {
  try {
    return await load();
  } catch (err) {
    await logging.error(`Could not load the ${what} for a psychologist`, err, {
      metadata: { wpUserId: wpUserId.toString() },
    });
    return [];
  }
}

/**
 * The clinic(s) a staff role is bound to, for clients that scope by them.
 *
 * `clinicId`: CLINIC_ADMIN and RECEPTIONIST get one. Without it the Laravel FE guessed an
 * admin's clinic by sweeping /practices for a matching email (which stopped at the first
 * page) and never found a receptionist's at all, so their dashboards came up empty. For a
 * CLINIC_ADMIN it is their default clinic, i.e. the first entry of `clinics`.
 *
 * `clinics`: CLINIC_ADMIN only. Every clinic they may pick with the X-Praktiqu-Clinic-Id
 * header, default first. Other roles do not get the field at all, so a client can tell
 * "no clinic switcher" apart from "a switcher with nothing in it".
 *
 * A PROFESSIONAL deliberately gets `clinicId: null`: they can work at several clinics, and
 * the FE treats this value as a clinic override (schedule saves, service lists), so a
 * first-mapping guess would lock them out of every clinic but one.
 *
 * `ownedClinics`: PROFESSIONAL only. Clinics they own (manually ticked, or the only active
 * psychologist there), each usable as X-Praktiqu-Clinic-Id for owner mode. Always an array.
 *
 * `practiceClinics`: PROFESSIONAL only. Every active clinic they practise at, ascending by
 * id — where they may add a service of their own. Always an array.
 */
export async function scopeClinics(
  role: UserRole,
  wpUserId: bigint | null,
): Promise<{
  clinicId: number | null;
  clinics?: AdminClinic[];
  ownedClinics?: OwnedClinic[];
  practiceClinics?: PracticeClinic[];
}> {
  if (role === 'CLINIC_ADMIN') {
    const clinics = wpUserId === null ? [] : await listAdminClinics(wpUserId);
    return { clinicId: clinics[0]?.id ?? null, clinics };
  }
  if (role === 'RECEPTIONIST' && wpUserId !== null) {
    const clinicId = await resolveClinicId(role, wpUserId);
    return { clinicId: clinicId === null ? null : Number(clinicId) };
  }
  if (role === 'PROFESSIONAL') {
    if (wpUserId === null) return { clinicId: null, ownedClinics: [], practiceClinics: [] };
    const [ownedClinics, practiceClinics] = await Promise.all([
      optionalClinicList('owned clinics', wpUserId, () => listOwnedClinics(wpUserId)),
      optionalClinicList('practice clinics', wpUserId, () => listPracticeClinics(wpUserId)),
    ]);
    return { clinicId: null, ownedClinics, practiceClinics };
  }
  return { clinicId: null };
}

// ─── Token issuance (shared) ────────────────────────────────────────────

export interface IssuedTokens {
  accessToken: string;
  accessTokenExpiresAt: Date;
  refreshToken: string;
  refreshTokenExpiresAt: Date;
}

export async function issueTokensForUser(
  user: { id: string; role: UserRole; email: string; username: string },
  ip: string,
  userAgent: string,
  familyId?: string,
): Promise<IssuedTokens> {
  const access = await issueAccessToken({
    userId: user.id,
    role: user.role,
    email: user.email,
    username: user.username,
  });
  const refresh = issueRefreshToken(familyId);
  await prisma.refreshToken.create({
    data: {
      userId: user.id,
      tokenHash: refresh.tokenHash,
      familyId: refresh.familyId,
      userAgent,
      ipAddress: ip,
      expiresAt: refresh.expiresAt,
      status: RefreshTokenStatus.ACTIVE,
    },
  });
  return {
    accessToken: access.token,
    accessTokenExpiresAt: access.expiresAt,
    refreshToken: refresh.token,
    refreshTokenExpiresAt: refresh.expiresAt,
  };
}

// ─── Refresh ─────────────────────────────────────────────────────────────

export interface RefreshInput {
  refreshToken: string;
  ip: string;
  userAgent: string;
}

export interface RefreshResult extends IssuedTokens {
  rotatedOldId: string;
  rotatedNewId: string;
}

export async function refresh(input: RefreshInput): Promise<RefreshResult> {
  const tokenHash = hashToken(input.refreshToken);
  const row = await prisma.refreshToken.findUnique({ where: { tokenHash } });
  if (!row) throw new TokenRevokedError();

  if (row.status === RefreshTokenStatus.REVOKED) {
    // Replay attack: revoke the whole family.
    await prisma.refreshToken.updateMany({
      where: { familyId: row.familyId, status: RefreshTokenStatus.ACTIVE },
      data: { status: RefreshTokenStatus.REVOKED, revokedAt: new Date() },
    });
    await audit.tokenRevoke({
      userId: row.userId,
      timestamp: new Date().toISOString(),
      ip: input.ip,
      refreshTokenId: row.id,
      reason: 'family_replay',
    });
    throw new TokenRevokedError();
  }

  if (row.expiresAt.getTime() <= Date.now()) {
    await prisma.refreshToken.update({
      where: { id: row.id },
      data: { status: RefreshTokenStatus.EXPIRED },
    });
    throw new TokenExpiredError();
  }

  const user = await prisma.user.findUnique({ where: { id: row.userId } });
  if (!user) throw new TokenRevokedError();
  ensureUserActive(user, user.email);

  // `users.status` is only synced at login, so re-read the account's WordPress status
  // here — otherwise a deactivated account keeps refreshing forever. See
  // findWpAccountStatus. Everything the user holds is revoked, not just this token.
  if (user.wpUserId !== null) {
    const wpStatus = await findWpAccountStatus(user.wpUserId);
    if (wpStatus !== 'active') {
      await prisma.user.update({ where: { id: user.id }, data: { status: 0 } });
      await prisma.refreshToken.updateMany({
        where: { userId: user.id, status: RefreshTokenStatus.ACTIVE },
        data: { status: RefreshTokenStatus.REVOKED, revokedAt: new Date() },
      });
      await audit.tokenRevoke({
        userId: user.id,
        timestamp: new Date().toISOString(),
        ip: input.ip,
        refreshTokenId: row.id,
        reason: 'account_inactive',
      });
      throw new InactiveUserError();
    }
  }

  // Rotate: mark old as revoked, issue a new one in the same family.
  const issued = await issueTokensForUser(user, input.ip, input.userAgent, row.familyId);
  // Find the new row we just created (last by family + userId + status active)
  const newRow = await prisma.refreshToken.findFirst({
    where: { userId: user.id, familyId: row.familyId, status: RefreshTokenStatus.ACTIVE },
    orderBy: { issuedAt: 'desc' },
  });
  if (newRow) {
    await prisma.refreshToken.update({
      where: { id: row.id },
      data: { status: RefreshTokenStatus.REVOKED, revokedAt: new Date(), replacedById: newRow.id },
    });
    await prisma.refreshToken.update({
      where: { id: newRow.id },
      data: { parentId: row.id },
    });

    await audit.tokenRefresh({
      userId: user.id,
      timestamp: new Date().toISOString(),
      ip: input.ip,
      oldRefreshTokenId: row.id,
      newRefreshTokenId: newRow.id,
    });

    return { ...issued, rotatedOldId: row.id, rotatedNewId: newRow.id };
  }

  return { ...issued, rotatedOldId: row.id, rotatedNewId: '' };
}

// ─── Logout ──────────────────────────────────────────────────────────────

export interface LogoutInput {
  refreshToken?: string;
  userId?: string;
  ip: string;
  userAgent: string;
}

export async function logout(input: LogoutInput): Promise<void> {
  if (input.refreshToken) {
    const tokenHash = hashToken(input.refreshToken);
    const row = await prisma.refreshToken.findUnique({ where: { tokenHash } });
    if (row && row.status === RefreshTokenStatus.ACTIVE) {
      await prisma.refreshToken.update({
        where: { id: row.id },
        data: { status: RefreshTokenStatus.REVOKED, revokedAt: new Date() },
      });
      await audit.logout(
        {
          userId: row.userId,
          timestamp: new Date().toISOString(),
          ip: input.ip,
          refreshTokenId: row.id,
        },
        { ip: input.ip, userAgent: input.userAgent },
      );
      await audit.tokenRevoke({
        userId: row.userId,
        timestamp: new Date().toISOString(),
        ip: input.ip,
        refreshTokenId: row.id,
        reason: 'logout',
      });
      return;
    }
  }
  if (input.userId) {
    await audit.logout(
      {
        userId: input.userId,
        timestamp: new Date().toISOString(),
        ip: input.ip,
        refreshTokenId: 'n/a',
      },
      { ip: input.ip, userAgent: input.userAgent },
    );
  }
}

// ─── /me ─────────────────────────────────────────────────────────────────

export async function getMeFromAccessToken(accessToken: string) {
  const claims = await verifyAccessToken(accessToken);
  const user = await prisma.user.findUnique({ where: { id: claims.sub } });
  if (!user) throw new TokenRevokedError();
  if (user.status === 0) throw new AccountInactiveError();
  return {
    id: user.id,
    email: user.email,
    username: user.username,
    firstName: user.firstName,
    lastName: user.lastName,
    displayName: user.displayName,
    role: user.role,
    wpUserId: user.wpUserId,
    ...(await scopeClinics(user.role, user.wpUserId)),
    emailVerified: user.emailVerified,
  };
}

// ─── Password reset ──────────────────────────────────────────────────────

const RESET_TTL = parseInt(process.env.RESET_TOKEN_TTL ?? '1800', 10); // 30min

export async function requestPasswordReset(email: string, ip: string, userAgent: string): Promise<{ ok: true }> {
  const normalised = normaliseEmail(email);
  const user = await prisma.user.findUnique({ where: { email: normalised } });
  await audit.passwordResetRequest({
    userId: user?.id ?? null,
    email: normalised,
    timestamp: new Date().toISOString(),
    ip,
  });

  if (!user) return { ok: true }; // no enumeration

  // Invalidate outstanding tokens for the user
  await prisma.passwordResetToken.updateMany({
    where: { userId: user.id, usedAt: null, expiresAt: { gt: new Date() } },
    data: { usedAt: new Date() },
  });

  const raw = randomBytes(32).toString('base64url');
  const tokenHash = createHash('sha256').update(raw).digest('hex');
  await prisma.passwordResetToken.create({
    data: {
      userId: user.id,
      tokenHash,
      expiresAt: new Date(Date.now() + RESET_TTL * 1000),
      ipAddress: ip,
      userAgent,
    },
  });

  return { ok: true };
}

export async function performPasswordReset(input: {
  token: string;
  newPassword: string;
  ip: string;
  userAgent: string;
}): Promise<{ userId: string }> {
  validatePasswordStrength(input.newPassword);

  const tokenHash = createHash('sha256').update(input.token).digest('hex');
  const row = await prisma.passwordResetToken.findUnique({ where: { tokenHash } });
  if (!row) throw new AuthError('invalid_reset_token', 400, 'Invalid or expired token');
  if (row.usedAt) throw new AuthError('invalid_reset_token', 400, 'Token already used');
  if (row.expiresAt.getTime() <= Date.now()) throw new AuthError('invalid_reset_token', 400, 'Token expired');

  const user = await prisma.user.findUnique({ where: { id: row.userId } });
  if (!user || !user.wpUserId) throw new AuthError('invalid_reset_token', 400, 'Invalid or expired token');

  const wpChange = await wpChangePassword(user.wpUserId, input.newPassword);
  if (!wpChange.ok) throw new WpUnavailableError();

  await prisma.$transaction([
    prisma.passwordResetToken.update({ where: { id: row.id }, data: { usedAt: new Date() } }),
    prisma.refreshToken.updateMany({
      where: { userId: user.id, status: RefreshTokenStatus.ACTIVE },
      data: { status: RefreshTokenStatus.REVOKED, revokedAt: new Date() },
    }),
  ]);

  await audit.passwordResetComplete({
    userId: user.id,
    timestamp: new Date().toISOString(),
    ip: input.ip,
  });
  return { userId: user.id };
}

// ─── Change password (authenticated) ────────────────────────────────────

export interface ChangePasswordInput {
  userId: string;
  currentPassword: string;
  newPassword: string;
  ip: string;
  userAgent: string;
}

export async function changePassword(input: ChangePasswordInput): Promise<IssuedTokens> {
  validatePasswordStrength(input.newPassword);
  const user = await prisma.user.findUnique({ where: { id: input.userId } });
  if (!user) throw new InvalidCredentialsError();
  if (!user.wpUserId) throw new WpUnavailableError();

  // Verify current password against WP
  const verify = await wpAuthenticate(user.email, input.currentPassword);
  // A slow or unreachable WordPress is not a wrong current password.
  if (!verify.ok && isWpInfraFailure(verify.error.code)) throw new WpUnavailableError();
  if (!verify.ok || verify.user.wpUserId !== user.wpUserId) {
    throw new InvalidCredentialsError();
  }

  const wpChange = await wpChangePassword(user.wpUserId, input.newPassword);
  if (!wpChange.ok) throw new WpUnavailableError();

  // Invalidate all refresh tokens for the user (FR-006).
  await prisma.refreshToken.updateMany({
    where: { userId: user.id, status: RefreshTokenStatus.ACTIVE },
    data: { status: RefreshTokenStatus.REVOKED, revokedAt: new Date() },
  });
  await forgetDevices(user.wpUserId);
  await audit.passwordChange({
    userId: user.id,
    timestamp: new Date().toISOString(),
    ip: input.ip,
    initiatedBy: 'self',
  });
  return issueTokensForUser(user, input.ip, input.userAgent);
}

// ─── Sync a user from WordPress on demand ───────────────────────────────

/**
 * Resolve an email to a PraktiQU user, creating the row from WordPress if it is missing.
 *
 * A `users` row only appears when someone logs into the app, but WordPress accounts are
 * created by other routes entirely — every guest booking makes one. Those people have a
 * real account and no app row, so anything that looks only at `users` decides they do not
 * exist. On staging that was 789 of 850 users.
 *
 * Returns null only when WordPress does not know the address either.
 */
export async function ensureUserFromWordPress(email: string) {
  const normalised = normaliseEmail(email);

  const existing = await prisma.user.findUnique({ where: { email: normalised } });
  if (existing) return existing;

  const wp = await wpLookupByEmail(normalised);
  if (!wp) return null;

  return prisma.user.upsert(toUserUpsertData(wp));
}

// ─── Reset password (FR-005) ────────────────────────────────────────────

export interface ResetPasswordInput {
  /** The raw token from the emailed link. Only its hash is ever stored. */
  token: string;
  password: string;
  ip: string;
}

/**
 * Complete a forgot-password flow.
 *
 * The token is consumed only after WordPress has accepted the new password. Marking it
 * used first would mean a transient WordPress outage leaves the user holding a link that
 * no longer works, with no way back except requesting another one.
 */
export async function resetPassword(input: ResetPasswordInput): Promise<void> {
  // Cheapest rejection first: the attacker here is guessing tokens, so the limiter is
  // keyed by IP alone — they have no email to key on.
  const key = tupleKey(input.ip, 'reset-password');
  const pre = getRateLimiter().check(key);
  if (pre.kind !== 'allow') throw rateLimitToError(pre);

  validatePasswordStrength(input.password);

  const tokenHash = createHash('sha256').update(input.token).digest('hex');
  const row = await prisma.passwordResetToken.findUnique({ where: { tokenHash } });
  if (!row) {
    getRateLimiter().recordFailure(key);
    throw new AuthError('invalid_token', 400, 'Reset link is not valid');
  }
  if (row.usedAt) {
    throw new AuthError('token_used', 400, 'Reset link has already been used');
  }
  if (row.expiresAt.getTime() <= Date.now()) {
    throw new AuthError('token_expired', 400, 'Reset link has expired');
  }

  const user = await prisma.user.findUnique({ where: { id: row.userId } });
  // No WordPress account means no credential to change — same handling as changePassword.
  if (!user?.wpUserId) throw new WpUnavailableError();

  const wpChange = await wpChangePassword(user.wpUserId, input.password);
  if (!wpChange.ok) throw new WpUnavailableError();

  await prisma.passwordResetToken.update({
    where: { id: row.id },
    data: { usedAt: new Date() },
  });

  // A reset exists to evict whoever else is in the account, from its notifications too.
  await prisma.refreshToken.updateMany({
    where: { userId: user.id, status: RefreshTokenStatus.ACTIVE },
    data: { status: RefreshTokenStatus.REVOKED, revokedAt: new Date() },
  });
  await forgetDevices(user.wpUserId);

  await audit.passwordResetComplete({
    userId: user.id,
    timestamp: new Date().toISOString(),
    ip: input.ip,
  });

  getRateLimiter().recordSuccess(key);
}

// ─── Register (self-service, FR-022) ────────────────────────────────────

export interface RegisterInput {
  email: string;
  password: string;
  firstName: string;
  lastName: string;
  contactNumber?: string;
  ip: string;
  userAgent: string;
}

export interface RegisterResult extends IssuedTokens {
  userId: string;
  user: LoginResult['user'];
}

/**
 * Create a patient account and sign them straight in.
 *
 * The WordPress row is written through the plugin's `/patients` route, not raw SQL:
 * that is what runs `wp_insert_user` (a real password hash, so the account can actually
 * log in) and fires `kc_patient_save` for KiviCare's own bookkeeping. No clinic mapping
 * is created here — the first booking maps the patient to the clinic they book with.
 */
export async function register(input: RegisterInput): Promise<RegisterResult> {
  const email = normaliseEmail(input.email);
  validatePasswordStrength(input.password);

  const key = tupleKey(input.ip, email);
  const pre = getRateLimiter().check(key);
  if (pre.kind !== 'allow') throw rateLimitToError(pre);

  const existing = await prisma.user.findUnique({ where: { email } });
  if (existing) {
    getRateLimiter().recordFailure(key);
    throw new DuplicateEmailError();
  }

  let patient;
  try {
    patient = await createPatient({
      email,
      password: input.password,
      firstName: input.firstName,
      lastName: input.lastName,
      ...(input.contactNumber ? { contactNumber: input.contactNumber } : {}),
    });
  } catch (err) {
    getRateLimiter().recordFailure(key);
    // The plugin answers 409 for any WordPress account on that address, patient or not.
    if (err instanceof WpEndpointError && err.status === 409) throw new DuplicateEmailError();
    throw new WpUnavailableError();
  }

  const wpUserId = BigInt(patient.id);
  const profile = {
    email,
    username: patient.username,
    firstName: patient.firstName,
    lastName: patient.lastName,
    displayName: `${patient.firstName} ${patient.lastName}`.trim() || email,
    role: UserRole.CLIENT,
    wpRole: WP_ROLES.PATIENT,
    status: 1,
  };
  const user = await prisma.user.upsert({
    where: { wpUserId },
    update: profile,
    create: { wpUserId, ...profile },
  });

  await audit.register({
    userId: user.id,
    email,
    ip: input.ip,
    timestamp: new Date().toISOString(),
  });

  const tokens = await issueTokensForUser(user, input.ip, input.userAgent);
  getRateLimiter().recordSuccess(key);

  return {
    userId: user.id,
    user: {
      id: user.id,
      email: user.email,
      username: user.username,
      firstName: user.firstName,
      lastName: user.lastName,
      displayName: user.displayName,
      role: user.role,
      wpUserId: user.wpUserId,
      ...(await scopeClinics(user.role, user.wpUserId)),
    },
    ...tokens,
  };
}

// ─── Role change (admin) ────────────────────────────────────────────────

export interface ChangeRoleInput {
  actorId: string;
  actorRole: UserRole;
  targetUserId: string;
  newRole: UserRole;
  ip: string;
}

export async function changeRole(input: ChangeRoleInput): Promise<{ previousRole: UserRole }> {
  if (input.actorRole !== UserRole.SUPER_ADMIN) {
    throw new AuthError('forbidden', 403, 'Only SUPER_ADMIN can change roles');
  }
  const target = await prisma.user.findUnique({ where: { id: input.targetUserId } });
  if (!target) throw new AuthError('not_found', 404, 'User not found');
  const previousRole = target.role;

  await prisma.user.update({ where: { id: target.id }, data: { role: input.newRole } });

  await audit.roleChange({
    actorId: input.actorId,
    targetUserId: target.id,
    previousRole,
    newRole: input.newRole,
    timestamp: new Date().toISOString(),
    ip: input.ip,
  });

  return { previousRole };
}

// ─── WP sync helpers (used by webhooks) ─────────────────────────────────

export async function syncUserFromWp(wpUserId: bigint): Promise<{ userId: string } | null> {
  const wp = await wpGetUser(wpUserId);
  if (!wp) return null;
  const upsert = toUserUpsertData(wp);
  const user = await prisma.user.upsert({
    where: { wpUserId: wp.wpUserId },
    update: upsert.update,
    create: upsert.create,
  });
  return { userId: user.id };
}

export async function findUserByEmail(email: string) {
  return prisma.user.findUnique({ where: { email: normaliseEmail(email) } });
}

export async function revokeAllRefreshTokens(userId: string, reason: 'password_change' | 'webhook' | 'admin' = 'admin'): Promise<number> {
  const result = await prisma.refreshToken.updateMany({
    where: { userId, status: RefreshTokenStatus.ACTIVE },
    data: { status: RefreshTokenStatus.REVOKED, revokedAt: new Date() },
  });
  if (result.count > 0) {
    await audit.tokenRevoke({
      userId,
      timestamp: new Date().toISOString(),
      ip: '0.0.0.0',
      refreshTokenId: 'all',
      reason,
    });
  }
  return result.count;
}

export async function markUserInactive(userId: string): Promise<void> {
  await prisma.user.update({ where: { id: userId }, data: { status: 0 } });
}

export async function markUserDeleted(userId: string): Promise<void> {
  await prisma.user.update({ where: { id: userId }, data: { status: 0 } });
  await revokeAllRefreshTokens(userId, 'webhook');
}

// ─── Map rate-limit verdict → AuthError ──────────────────────────────────

/**
 * Translate a WP auth failure into the audited reason.
 *
 * This used to collapse everything except `blocked` into `invalid_credentials`,
 * which made a WordPress outage indistinguishable from a mistyped password in
 * the audit log — the one place that distinction has to survive.
 */
function wpErrorToAuditReason(code: WpAuthError['code']): LoginFailureMeta['reason'] {
  switch (code) {
    case 'blocked':
      return 'locked';
    case 'inactive':
      return 'inactive';
    case 'network_error':
      return 'network_error';
    case 'timeout':
      return 'wp_timeout';
    case 'service_unavailable':
      return 'service_unavailable';
    case 'invalid_credentials':
      return 'invalid_credentials';
  }
}

/** Failures on WordPress's side, as opposed to an answer about the account. */
function isWpInfraFailure(code: WpAuthError['code']): boolean {
  return code === 'network_error' || code === 'timeout' || code === 'service_unavailable';
}

function rateLimitToError(v: RateLimitVerdict): AuthError {
  if (v.kind === 'lockout') return new RateLimitedError(v.retryAfterMs);
  if (v.kind === 'progressive_delay') return new RateLimitedError(v.delayMs);
  return new RateLimitedError(0);
}

// ─── Re-exports for convenience ──────────────────────────────────────────

export { getClientIp, normaliseEmail, JWT_CONFIG, AccessTokenClaims, Prisma, WebhookEventName, WpAuthSuccess };
