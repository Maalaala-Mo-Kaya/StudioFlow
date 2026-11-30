// Reads the text of a receipt photo in the browser, offline: the same OCR engine and English model
// as the catalog import (served from /ocr/, scripts/copy-ocr-assets.cjs). Loaded only when used.
import { parseReceiptText, type ReceiptGuess } from './receiptParser';

/** Receipts are dark print on light paper: grayscale, stretched contrast, about 2000 px tall. */
function prepare(bitmap: ImageBitmap) {
  const scale = Math.min(2.5, 2000 / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return canvas;
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  const image = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const { data } = image;
  let low = 255, high = 0;
  for (let i = 0; i < data.length; i += 4) {
    const gray = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
    data[i] = gray;
    if (gray < low) low = gray;
    if (gray > high) high = gray;
  }
  const range = Math.max(1, high - low);
  for (let i = 0; i < data.length; i += 4) {
    const value = ((data[i] - low) / range) * 255;
    data[i] = data[i + 1] = data[i + 2] = value;
  }
  ctx.putImageData(image, 0, 0);
  return canvas;
}

/** OCR the photo and guess its total, date, store and number. `onProgress` gets 0..1. */
export async function readReceipt(file: File, today: string, onProgress: (progress: number) => void): Promise<ReceiptGuess & { text: string }> {
  const bitmap = await createImageBitmap(file);
  const canvas = prepare(bitmap);
  bitmap.close();
  const { createWorker, PSM } = await import('tesseract.js');
  const base = new URL('ocr/', document.baseURI).href;
  const worker = await createWorker('eng', 1, {
    workerPath: `${base}worker.min.js`,
    corePath: base,
    langPath: base.replace(/\/$/, ''),
    gzip: false,
    logger: (message) => { if (message.status === 'recognizing text') onProgress(0.15 + 0.85 * message.progress); },
  });
  try {
    onProgress(0.1);
    // A receipt is one column of lines.
    await worker.setParameters({ tessedit_pageseg_mode: PSM.SINGLE_COLUMN });
    const { data } = await worker.recognize(canvas);
    const text = data.text || '';
    return { ...parseReceiptText(text, today), text };
  } finally {
    await worker.terminate();
  }
}
