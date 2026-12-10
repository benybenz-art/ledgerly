// Photos are shrunk before they are stored: about 2,500 px on the long side as a good-quality JPEG,
// which keeps printed text on titles and receipts readable at a fraction of the size.
// PDFs and anything that can't be decoded are stored unchanged.

export const MAX_SIDE = 2500;
export const QUALITY = 0.85;
const THUMB_SIDE = 360;

/** The size a photo is scaled to (never enlarged). */
export function fitWithin(w: number, h: number, max: number): { w: number; h: number; scale: number } {
  const long = Math.max(w, h);
  const scale = long > max ? max / long : 1;
  return { w: Math.max(1, Math.round(w * scale)), h: Math.max(1, Math.round(h * scale)), scale };
}

async function toJpeg(bmp: ImageBitmap, max: number, quality: number): Promise<Blob | null> {
  const { w, h } = fitWithin(bmp.width, bmp.height, max);
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  const g = c.getContext("2d");
  if (!g) return null;
  g.fillStyle = "#fff"; // transparent PNGs get a white page, not black
  g.fillRect(0, 0, w, h);
  g.imageSmoothingQuality = "high";
  g.drawImage(bmp, 0, 0, w, h);
  return new Promise((res) => c.toBlob((b) => res(b), "image/jpeg", quality));
}

export interface Prepared { bytes: Uint8Array; mime: string; name: string; thumb: Uint8Array | null; shrunk: boolean }

export async function prepareFile(file: File, mime: string, keepOriginal: boolean): Promise<Prepared> {
  const original: Prepared = { bytes: new Uint8Array(await file.arrayBuffer()), mime, name: file.name, thumb: null, shrunk: false };
  if (!mime.startsWith("image/")) return original;
  let bmp: ImageBitmap;
  try {
    bmp = await createImageBitmap(file); // follows the photo's rotation (EXIF)
  } catch {
    return original; // e.g. HEIC where the system can't decode it: keep as is
  }
  try {
    const thumbBlob = await toJpeg(bmp, THUMB_SIDE, 0.75);
    const thumb = thumbBlob ? new Uint8Array(await thumbBlob.arrayBuffer()) : null;
    if (keepOriginal) return { ...original, thumb };
    const big = Math.max(bmp.width, bmp.height) > MAX_SIDE;
    const heavy = file.size > 1.5 * 1024 * 1024;
    if (!big && !heavy && mime === "image/jpeg") return { ...original, thumb };
    const out = await toJpeg(bmp, MAX_SIDE, QUALITY);
    if (!out || out.size >= file.size) return { ...original, thumb };
    const name = file.name.replace(/\.(png|jpe?g|heic|heif|webp|tiff?|bmp|gif)$/i, "") + ".jpg";
    return { bytes: new Uint8Array(await out.arrayBuffer()), mime: "image/jpeg", name, thumb, shrunk: true };
  } finally {
    bmp.close();
  }
}

/** A preview for a file that has none yet (files from before the photo vault). */
export async function makeThumb(bytes: Uint8Array, mime: string): Promise<Uint8Array | null> {
  if (!mime.startsWith("image/")) return null;
  try {
    const bmp = await createImageBitmap(new Blob([bytes as BlobPart], { type: mime }));
    const t = await toJpeg(bmp, THUMB_SIDE, 0.75);
    bmp.close();
    return t ? new Uint8Array(await t.arrayBuffer()) : null;
  } catch {
    return null;
  }
}
