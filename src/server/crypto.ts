import { createHash, randomBytes, scrypt, timingSafeEqual } from 'crypto';

const SCRYPT_KEYLEN = 64;
const SCRYPT_PARAMS = { N: 16384, r: 8, p: 1 } as const;

export const SESSION_TOKEN_PREFIX = 'rf_sess_';
export const RESET_TOKEN_PREFIX = 'RF-RST-';

function deriveScrypt(password: string, saltHex: string): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password, saltHex, SCRYPT_KEYLEN, SCRYPT_PARAMS, (err, derivedKey) => {
      if (err) {
        reject(err);
        return;
      }
      resolve(derivedKey);
    });
  });
}

/**
 * Hashes a user password with a fresh per-user 16-byte random salt using Node scrypt.
 */
export async function hashPassword(password: string): Promise<string> {
  const saltHex = randomBytes(16).toString('hex');
  const derived = await deriveScrypt(password, saltHex);
  return `scrypt$${saltHex}$${derived.toString('hex')}`;
}

/**
 * Verifies a plaintext password against a stored scrypt hash using timing-safe comparison.
 */
export async function verifyPassword(password: string, storedHash: string): Promise<boolean> {
  const parts = storedHash.split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') {
    return false;
  }
  const [, saltHex, hashHex] = parts;
  if (!saltHex || !hashHex) {
    return false;
  }
  try {
    const expected = Buffer.from(hashHex, 'hex');
    const derived = await deriveScrypt(password, saltHex);
    if (expected.length !== derived.length) {
      return false;
    }
    return timingSafeEqual(expected, derived);
  } catch {
    return false;
  }
}

export function hashOpaqueToken(rawToken: string): string {
  return createHash('sha256').update(rawToken, 'utf8').digest('hex');
}

export function generateSessionToken(): { rawToken: string; tokenHash: string } {
  const rawToken = `${SESSION_TOKEN_PREFIX}${randomBytes(32).toString('base64url')}`;
  return {
    rawToken,
    tokenHash: hashOpaqueToken(rawToken),
  };
}

export function generateResetToken(): { rawToken: string; tokenHash: string } {
  const rawToken = `${RESET_TOKEN_PREFIX}${randomBytes(16).toString('hex').toUpperCase()}`;
  return {
    rawToken,
    tokenHash: hashOpaqueToken(rawToken),
  };
}

export function generateStaffUid(): string {
  return `staff_${randomBytes(12).toString('hex')}`;
}

export function getSessionTtlMs(): number {
  const envMinutes = Number(process.env.SESSION_TTL_MINUTES);
  if (Number.isFinite(envMinutes) && envMinutes >= 5 && envMinutes <= 1440) {
    return Math.trunc(envMinutes) * 60 * 1000;
  }
  return 8 * 60 * 60 * 1000; // 8 hours default
}

export function getResetTokenTtlMs(): number {
  return 30 * 60 * 1000; // 30 minutes
}
