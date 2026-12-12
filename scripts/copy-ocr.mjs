// Copies the photo reader (Tesseract) and PDF reader files into public/ocr so they ship
// inside the app and work with no internet. Runs before `npm run dev` and `npm run build`.
import { mkdirSync, copyFileSync, existsSync, statSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const nm = (p) => join(root, "node_modules", p);
const out = join(root, "public", "ocr");
mkdirSync(out, { recursive: true });
const files = [
  ["tesseract.js/dist/worker.min.js", "worker.min.js"],
  // LSTM-only engines (the recognizer Ledgerly uses), with and without SIMD; the worker picks one.
  ["tesseract.js-core/tesseract-core-lstm.wasm.js", "tesseract-core-lstm.wasm.js"],
  ["tesseract.js-core/tesseract-core-simd-lstm.wasm.js", "tesseract-core-simd-lstm.wasm.js"],
  ["tesseract.js-core/tesseract-core-relaxedsimd-lstm.wasm.js", "tesseract-core-relaxedsimd-lstm.wasm.js"],
  // English, the compact "best (integer)" model.
  ["@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz", "eng.traineddata.gz"],
  ["pdfjs-dist/build/pdf.worker.min.mjs", "pdf.worker.min.mjs"],
  // Decoders for scanned PDFs (JBIG2 and JPEG 2000 images, colour profiles), and the standard PDF fonts.
  ...["jbig2.wasm", "jbig2_nowasm_fallback.js", "openjpeg.wasm", "openjpeg_nowasm_fallback.js", "qcms_bg.wasm"].map((f) => [`pdfjs-dist/wasm/${f}`, `pdf-wasm/${f}`]),
  ...readdirSync(nm("pdfjs-dist/standard_fonts")).map((f) => [`pdfjs-dist/standard_fonts/${f}`, `pdf-fonts/${f}`]),
];
for (const [from, to] of files) {
  const src = nm(from), dst = join(out, to);
  if (!existsSync(src)) throw new Error(`Missing ${from}. Run npm ci.`);
  if (existsSync(dst) && statSync(dst).size === statSync(src).size) continue;
  mkdirSync(dirname(dst), { recursive: true });
  copyFileSync(src, dst);
}
