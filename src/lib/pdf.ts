// Combine photos into one PDF (page order as given). Used for "Combine into one PDF"
// from the iPhone and for "Combine into PDF" on the computer.
//
// iPhone photos are stored sideways with a note (EXIF "orientation") that says how to turn them.
// Screens follow the note; a PDF doesn't, which is why some pages came out sideways or upside down.
// Pages are now turned upright first, plus any extra quarter turns chosen in the page list.
import { PDFDocument } from "pdf-lib";

const A4_LONG = 842; // points

export interface PdfPage { bytes: Uint8Array; mime: string; /** Extra quarter turns clockwise (0–3). */ rot?: number }

/** EXIF orientation of a JPEG (1 = upright, 3 = upside down, 6 / 8 = sideways), 1 when there's none. */
export function jpegOrientation(b: Uint8Array): number {
  if (b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8) return 1;
  let i = 2;
  while (i + 4 <= b.length) {
    if (b[i] !== 0xff) return 1;
    const marker = b[i + 1];
    if (marker === 0xd9 || marker === 0xda) return 1; // end of headers
    const len = (b[i + 2] << 8) | b[i + 3];
    if (marker === 0xe1 && b[i + 4] === 0x45 && b[i + 5] === 0x78 && b[i + 6] === 0x69 && b[i + 7] === 0x66) {
      const t = i + 10; // TIFF header
      const little = b[t] === 0x49;
      const u16 = (o: number) => (little ? b[o] | (b[o + 1] << 8) : (b[o] << 8) | b[o + 1]);
      const u32 = (o: number) => (little ? (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0 : ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0);
      const ifd = t + u32(t + 4);
      if (ifd + 2 > b.length) return 1;
      const n = u16(ifd);
      for (let k = 0; k < n; k++) {
        const e = ifd + 2 + k * 12;
        if (e + 10 > b.length) return 1;
        if (u16(e) === 0x0112) {
          const v = u16(e + 8);
          return v >= 1 && v <= 8 ? v : 1;
        }
      }
      return 1;
    }
    i += 2 + len;
  }
  return 1;
}

/**
 * Turn a photo upright (following its EXIF note) and by `rot` extra quarter turns, as a plain JPEG.
 * Browsers apply the EXIF note when they draw an <img>, so the canvas gets the photo the way it
 * looks on screen. Runs in the app (needs a canvas).
 */
export async function uprightJpeg(p: PdfPage): Promise<Uint8Array> {
  const url = URL.createObjectURL(new Blob([p.bytes as BlobPart], { type: p.mime || "image/jpeg" }));
  try {
    const img = new Image();
    img.decoding = "async";
    img.src = url;
    await img.decode();
    const w = img.naturalWidth, h = img.naturalHeight, rot = ((p.rot ?? 0) % 4 + 4) % 4, side = rot % 2 === 1;
    const c = document.createElement("canvas");
    c.width = side ? h : w;
    c.height = side ? w : h;
    const g = c.getContext("2d")!;
    g.fillStyle = "#fff";
    g.fillRect(0, 0, c.width, c.height);
    g.translate(c.width / 2, c.height / 2);
    g.rotate((rot * Math.PI) / 2);
    g.drawImage(img, -w / 2, -h / 2, w, h);
    const blob = await new Promise<Blob | null>((res) => c.toBlob(res, "image/jpeg", 0.92));
    if (!blob) throw new Error("Couldn't turn the photo");
    return new Uint8Array(await blob.arrayBuffer());
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** Does this page need turning before it goes into a PDF? */
export function needsTurning(p: PdfPage): boolean {
  const isPng = p.mime === "image/png" || (p.bytes[0] === 0x89 && p.bytes[1] === 0x50);
  const isJpeg = p.bytes[0] === 0xff && p.bytes[1] === 0xd8;
  if (!isPng && !isJpeg) return true; // e.g. HEIC: the browser converts it
  return !!((p.rot ?? 0) % 4) || (isJpeg && jpegOrientation(p.bytes) !== 1);
}

export async function imagesToPdf(images: PdfPage[], turn: (p: PdfPage) => Promise<Uint8Array> = uprightJpeg): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  for (const im of images) {
    let bytes = im.bytes, mime = im.mime;
    if (needsTurning(im)) { bytes = await turn(im); mime = "image/jpeg"; }
    const isPng = mime === "image/png" || (bytes[0] === 0x89 && bytes[1] === 0x50);
    const img = isPng ? await doc.embedPng(bytes) : await doc.embedJpg(bytes);
    const s = A4_LONG / Math.max(img.width, img.height);
    const w = img.width * s, h = img.height * s;
    const page = doc.addPage([w, h]);
    page.drawImage(img, { x: 0, y: 0, width: w, height: h });
  }
  doc.setProducer("Ledgerly");
  doc.setCreator("Ledgerly");
  return doc.save();
}
