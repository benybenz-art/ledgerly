// Reads the printed text on a photo or PDF, entirely on this computer.
//  - Text PDFs (most bank statements): the text is read straight from the file with pdf.js.
//  - Photos and scanned PDFs: Tesseract OCR (English), running in a background worker.
// All engine files ship in the app (public/ocr, copied by scripts/copy-ocr.mjs); nothing is
// downloaded, and the app's security policy blocks any connection they might try.
// The file is only ever in memory here; nothing is written to disk.

export interface Box { x: number; y: number; w: number; h: number } // fractions of the page (0..1)
export interface OcrLine { text: string; conf: number; box: Box; page: number }
export interface OcrResult {
  lines: OcrLine[];
  source: "pdf-text" | "ocr";
  /** One image per page read, for showing beside the form (object URLs; call release() when done). */
  pages: string[];
  release: () => void;
}

const BASE = (import.meta as any).env?.BASE_URL ?? "/";
const ocrDir = () => new URL(BASE + "ocr/", location.href).href;
const MAX_PDF_PAGES = 3;

type Progress = (stage: string, pct: number) => void;

/** Reads a document. `mime` decides PDF or image. */
export async function readDocument(data: Blob, mime: string | null, onProgress?: Progress): Promise<OcrResult> {
  const urls: string[] = [];
  const release = () => urls.forEach((u) => URL.revokeObjectURL(u));
  try {
    if ((mime ?? data.type) === "application/pdf") {
      const pdf = await readPdf(data, onProgress);
      urls.push(...pdf.pages);
      if (pdf.lines.length && pdf.lines.reduce((s, l) => s + l.text.length, 0) >= 40) return { lines: pdf.lines, source: "pdf-text", pages: urls, release };
      // A scanned PDF: read the page pictures instead.
      const lines: OcrLine[] = [];
      for (let i = 0; i < pdf.canvases.length; i++) {
        lines.push(...(await ocrCanvas(pdf.canvases[i], i, (s, p) => onProgress?.(s, (i + p) / pdf.canvases.length))));
      }
      return { lines, source: "ocr", pages: urls, release };
    }
    const canvas = await prepareImage(data);
    const url = URL.createObjectURL(data);
    urls.push(url);
    const lines = await ocrCanvas(canvas, 0, onProgress);
    return { lines, source: "ocr", pages: urls, release };
  } catch (e) {
    release();
    throw e;
  }
}

// ---------- images ----------

/** Draws the photo on a canvas, grey, with the contrast stretched, at a size Tesseract reads well. */
export async function prepareImage(data: Blob): Promise<HTMLCanvasElement> {
  const bmp = await createImageBitmap(data, { imageOrientation: "from-image" } as any);
  const long = Math.max(bmp.width, bmp.height);
  const scale = long < 1800 ? 1800 / long : long > 3200 ? 3200 / long : 1;
  const c = document.createElement("canvas");
  c.width = Math.round(bmp.width * scale);
  c.height = Math.round(bmp.height * scale);
  const g = c.getContext("2d", { willReadFrequently: true })!;
  g.imageSmoothingQuality = "high";
  g.drawImage(bmp, 0, 0, c.width, c.height);
  bmp.close?.();
  const img = g.getImageData(0, 0, c.width, c.height);
  const d = img.data;
  // Grey, then stretch so the darkest 1% is black and the lightest 1% is white.
  const hist = new Uint32Array(256);
  for (let i = 0; i < d.length; i += 4) {
    const y = (d[i] * 299 + d[i + 1] * 587 + d[i + 2] * 114) / 1000;
    d[i] = d[i + 1] = d[i + 2] = y;
    hist[y | 0]++;
  }
  const n = c.width * c.height;
  let lo = 0, hi = 255, acc = 0;
  for (; lo < 255 && (acc += hist[lo]) < n * 0.01; lo++);
  acc = 0;
  for (; hi > 0 && (acc += hist[hi]) < n * 0.01; hi--);
  const span = Math.max(1, hi - lo);
  for (let i = 0; i < d.length; i += 4) {
    const v = Math.max(0, Math.min(255, ((d[i] - lo) * 255) / span));
    d[i] = d[i + 1] = d[i + 2] = v;
  }
  g.putImageData(img, 0, 0);
  return c;
}

let workerP: Promise<any> | null = null;
let progressCb: Progress | undefined;

