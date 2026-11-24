import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';

export const SESSION_COOKIE_NAME = 'simp_md_session';
export const SESSION_TTL_SECONDS = 30 * 24 * 60 * 60; // 30 dagar
export const LOGIN_MAX_FAILED_ATTEMPTS = 5;
export const LOGIN_RATE_WINDOW_MS = 15 * 60 * 1000; // 15 minuter

const BCRYPT_HASH_PATTERN = /^\$2[aby]\$\d{2}\$.{53}$/;

export interface AuthConfig {
  username: string;
  passwordHash: string;
  sessionSecret: string;
  cookieSecure: boolean;
}

export interface RawAuthConfig {
  username?: string;
  passwordHash?: string;
  sessionSecret?: string;
  cookieSecure?: boolean;
}

/**
 * Fail-closed validation of authentication configuration.
 * Throws a clear error if any required setting is missing or malformed.
 */
export function validateAuthConfig(raw: RawAuthConfig): AuthConfig {
  const username = raw.username?.trim() ?? '';
  const passwordHash = raw.passwordHash?.trim() ?? '';
  const sessionSecret = raw.sessionSecret?.trim() ?? '';
  const cookieSecure = raw.cookieSecure ?? true;

  const missing: string[] = [];
  if (!username) missing.push('AUTH_USERNAME');
  if (!passwordHash) missing.push('AUTH_PASSWORD_HASH');
  if (!sessionSecret) missing.push('SESSION_SECRET');

  if (missing.length > 0) {
    throw new Error(
      `Saknad autentiseringskonfiguration (${missing.join(', ')}). Applikationen startar inte utan fullständig inloggningskonfiguration (fail-closed).`,
    );
  }

  if (!BCRYPT_HASH_PATTERN.test(passwordHash)) {
    throw new Error(
      'AUTH_PASSWORD_HASH har ett ogiltigt bcrypt-format. Generera en hash med: node server/dist/hash-password.js (eller npm run hash-password).',
    );
  }

  if (sessionSecret.length < 32) {
    throw new Error(
      'SESSION_SECRET måste vara minst 32 tecken lång. Generera en säker hemlighet med t.ex.: openssl rand -hex 32',
    );
  }

  return {
    username,
    passwordHash,
    sessionSecret,
    cookieSecure,
  };
}

function constantTimeEqualStrings(a: string, b: string): boolean {
  const aHash = crypto.createHash('sha256').update(a).digest();
  const bHash = crypto.createHash('sha256').update(b).digest();
  return crypto.timingSafeEqual(aHash, bHash);
}

function computePasswordFingerprint(passwordHash: string): string {
  return crypto.createHash('sha256').update(passwordHash).digest('hex').slice(0, 16);
}

export async function verifyCredentials(
  inputUsername: string,
  inputPassword: string,
  config: AuthConfig,
): Promise<boolean> {
  const usernameOk = constantTimeEqualStrings(inputUsername, config.username);
  // Always run bcrypt.compare even if username mismatches to avoid timing leaks
  const passwordOk = await bcrypt.compare(inputPassword, config.passwordHash);
  return usernameOk && passwordOk;
}

export function createSessionPayload(config: AuthConfig, nowMs = Date.now()): string {
  const payload = {
    u: config.username,
    p: computePasswordFingerprint(config.passwordHash),
    e: nowMs + SESSION_TTL_SECONDS * 1000,
  };
  return Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
}

export function verifySessionPayload(
  encoded: string,
  config: AuthConfig,
  nowMs = Date.now(),
): { username: string; expiresAt: number } | null {
  try {
    const raw = Buffer.from(encoded, 'base64url').toString('utf8');
    const parsed = JSON.parse(raw) as { u?: unknown; p?: unknown; e?: unknown };
    if (
      typeof parsed.u !== 'string' ||
      typeof parsed.p !== 'string' ||
      typeof parsed.e !== 'number'
    ) {
      return null;
    }

    const expectedFingerprint = computePasswordFingerprint(config.passwordHash);
    if (!constantTimeEqualStrings(parsed.u, config.username)) return null;
    if (!constantTimeEqualStrings(parsed.p, expectedFingerprint)) return null;
    if (parsed.e <= nowMs) return null;

    return { username: parsed.u, expiresAt: parsed.e };
  } catch {
    return null;
  }
}

export interface RateLimitCheck {
  allowed: boolean;
  retryAfterSeconds: number;
}

export class LoginRateLimiter {
  private readonly maxFailedAttempts: number;
  private readonly windowMs: number;
  private readonly attemptsByIp = new Map<string, number[]>();
  private lastGlobalSweepMs = 0;

  constructor(
    maxFailedAttempts = LOGIN_MAX_FAILED_ATTEMPTS,
    windowMs = LOGIN_RATE_WINDOW_MS,
  ) {
    this.maxFailedAttempts = maxFailedAttempts;
    this.windowMs = windowMs;
  }

  private pruneIp(ip: string, nowMs: number): number[] {
    const cutoff = nowMs - this.windowMs;
    const existing = this.attemptsByIp.get(ip);
    if (!existing) return [];
    const active = existing.filter((ts) => ts > cutoff);
    if (active.length === 0) {
      this.attemptsByIp.delete(ip);
    } else if (active.length !== existing.length) {
      this.attemptsByIp.set(ip, active);
    }
    return active;
  }

  private maybeSweep(nowMs: number): void {
    if (nowMs - this.lastGlobalSweepMs < this.windowMs && this.attemptsByIp.size < 1000) {
      return;
    }
    this.lastGlobalSweepMs = nowMs;
    const cutoff = nowMs - this.windowMs;
    for (const [ip, timestamps] of this.attemptsByIp) {
      const active = timestamps.filter((ts) => ts > cutoff);
      if (active.length === 0) {
        this.attemptsByIp.delete(ip);
      } else {
        this.attemptsByIp.set(ip, active);
      }
    }
  }

  check(ip: string, nowMs = Date.now()): RateLimitCheck {
    this.maybeSweep(nowMs);
    const active = this.pruneIp(ip, nowMs);
    if (active.length >= this.maxFailedAttempts) {
      const oldest = active[0];
      const retryAfterMs = Math.max(1000, oldest + this.windowMs - nowMs);
      return {
        allowed: false,
        retryAfterSeconds: Math.ceil(retryAfterMs / 1000),
      };
    }
    return { allowed: true, retryAfterSeconds: 0 };
  }

  recordFailure(ip: string, nowMs = Date.now()): void {
    const active = this.pruneIp(ip, nowMs);
    active.push(nowMs);
    this.attemptsByIp.set(ip, active);
  }

  reset(ip: string): void {
    this.attemptsByIp.delete(ip);
  }
}
