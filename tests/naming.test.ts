import { describe, it, expect } from "vitest";
import { shortKind, fileBase, nextFileName, numberIn, isAutoName, autoRename, renamePlan, assetTag, extOf } from "../src/lib/naming";
import { jpegOrientation, needsTurning, imagesToPdf } from "../src/lib/pdf";
import { PDFDocument } from "pdf-lib";
import type { AttachmentMeta } from "../src/lib/types";

const f = (id: string, name: string, kind: string, added_at: string, asset_id: string | null = "a1", mime = "image/jpeg"): AttachmentMeta => ({ id, asset_id, name, kind, mime, size: 1, doc_date: null, added_at });

describe("automatic file names", () => {
  it("uses short codes", () => {
    expect(shortKind("Certificate")).toBe("cert");
    expect(shortKind("Tax declaration")).toBe("taxdec");
    expect(shortKind("Property tax receipt")).toBe("taxrcpt");
    expect(shortKind("Policy / contract")).toBe("policy");
    expect(shortKind("Bank letter")).toBe("bankletter");
    expect(shortKind("")).toBe("doc");
  });
  it("starts with the asset ID, or a safe form of the name", () => {
    expect(fileBase({ code: "BANK-07-03", name: "BDO TD" }, "Certificate")).toBe("BANK-07-03-cert");
    expect(assetTag({ code: null, name: "Condo / Unit 5: Makati" })).toBe("Condo-Unit-5-Makati");
    expect(assetTag({ code: " ", name: "***" })).toBe("asset");
  });
  it("numbers 1, 2, 3 and never reuses a number", () => {
    const base = "BANK-07-03-cert";
    expect(nextFileName(base, "jpg", [])).toBe("BANK-07-03-cert-1.jpg");
    expect(nextFileName(base, "pdf", ["BANK-07-03-cert-1.jpg", "bank-07-03-cert-3.pdf", "BANK-07-03-taxdec-9.jpg"])).toBe("BANK-07-03-cert-4.pdf");
    expect(numberIn("BANK-07-03-cert-12.jpg", base)).toBe(12);
    expect(numberIn("BANK-07-03-cert-p1.jpg", base)).toBe(0);
    expect(numberIn("BANK-07-03-certx-1.jpg", base)).toBe(0);
  });
  it("knows which names a person didn't choose", () => {
    expect(isAutoName("iPhone photo 12/20/2026, 1:02:03 PM.jpg")).toBe(true);
    expect(isAutoName("IMG_1234.jpg")).toBe(true);
    expect(isAutoName("image.jpg")).toBe(true);
    expect(isAutoName("Scan 2026-12-20 10:00.pdf")).toBe(true);
    expect(isAutoName("BANK-07-03-photo-2.jpg")).toBe(true);
    expect(isAutoName("Title deed from lawyer.pdf")).toBe(false);
  });
  it("renames on relabel only when the name was automatic", () => {
    const a = { id: "a1", code: "HOUSE-01", name: "House" };
    const sib = [f("x", "HOUSE-01-taxdec-1.jpg", "Tax declaration", "1")];
    expect(autoRename(f("y", "HOUSE-01-photo-1.jpg", "Photo", "2"), a, "Tax declaration", sib)).toBe("HOUSE-01-taxdec-2.jpg");
    expect(autoRename(f("y", "My title.pdf", "Photo", "2", "a1", "application/pdf"), a, "Title", sib)).toBeNull();
    expect(autoRename(f("x", "HOUSE-01-taxdec-1.jpg", "Tax declaration", "1"), a, "Tax declaration", sib)).toBeNull();
  });
  it("plans the one-time rename, oldest first, keeping names already right", () => {
    const assets = [{ id: "a1", code: "BANK-07-03", name: "TD" }];
    const files = [
      f("3", "IMG_3.jpg", "Certificate", "2026-03-01"),
      f("1", "IMG_1.jpg", "Certificate", "2026-01-01"),
      f("2", "BANK-07-03-cert-1.pdf", "Certificate", "2026-02-01", "a1", "application/pdf"),
      f("4", "scan.pdf", "Other", "2026-04-01", "a1", "application/pdf"),
      f("5", "inbox.jpg", "Photo", "2026-04-01", null),
    ];
    const plan = renamePlan(assets, files);
    expect(plan.map((p) => [p.id, p.to])).toEqual([["1", "BANK-07-03-cert-2.jpg"], ["3", "BANK-07-03-cert-3.jpg"], ["4", "BANK-07-03-doc-1.pdf"]]);
  });
  it("picks the extension from the file type", () => {
    expect(extOf("application/pdf")).toBe("pdf");
    expect(extOf("image/jpeg")).toBe("jpg");
    expect(extOf(null, "a.HEIC")).toBe("heic");
  });
});

