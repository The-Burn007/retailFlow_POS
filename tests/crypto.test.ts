import { describe, expect, it } from 'vitest';
import {
  generateResetToken,
  generateSessionToken,
  hashOpaqueToken,
  hashPassword,
  verifyPassword,
} from '../src/server/crypto.ts';
import { AuthRateLimiter } from '../src/server/rate-limit.ts';

describe('server crypto utilities', () => {
  it('hashes passwords with unique per-password salts and verifies with timing-safe equality', async () => {
    const hashA = await hashPassword('RetailFlow2026!');
    const hashB = await hashPassword('RetailFlow2026!');

    expect(hashA).toMatch(/^scrypt\$[a-f0-9]+\$[a-f0-9]+$/);
    expect(hashA).not.toBe(hashB);

    await expect(verifyPassword('RetailFlow2026!', hashA)).resolves.toBe(true);
    await expect(verifyPassword('RetailFlow2026!', hashB)).resolves.toBe(true);
    await expect(verifyPassword('WrongPassword99', hashA)).resolves.toBe(false);
    await expect(verifyPassword('RetailFlow2026!', 'malformed-hash')).resolves.toBe(false);
  });

  it('generates prefixed opaque session and reset tokens whose SHA-256 hashes match deterministically', () => {
    const session = generateSessionToken();
    expect(session.rawToken.startsWith('rf_sess_')).toBe(true);
    expect(hashOpaqueToken(session.rawToken)).toBe(session.tokenHash);
    expect(session.tokenHash).toHaveLength(64);

    const reset = generateResetToken();
    expect(reset.rawToken.startsWith('RF-RST-')).toBe(true);
    expect(hashOpaqueToken(reset.rawToken)).toBe(reset.tokenHash);
  });
});

describe('AuthRateLimiter', () => {
  it('enforces max attempts within the window and resets cleanly', () => {
    const limiter = new AuthRateLimiter(3, 60_000);
    const now = 1_000_000;

    expect(limiter.checkAndConsume('login:127.0.0.1:a@shop.es', now).allowed).toBe(true);
    expect(limiter.checkAndConsume('login:127.0.0.1:a@shop.es', now + 10).allowed).toBe(true);
    expect(limiter.checkAndConsume('login:127.0.0.1:a@shop.es', now + 20).allowed).toBe(true);

    const blocked = limiter.checkAndConsume('login:127.0.0.1:a@shop.es', now + 30);
    expect(blocked.allowed).toBe(false);
    expect(blocked.retryAfterSec).toBeGreaterThan(0);

    limiter.reset('login:127.0.0.1:a@shop.es');
    expect(limiter.checkAndConsume('login:127.0.0.1:a@shop.es', now + 40).allowed).toBe(true);
  });
});
