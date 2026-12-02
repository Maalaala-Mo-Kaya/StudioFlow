/**
 * Small copies of camera shots for the Photo Floor gallery (pb_hooks/studio_shoot_review.js,
 * "Previews"): at most PREVIEW_LONG_SIDE px on the long side, JPEG. A full-size camera JPEG takes
 * about 100 MB of memory once opened; its preview about 8 MB, and ~300 KB on the Wi-Fi.
 * Works in the page and in a worker (OffscreenCanvas, no DOM): Auto-send makes the preview right
 * after sending a shot; the gallery makes one after it had to download a shot in full.
 */
export const PREVIEW_LONG_SIDE = 1600;
/** A photo this small is shown as it is (it is already a preview, or a small file). */
export const PREVIEW_ABOVE_BYTES = 1_200_000;
const QUALITY = 0.82;

/** A preview of a photo, or null when it can't be made here (not decodable, no OffscreenCanvas). */
export async function makePreview(photo: Blob, longSide = PREVIEW_LONG_SIDE): Promise<Blob | null> {
  if (typeof createImageBitmap !== 'function' || typeof OffscreenCanvas !== 'function') return null;
  let bitmap: ImageBitmap | null = null;
  try {
    bitmap = await createImageBitmap(photo, { imageOrientation: 'from-image' });
    const scale = Math.min(1, longSide / Math.max(bitmap.width, bitmap.height));
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = new OffscreenCanvas(width, height);
    const context = canvas.getContext('2d');
    if (!context) return null;
    context.imageSmoothingQuality = 'high';
    context.drawImage(bitmap, 0, 0, width, height);
    bitmap.close();
    bitmap = null;
    return await canvas.convertToBlob({ type: 'image/jpeg', quality: QUALITY });
  } catch {
    return null;
  } finally {
    bitmap?.close();
  }
}

/** Saves a shot's preview on the server (best effort: a failure only means the next look makes it again). */
export async function uploadPreview(apiBase: string, token: string, registrationId: string, name: string, preview: Blob,
  deleted = false): Promise<boolean> {
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), 20_000);
  try {
    const query = new URLSearchParams({ name, ...(deleted ? { deleted: '1' } : {}) });
    const response = await fetch(`${apiBase}/shoot-preview/${encodeURIComponent(registrationId)}?${query}`, {
      method: 'POST', body: preview, signal: abort.signal,
      headers: { Authorization: token, 'Content-Type': 'image/jpeg' },
    });
    return response.ok;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}