// A tiny JPEG header with an EXIF orientation tag (no picture data needed for the reader).
function exifJpeg(orientation: number, little = false) {
  const u16 = (v: number) => (little ? [v & 255, v >> 8] : [v >> 8, v & 255]);
  const u32 = (v: number) => (little ? [v & 255, (v >> 8) & 255, (v >> 16) & 255, v >>> 24] : [v >>> 24, (v >> 16) & 255, (v >> 8) & 255, v & 255]);
  const tiff = [...(little ? [0x49, 0x49] : [0x4d, 0x4d]), ...u16(42), ...u32(8), ...u16(1), ...u16(0x0112), ...u16(3), ...u32(1), ...u16(orientation), 0, 0, ...u32(0)];
  const app1 = [0x45, 0x78, 0x69, 0x66, 0, 0, ...tiff];
  return new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 4, 0, 0, 0xff, 0xe1, (app1.length + 2) >> 8, (app1.length + 2) & 255, ...app1, 0xff, 0xd9]);
}

describe("upright PDF pages", () => {
  it("reads the EXIF orientation", () => {
    expect(jpegOrientation(exifJpeg(6))).toBe(6);
    expect(jpegOrientation(exifJpeg(3, true))).toBe(3);
    expect(jpegOrientation(new Uint8Array([0xff, 0xd8, 0xff, 0xd9]))).toBe(1);
    expect(jpegOrientation(new Uint8Array([1, 2, 3]))).toBe(1);
  });
  it("turns sideways photos and pages with a chosen turn, leaves upright ones alone", () => {
    expect(needsTurning({ bytes: exifJpeg(6), mime: "image/jpeg" })).toBe(true);
    expect(needsTurning({ bytes: exifJpeg(1), mime: "image/jpeg" })).toBe(false);
    expect(needsTurning({ bytes: exifJpeg(1), mime: "image/jpeg", rot: 1 })).toBe(true);
    expect(needsTurning({ bytes: new Uint8Array([0, 0, 0]), mime: "image/heic" })).toBe(true);
  });
  it("sends turned pages through the turning step, in order", async () => {
    // 1x1 PNG
    const png = Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAYAAAD0In+KAAAAEUlEQVR4nGP4z8Dwn4GBgQEAJP4D/QY9Xo8AAAAASUVORK5CYII="), (c) => c.charCodeAt(0));
    const seen: number[] = [];
    const pdf = await imagesToPdf([{ bytes: png, mime: "image/png" }, { bytes: png, mime: "image/png", rot: 1 }], async (p) => { seen.push(p.rot ?? 0); return png; });
    expect(seen).toEqual([1]);
    const doc = await PDFDocument.load(pdf);
    expect(doc.getPageCount()).toBe(2);
  });
});

import { phoneCatalog, targetLabel } from "../src/lib/capturecatalog";
describe("asset list for the phone", () => {
  it("lists open assets with missing documents first, and no values", () => {
    const cat = { id: "financial", name: "Financial Assets", icon: "", color: "", sort: 0, is_liability: 0, institution_label: "", account_label: "", doc_kinds: ["Statement"], doc_rules: null };
    const types = [{ id: "t-td", category_id: "financial", name: "Time Deposit", icon: "", sort: 0 }];
    const base = { institution: null, account_no: "1234567890", currency: "PHP", acquired_on: null, acquisition_cost: 500000, closed_on: null, notes: "secret", type_id: "t-td", category_id: "financial" };
    const assets = [
      { ...base, id: "b", code: "BANK-07-10", name: "TD 2", status: "active" },
      { ...base, id: "a", code: "BANK-07-3", name: "TD 1", status: "active" },
      { ...base, id: "c", code: "BANK-01-01", name: "Closed", status: "closed" },
    ] as any;
    const c = phoneCatalog({ assets, categories: [cat] as any, types: types as any, attachments: [f("1", "x.jpg", "Certificate", "1", "b")] }, "2026-12-20");
    expect(c.assets.map((a) => a.code)).toEqual(["BANK-07-3", "BANK-07-10"]);
    expect(c.assets[0].kinds.map((k) => [k.k, k.base, k.miss])).toEqual([["Certificate", "BANK-07-3-cert", true], ["Statement", "BANK-07-3-stmt", false], ["Photo", "BANK-07-3-photo", false], ["Other", "BANK-07-3-doc", false]]);
    expect(c.assets[1].miss).toBe(0);
    const json = JSON.stringify(c);
    expect(json).not.toContain("1234567890");
    expect(json).not.toContain("secret");
    expect(json).not.toContain("500000");
    expect(targetLabel({ code: "HOUSE-01", name: "Home" })).toBe("HOUSE-01 · Home");
  });
});
