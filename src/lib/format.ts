import { symbolOf } from "./currencies";

let hidden = false;
export function setHidden(h: boolean) { hidden = h; }
export function isHidden() { return hidden; }

export function money(v: number | null | undefined, currency = "PHP", opts: { decimals?: number; sign?: boolean } = {}) {
  if (v == null || Number.isNaN(v)) return "—";
  if (hidden) return symbolOf(currency) + "••••••";
  const dec = opts.decimals ?? (currency === "BTC" ? 6 : Math.abs(v) < 100 && v % 1 !== 0 ? 2 : 0);
  const s = Math.abs(v).toLocaleString("en-US", { minimumFractionDigits: dec, maximumFractionDigits: dec });
  const sign = v < 0 ? "−" : opts.sign && v > 0 ? "+" : "";
  return sign + symbolOf(currency) + s;
}

export function compact(v: number, currency = "PHP") {
  if (hidden) return symbolOf(currency) + "•••";
  const a = Math.abs(v);
  const s = a >= 1e9 ? (a / 1e9).toFixed(2) + "B" : a >= 1e6 ? (a / 1e6).toFixed(1) + "M" : a >= 1e3 ? (a / 1e3).toFixed(0) + "K" : a >= 10 ? a.toFixed(0) : String(Number(a.toPrecision(3)));
  return (v < 0 ? "−" : "") + symbolOf(currency) + s;
}

export function pct(v: number | null | undefined, decimals = 1) {
  if (v == null || !isFinite(v)) return "—";
  return (v >= 0 ? "▲ " : "▼ ") + Math.abs(v).toFixed(decimals) + "%";
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
export function fmtDate(iso: string | null | undefined, withYear = true) {
  if (!iso) return "—";
  const [y, m, d] = iso.split("-").map(Number);
  return `${MONTHS[m - 1]} ${d}${withYear ? ", " + y : ""}`;
}
export function monthLabel(iso: string) {
  const [y, m] = iso.split("-").map(Number);
  return `${MONTHS[m - 1]} ${String(y).slice(2)}`;
}
export function today() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
export function endOfMonth(iso: string) {
  const [y, m] = iso.split("-").map(Number);
  const d = new Date(Date.UTC(y, m, 0));
  return d.toISOString().slice(0, 10);
}
export function maskAccount(s: string | null | undefined) {
  if (!s) return "";
  const clean = s.replace(/[^A-Za-z0-9]/g, "");
  return "••" + clean.slice(-3);
}
export function uid() {
  if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}
export function fileSize(n: number) {
  return n > 1e6 ? (n / 1e6).toFixed(1) + " MB" : Math.max(1, Math.round(n / 1e3)) + " KB";
}
