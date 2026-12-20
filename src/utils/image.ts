import type { ChatAttachment } from '../types';

const MAX_DIMENSION = 1024;
const JPEG_QUALITY = 0.78;
const MAX_OUTPUT_BYTES = 1_500_000;

function createAttachmentId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `img-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

/**
 * Loads a gallery/clipboard File, downscales it cleanly so uploads & vision
 * inference stay fast, and returns a ChatAttachment with base64 + data URL.
 */
export async function processImageFile(file: File): Promise<ChatAttachment> {
  if (!file.type.startsWith('image/')) {
    throw new Error('Please choose a valid image file.');
  }

  const rawDataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ''));
    reader.onerror = () => reject(new Error('Could not read that image file.'));
    reader.readAsDataURL(file);
  });

  // Load into an HTMLImageElement so we can resize/compress for fast uploads
  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error('Could not decode that image.'));
    image.src = rawDataUrl;
  });

  const { width, height } = img;
  const scale = Math.min(1, MAX_DIMENSION / Math.max(width || 1, height || 1));
  const targetW = Math.max(1, Math.round(width * scale));
  const targetH = Math.max(1, Math.round(height * scale));

  // Keep small PNG/WEBP/GIF as-is if already compact
  const isSmallOriginal =
    scale === 1 && file.size <= 350_000 && ['image/jpeg', 'image/png', 'image/webp'].includes(file.type);

  if (isSmallOriginal) {
    const base64 = rawDataUrl.split(',')[1] ?? '';
    return {
      id: createAttachmentId(),
      name: file.name || 'photo',
      mimeType: file.type,
      data: base64,
      previewUrl: rawDataUrl,
    };
  }

  const canvas = document.createElement('canvas');
  canvas.width = targetW;
  canvas.height = targetH;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    const base64 = rawDataUrl.split(',')[1] ?? '';
    return {
      id: createAttachmentId(),
      name: file.name || 'photo',
      mimeType: file.type || 'image/jpeg',
      data: base64,
      previewUrl: rawDataUrl,
    };
  }

  ctx.drawImage(img, 0, 0, targetW, targetH);

  let outputMime = file.type === 'image/png' ? 'image/png' : 'image/jpeg';
  let dataUrl = canvas.toDataURL(outputMime, JPEG_QUALITY);

  // If PNG is still large, convert to JPEG for fast transfer & storage
  if (outputMime === 'image/png' && dataUrl.length > MAX_OUTPUT_BYTES) {
    outputMime = 'image/jpeg';
    dataUrl = canvas.toDataURL(outputMime, JPEG_QUALITY);
  }

  const base64 = dataUrl.split(',')[1] ?? '';
  return {
    id: createAttachmentId(),
    name: file.name || 'photo.jpg',
    mimeType: outputMime,
    data: base64,
    previewUrl: dataUrl,
  };
}
