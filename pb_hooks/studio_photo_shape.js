// A photo's shape (width × height as it is shown, after the camera's rotation flag), for the Chooser:
// portrait shots are laid out side by side, landscape ones as big as they fit.
// Only the start of the file is read (JPEG: the segment headers up to the size, and the EXIF
// orientation; PNG: the IHDR chunk). Answers are kept in the app store, by path and file version,
// so a gallery polled every few seconds reads each photo once.
const storeKey = "studioflow-shape:";
const maxEntries = 20000;

function readAt(file, offset, length) {
  const bytes = new Uint8Array(length);
  const read = file.readAt(bytes, offset);
  return read === length ? bytes : bytes.subarray(0, Math.max(0, read || 0));
}

// The EXIF orientation (1–8) in an APP1 segment's start, or 1.
function exifOrientation(segment) {
  // "Exif\0\0", then the TIFF header.
  if (segment.length < 14 || segment[0] !== 0x45 || segment[1] !== 0x78 || segment[2] !== 0x69 || segment[3] !== 0x66) return 1;
  const tiff = 6;
  const little = segment[tiff] === 0x49;
  const u16 = (at) => (at + 1 < segment.length ? (little ? segment[at] | (segment[at + 1] << 8) : (segment[at] << 8) | segment[at + 1]) : 0);
  const u32 = (at) => (at + 3 < segment.length ? (little
    ? (segment[at] | (segment[at + 1] << 8) | (segment[at + 2] << 16)) + segment[at + 3] * 16777216
    : segment[at] * 16777216 + ((segment[at + 1] << 16) | (segment[at + 2] << 8) | segment[at + 3])) : 0);
  const ifd = tiff + u32(tiff + 4);
  const count = u16(ifd);
  for (let i = 0; i < count && i < 64; i++) {
    const entry = ifd + 2 + i * 12;
    if (entry + 12 > segment.length) break;
    if (u16(entry) === 0x0112) return u16(entry + 8) || 1;
  }
  return 1;
}

function jpegShape(file) {
  const start = readAt(file, 0, 2);
  if (start[0] !== 0xff || start[1] !== 0xd8) return null;
  let offset = 2;
  let orientation = 1;
  for (let i = 0; i < 200; i++) {
    const head = readAt(file, offset, 4);
    if (head.length < 4 || head[0] !== 0xff) return null;
    const marker = head[1];
    if (marker === 0xff) { offset += 1; continue; }
    if (marker === 0xd8 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) { offset += 2; continue; }
    const length = (head[2] << 8) | head[3];
    if (length < 2) return null;
    if (marker === 0xe1 && orientation === 1) orientation = exifOrientation(readAt(file, offset + 4, Math.min(length - 2, 4096)));
    // Start of frame (baseline, progressive…): height and width.
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      const size = readAt(file, offset + 5, 4);
      if (size.length < 4) return null;
      const height = (size[0] << 8) | size[1];
      const width = (size[2] << 8) | size[3];
      if (!width || !height) return null;
      // 5–8: turned a quarter, so shown the other way round.
      return orientation >= 5 && orientation <= 8 ? { w: height, h: width } : { w: width, h: height };
    }
    if (marker === 0xd9 || marker === 0xda) return null;
    offset += 2 + length;
  }
  return null;
}

function pngShape(file) {
  const head = readAt(file, 0, 24);
  if (head.length < 24 || head[0] !== 0x89 || head[1] !== 0x50) return null;
  const at = (i) => head[i] * 16777216 + ((head[i + 1] << 16) | (head[i + 2] << 8) | head[i + 3]);
  return { w: at(16), h: at(20) };
}

/** { w, h } of the photo at `path` in `root` (as shown), or null when it can't be read. `version` changes with the file. */
function shapeOf(app, root, path, version) {
  const key = storeKey + path + "|" + version;
  const store = app.store();
  const cached = store.get(key);
  if (cached) {
    const [w, h] = String(cached).split("x").map(Number);
    return w && h ? { w, h } : null;
  }
  let shape = null;
  try {
    const file = root.open(path);
    try {
      shape = /\.png$/i.test(path) ? pngShape(file) : jpegShape(file);
    } finally { file.close(); }
  } catch (_) { shape = null; }
  if (store.length() > maxEntries) store.removeAll();
  store.set(key, shape ? shape.w + "x" + shape.h : "0x0");
  return shape;
}

module.exports = { jpegShape, pngShape, shapeOf };
