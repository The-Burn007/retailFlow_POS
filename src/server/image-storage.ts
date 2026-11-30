import crypto from 'crypto';
import fs from 'fs/promises';
import path from 'path';

const MAX_IMAGE_BYTES = 2 * 1024 * 1024; // 2 MB strict upload cap
const UPLOADS_ROOT = path.resolve(process.cwd(), 'uploads', 'products');
const SAFE_FILENAME_RE = /^[a-f0-9-]{36}\.(png|jpg|webp)$/;

type DetectedImageType = { ext: 'png' | 'jpg' | 'webp'; mime: string };

/**
 * Inspects binary magic bytes to ensure only genuine raster images (PNG/JPEG/WebP)
 * are accepted — blocks SVG/HTML/script payloads even with forged Content-Type headers.
 */
export function detectSafeImageType(buffer: Buffer): DetectedImageType | null {
  if (buffer.length < 12) return null;

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a
  ) {
    return { ext: 'png', mime: 'image/png' };
  }

  // JPEG: FF D8 FF
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return { ext: 'jpg', mime: 'image/jpeg' };
  }

  // WebP: RIFF....WEBP
  if (
    buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buffer.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return { ext: 'webp', mime: 'image/webp' };
  }

  return null;
}

export async function saveProductImageBase64(dataUrlOrBase64: string): Promise<{
  filename: string;
  imageUrl: string;
  mimeType: string;
  sizeBytes: number;
}> {
  const stripped = dataUrlOrBase64.includes(',')
    ? dataUrlOrBase64.slice(dataUrlOrBase64.indexOf(',') + 1)
    : dataUrlOrBase64;

  const cleaned = stripped.replace(/\s+/g, '');
  if (!cleaned || cleaned.length > Math.ceil((MAX_IMAGE_BYTES * 4) / 3) + 16) {
    throw new Error('Image exceeds the 2 MB maximum upload size.');
  }

  const buffer = Buffer.from(cleaned, 'base64');
  if (buffer.length === 0 || buffer.length > MAX_IMAGE_BYTES) {
    throw new Error('Image exceeds the 2 MB maximum upload size.');
  }

  const detected = detectSafeImageType(buffer);
  if (!detected) {
    throw new Error('Unsupported image format. Only PNG, JPEG, and WebP images are permitted.');
  }

  await fs.mkdir(UPLOADS_ROOT, { recursive: true });
  const filename = `${crypto.randomUUID()}.${detected.ext}`;
  const targetPath = path.resolve(UPLOADS_ROOT, filename);
  if (!targetPath.startsWith(UPLOADS_ROOT + path.sep)) {
    throw new Error('Invalid image storage path.');
  }

  await fs.writeFile(targetPath, buffer);

  return {
    filename,
    imageUrl: `/api/uploads/product-images/${filename}`,
    mimeType: detected.mime,
    sizeBytes: buffer.length,
  };
}

export async function readProductImage(filename: string): Promise<{
  buffer: Buffer;
  mimeType: string;
} | null> {
  if (!SAFE_FILENAME_RE.test(filename)) {
    return null;
  }

  const resolved = path.resolve(UPLOADS_ROOT, filename);
  if (!resolved.startsWith(UPLOADS_ROOT + path.sep)) {
    return null;
  }

  try {
    const buffer = await fs.readFile(resolved);
    const detected = detectSafeImageType(buffer);
    if (!detected) return null;
    return { buffer, mimeType: detected.mime };
  } catch {
    return null;
  }
}
