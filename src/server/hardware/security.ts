import type { FastifyReply, FastifyRequest } from 'fastify';

export const TRUSTED_HARDWARE_CLIENTS = new Set([
  'retailflow-web',
  'retailflow-tauri-desktop',
]);

function normalizeHost(raw: string | undefined): string {
  if (!raw) return '';
  return raw.split(',')[0].trim().toLowerCase();
}

function isOriginTrustedForRequest(originHeader: string, request: FastifyRequest): boolean {
  let parsedOrigin: URL;
  try {
    parsedOrigin = new URL(originHeader);
  } catch {
    return false;
  }

  if (parsedOrigin.protocol !== 'http:' && parsedOrigin.protocol !== 'https:') {
    // Allow Tauri desktop WebView origins (`tauri://localhost` or `https://tauri.localhost`)
    if (parsedOrigin.protocol === 'tauri:' && parsedOrigin.hostname === 'localhost') {
      return true;
    }
    return false;
  }

  if (parsedOrigin.hostname === 'tauri.localhost') {
    return true;
  }

  const forwardedHost = normalizeHost(
    typeof request.headers['x-forwarded-host'] === 'string'
      ? request.headers['x-forwarded-host']
      : undefined
  );
  const directHost = normalizeHost(
    typeof request.headers.host === 'string' ? request.headers.host : undefined
  );

  const originHost = parsedOrigin.host.toLowerCase();
  if (forwardedHost && originHost === forwardedHost) {
    return true;
  }
  if (directHost && originHost === directHost) {
    return true;
  }

  const configuredAppUrl = process.env.APP_URL?.trim();
  if (configuredAppUrl) {
    try {
      const appOrigin = new URL(configuredAppUrl).origin.toLowerCase();
      if (parsedOrigin.origin.toLowerCase() === appOrigin) {
        return true;
      }
    } catch {
      // Ignore malformed APP_URL
    }
  }

  return false;
}

/**
 * Restricts local/server hardware APIs strictly to authenticated, trusted RetailFlow clients.
 *
 * Defenses enforced:
 * 1. Requires explicit custom application header `X-RetailFlow-Client` (`retailflow-web` or
 *    `retailflow-tauri-desktop`) — prevents blind cross-site or raw LAN probes from invoking
 *    receipt printers or cash drawers.
 * 2. When an `Origin` header is present, verifies it matches the application's own host or
 *    configured `APP_URL` / Tauri desktop origin — never allows wildcard cross-origin calls.
 * 3. Always paired with `requireAuth` and `requirePermission(...)` on every `/api/hardware/*` route.
 */
export async function requireTrustedHardwareClient(
  request: FastifyRequest,
  reply: FastifyReply
): Promise<void> {
  const clientHeader = request.headers['x-retailflow-client'];
  const normalizedClient =
    typeof clientHeader === 'string' ? clientHeader.trim().toLowerCase() : '';

  if (!TRUSTED_HARDWARE_CLIENTS.has(normalizedClient)) {
    return reply.code(403).send({
      error:
        'Hardware API access is restricted to trusted RetailFlow application clients (missing or invalid X-RetailFlow-Client header).',
      code: 'UNTRUSTED_HARDWARE_CLIENT',
    });
  }

  const originHeader = request.headers.origin;
  if (typeof originHeader === 'string' && originHeader.trim().length > 0) {
    if (!isOriginTrustedForRequest(originHeader.trim(), request)) {
      return reply.code(403).send({
        error: 'Cross-origin access to local POS hardware APIs is blocked.',
        code: 'UNTRUSTED_HARDWARE_ORIGIN',
      });
    }
  }
}
