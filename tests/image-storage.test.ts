import { describe, expect, it } from 'vitest';
import {
  detectSafeImageType,
  readProductImage,
  saveProductImageBase64,
} from '../src/server/image-storage.ts';

describe('Product image upload validation and path confinement', () => {
  it('accepts valid PNG, JPEG, and WebP magic bytes', () => {
    const pngHeader = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
    const jpgHeader = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1]);
    const webpHeader = Buffer.from([
      0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50,
    ]);

    expect(detectSafeImageType(pngHeader)).toEqual({ ext: 'png', mime: 'image/png' });
    expect(detectSafeImageType(jpgHeader)).toEqual({ ext: 'jpg', mime: 'image/jpeg' });
    expect(detectSafeImageType(webpHeader)).toEqual({ ext: 'webp', mime: 'image/webp' });
  });

  it('rejects SVG, HTML scripts, and plain text masquerading as images', async () => {
    const svgBuffer = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
    expect(detectSafeImageType(svgBuffer)).toBeNull();

    const fakeDataUrl = `data:image/png;base64,${svgBuffer.toString('base64')}`;
    await expect(saveProductImageBase64(fakeDataUrl)).rejects.toThrow(/Unsupported image format/);
  });

  it('blocks path traversal attempts when reading uploaded product images', async () => {
    expect(await readProductImage('../../package.json')).toBeNull();
    expect(await readProductImage('../server.ts')).toBeNull();
    expect(await readProductImage('not-a-valid-uuid.png')).toBeNull();
  });
});
