import type { DeviceIdentityRecord, OfflineCashSaleRecord } from '../../shared/types.ts';

/**
 * Keys that MUST NEVER be persisted in IndexedDB, SQLite, localStorage, or sync payloads.
 * Enforces the security rule against storing bank credentials, PANs, passwords, or auth tokens locally.
 */
const FORBIDDEN_SECRET_KEYS = new Set([
  'password',
  'passwordhash',
  'temporarypassword',
  'currentpassword',
  'newpassword',
  'secret',
  'clientsecret',
  'merchantsecret',
  'terminalsecret',
  'banksecret',
  'bankapikey',
  'bankcredentials',
  'apikey',
  'providerapikey',
  'providersecret',
  'privatekey',
  'accesstoken',
  'refreshtoken',
  'bearertoken',
  'sessiontoken',
  'idtoken',
  'authorization',
  'cardnumber',
  'pan',
  'cvv',
  'cvc',
  'pin',
  'trackdata',
]);

function normalizeKey(key: string): string {
  return key.toLowerCase().replace(/[_-\s]/g, '');
}

export function isForbiddenLocalKey(key: string): boolean {
  const norm = normalizeKey(key);
  if (FORBIDDEN_SECRET_KEYS.has(norm)) return true;
  if (norm.includes('bankcredential') || norm.includes('merchantsecret')) return true;
  if (norm.includes('apikey') && !norm.includes('idempotency')) return true;
  return false;
}

/**
 * Deeply strips any forbidden credential/token/PAN fields before persisting to local storage
 * (IndexedDB or SQLite). Returns a safe cloned copy without mutating the caller's object.
 */
export function sanitizeForLocalStorage<T>(value: T): T {
  if (value === null || value === undefined) return value;
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeForLocalStorage(item)) as unknown as T;
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
      if (isForbiddenLocalKey(key)) {
        continue;
      }
      out[key] = sanitizeForLocalStorage(val);
    }
    return out as T;
  }
  return value;
}

/**
 * Returns any forbidden secret keys found anywhere inside a nested payload.
 */
export function detectForbiddenSecretKeys(value: unknown, prefix = ''): string[] {
  const found: string[] = [];
  if (!value || typeof value !== 'object') return found;
  if (Array.isArray(value)) {
    value.forEach((item, idx) => {
      found.push(...detectForbiddenSecretKeys(item, `${prefix}[${idx}]`));
    });
    return found;
  }
  for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
    const path = prefix ? `${prefix}.${key}` : key;
    if (isForbiddenLocalKey(key)) {
      found.push(path);
    } else if (val && typeof val === 'object') {
      found.push(...detectForbiddenSecretKeys(val, path));
    }
  }
  return found;
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function randomHex(byteLength: number): string {
  const buf = new Uint8Array(byteLength);
  if (typeof globalThis.crypto !== 'undefined' && typeof globalThis.crypto.getRandomValues === 'function') {
    globalThis.crypto.getRandomValues(buf);
  } else {
    for (let i = 0; i < byteLength; i += 1) {
      buf[i] = Math.floor(Math.random() * 256);
    }
  }
  return bytesToHex(buf);
}

/**
 * Computes a SHA-256 hex digest using Web Crypto where available, with a deterministic
 * fallback hash in constrained test environments without SubtleCrypto.
 */
export async function sha256Hex(input: string): Promise<string> {
  const encoder = new TextEncoder();
  const data = encoder.encode(input);
  if (
    typeof globalThis.crypto !== 'undefined' &&
    globalThis.crypto.subtle &&
    typeof globalThis.crypto.subtle.digest === 'function'
  ) {
    const digest = await globalThis.crypto.subtle.digest('SHA-256', data);
    return bytesToHex(new Uint8Array(digest));
  }

  // Deterministic 64-bit FNV-1a fallback (non-cryptographic; only used if SubtleCrypto is absent)
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < data.length; i += 1) {
    h1 ^= data[i];
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= data[i] + i;
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  return `${(h1 >>> 0).toString(16).padStart(8, '0')}${(h2 >>> 0).toString(16).padStart(8, '0')}`;
}

/**
 * Generates a persistent, non-secret cryptographic workstation device identity.
 * Used to tag offline transactions and sync operations (`X-RetailFlow-Device-Id`).
 */
export async function createDeviceIdentity(
  platform: 'web' | 'desktop_sqlite',
  label?: string
): Promise<DeviceIdentityRecord> {
  const prefix = platform === 'desktop_sqlite' ? 'rf_desk' : 'rf_web';
  const rawToken = randomHex(12);
  const deviceId = `${prefix}_${rawToken}`;
  const createdAt = new Date().toISOString();
  const fingerprint = (await sha256Hex(`${deviceId}:${platform}:${createdAt}`)).slice(0, 32);

  return {
    deviceId,
    fingerprint,
    platform,
    label: label?.trim() || (platform === 'desktop_sqlite' ? 'Desktop POS SQLite' : 'Web POS Terminal'),
    createdAt,
    lastVerifiedAt: createdAt,
  };
}

/**
 * Computes a tamper-evident integrity seal over the immutable financial fields of an
 * offline cash sale record bound to the local device fingerprint.
 */
function canonicalizeJsonValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonicalizeJsonValue);
  }
  if (value !== null && typeof value === 'object') {
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      const val = (value as Record<string, unknown>)[key];
      if (val !== undefined) {
        sorted[key] = canonicalizeJsonValue(val);
      }
    }
    return sorted;
  }
  return value;
}

export async function computeOfflineSaleIntegritySeal(
  sale: Pick<
    OfflineCashSaleRecord,
    | 'clientSaleUuid'
    | 'operationId'
    | 'localReceiptRef'
    | 'deviceId'
    | 'totalCents'
    | 'cashTenderedCents'
    | 'changeDueCents'
    | 'occurredAt'
    | 'items'
    | 'taxConfigVersion'
    | 'taxSnapshot'
  >,
  deviceFingerprint: string
): Promise<string> {
  const payload: Record<string, unknown> = {
    clientSaleUuid: sale.clientSaleUuid,
    operationId: sale.operationId,
    localReceiptRef: sale.localReceiptRef,
    deviceId: sale.deviceId,
    totalCents: sale.totalCents,
    cashTenderedCents: sale.cashTenderedCents,
    changeDueCents: sale.changeDueCents,
    occurredAt: sale.occurredAt,
    items: sale.items.map((i) => ({
      productId: i.productId,
      sku: i.sku,
      quantity: i.quantity,
      unitPriceCents: i.unitPriceCents,
      lineTotalCents: i.lineTotalCents,
    })),
    fp: deviceFingerprint,
  };
  if (sale.taxConfigVersion !== undefined && sale.taxConfigVersion !== null) {
    payload.taxConfigVersion = sale.taxConfigVersion;
  }
  if (sale.taxSnapshot !== undefined && sale.taxSnapshot !== null) {
    payload.taxSnapshot = canonicalizeJsonValue(sale.taxSnapshot);
  }

  const canonical = JSON.stringify(payload);
  const digest = await sha256Hex(canonical);
  return `seal_v1_${digest.slice(0, 32)}`;
}

export async function verifyOfflineSaleIntegritySeal(
  sale: OfflineCashSaleRecord,
  deviceFingerprint: string
): Promise<boolean> {
  if (!sale.integritySeal) return false;
  const expected = await computeOfflineSaleIntegritySeal(sale, deviceFingerprint);
  return expected === sale.integritySeal;
}