async function getWorker() {
  if (!workerP) {
    workerP = (async () => {
      const T = await import("tesseract.js");
      const w = await T.createWorker("eng", T.OEM.LSTM_ONLY, {
        workerPath: ocrDir() + "worker.min.js",
        corePath: ocrDir(),
        langPath: ocrDir(),
        workerBlobURL: false,
        cacheMethod: "none",
        gzip: true,
        logger: (m: { status: string; progress: number }) => progressCb?.(m.status, m.progress),
      });
      await w.setParameters({ preserve_interword_spaces: "1", user_defined_dpi: "300" });
      return w;
    })();
    workerP.catch(() => { workerP = null; });
  }
  return workerP;
}

/** Stops the reader and frees its memory (called when the review screen closes). */
export async function stopReader() {
  const p = workerP;
  workerP = null;
  if (p) (await p.catch(() => null))?.terminate();
}

async function ocrCanvas(c: HTMLCanvasElement, page: number, onProgress?: Progress): Promise<OcrLine[]> {
  progressCb = onProgress;
  const w = await getWorker();
  const { data } = await w.recognize(c, {}, { blocks: true, text: true });
  progressCb = undefined;
  const W = c.width, H = c.height;
  const out: OcrLine[] = [];
  for (const b of data.blocks ?? []) for (const p of b.paragraphs) for (const l of p.lines) {
    const text = l.text.replace(/\s+$/g, "").replace(/[ \t]{2,}/g, "  ");
    if (!text.trim()) continue;
    out.push({ text, conf: l.confidence / 100, page, box: { x: l.bbox.x0 / W, y: l.bbox.y0 / H, w: (l.bbox.x1 - l.bbox.x0) / W, h: (l.bbox.y1 - l.bbox.y0) / H } });
  }
  return out;
}

// ---------- PDFs ----------

async function readPdf(data: Blob, onProgress?: Progress) {
  const pdfjs = await import("pdfjs-dist");
  pdfjs.GlobalWorkerOptions.workerSrc = ocrDir() + "pdf.worker.min.mjs";
  const task = pdfjs.getDocument({
    data: new Uint8Array(await data.arrayBuffer()),
    wasmUrl: ocrDir() + "pdf-wasm/",
    standardFontDataUrl: ocrDir() + "pdf-fonts/",
    isEvalSupported: false,
    enableXfa: false,
  } as any);
  const doc = await task.promise;
  const lines: OcrLine[] = [];
  const pages: string[] = [];
  const canvases: HTMLCanvasElement[] = [];
  const n = Math.min(doc.numPages, MAX_PDF_PAGES);
  for (let i = 1; i <= n; i++) {
    onProgress?.("reading PDF", (i - 1) / n);
    const page = await doc.getPage(i);
    const vp = page.getViewport({ scale: 1 });
    // Text, grouped into lines by height on the page.
    const tc = await page.getTextContent();
    const rows: { y: number; h: number; items: { x: number; w: number; s: string }[] }[] = [];
    for (const it of tc.items as any[]) {
      if (!it.str?.trim()) continue;
      const [, , , d, e, f] = it.transform as number[];
      const h = Math.abs(d) || it.height || 10;
      const y = vp.height - f; // top-down
      let row = rows.find((r) => Math.abs(r.y - y) < Math.max(2, h * 0.5));
      if (!row) rows.push((row = { y, h, items: [] }));
      row.items.push({ x: e, w: it.width ?? 0, s: it.str });
    }
    rows.sort((a, b) => a.y - b.y);
    for (const r of rows) {
      r.items.sort((a, b) => a.x - b.x);
      let text = "", end = -Infinity;
      for (const it of r.items) {
        if (text) text += it.x - end > r.h * 1.5 ? "  " : it.x - end > r.h * 0.15 ? " " : "";
        text += it.s;
        end = it.x + it.w;
      }
      const x0 = r.items[0].x, x1 = Math.max(...r.items.map((it) => it.x + it.w));
      lines.push({ text: text.trim(), conf: 1, page: i - 1, box: { x: x0 / vp.width, y: (r.y - r.h) / vp.height, w: (x1 - x0) / vp.width, h: (r.h * 1.2) / vp.height } });
    }
    // A picture of the page, for display and (if it has no text) for OCR.
    const scale = Math.min(2.5, 2200 / Math.max(vp.width, vp.height));
    const v2 = page.getViewport({ scale });
    const c = document.createElement("canvas");
    c.width = Math.round(v2.width);
    c.height = Math.round(v2.height);
    await page.render({ canvasContext: c.getContext("2d")!, viewport: v2, canvas: c } as any).promise;
    canvases.push(c);
    const blob = await new Promise<Blob | null>((res) => c.toBlob(res, "image/png"));
    if (blob) pages.push(URL.createObjectURL(blob));
  }
  await task.destroy();
  return { lines, pages, canvases };
}
