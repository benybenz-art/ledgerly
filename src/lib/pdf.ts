// Combine photos into one PDF (page order as given). Used for "Combine into one PDF"
// from the iPhone and for "Combine into PDF" on the computer.
import { PDFDocument } from "pdf-lib";

const A4_LONG = 842; // points

export async function imagesToPdf(images: { bytes: Uint8Array; mime: string }[]): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  for (const im of images) {
    const isPng = im.mime === "image/png" || (im.bytes[0] === 0x89 && im.bytes[1] === 0x50);
    const img = isPng ? await doc.embedPng(im.bytes) : await doc.embedJpg(im.bytes);
    const s = A4_LONG / Math.max(img.width, img.height);
    const w = img.width * s, h = img.height * s;
    const page = doc.addPage([w, h]);
    page.drawImage(img, { x: 0, y: 0, width: w, height: h });
  }
  doc.setProducer("Ledgerly");
  doc.setCreator("Ledgerly");
  return doc.save();
}
