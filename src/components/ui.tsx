import { useEffect, useRef, type ReactNode } from "react";
import type { Asset, Data } from "../lib/types";
import { Icon } from "./Icon";
import { symbolOf } from "../lib/currencies";

// Only the top-most dialog closes on Esc (a confirmation over a form closes alone).
const modalStack: symbol[] = [];
export function Modal({ title, onClose, children, wide, icon }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean; icon?: ReactNode }) {
  const me = useRef(Symbol(title)).current;
  useEffect(() => {
    modalStack.push(me);
    return () => { const i = modalStack.indexOf(me); if (i >= 0) modalStack.splice(i, 1); };
  }, [me]);
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === "Escape" && !e.defaultPrevented && modalStack[modalStack.length - 1] === me && onClose();
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [onClose, me]);
  return (
    <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={"modal" + (wide ? " wide" : "")} role="dialog" aria-label={title}>
        <div className="modal-head">{icon}<h2>{title}</h2><button className="iconbtn" onClick={onClose} aria-label="Close"><Icon name="x" /></button></div>
        {children}
      </div>
    </div>
  );
}

export function catOf(data: Data, a: Asset) {
  return data.categories.find((c) => c.id === a.category_id);
}
export function typeOf(data: Data, a: Asset) {
  return data.types.find((t) => t.id === a.type_id);
}
export function iconOf(data: Data, a: Asset) {
  return typeOf(data, a)?.icon ?? catOf(data, a)?.icon ?? "grid";
}

export function AssetIcon({ data, asset, size = 38 }: { data: Data; asset: Asset; size?: number }) {
  const c = catOf(data, asset);
  return (
    <div className="ico" style={{ width: size, height: size, borderRadius: size * 0.29, background: (c?.color ?? "#2563EB") + "14", color: c?.color ?? "#374151" }}>
      <Icon name={iconOf(data, asset)} size={Math.round(size * 0.5)} />
    </div>
  );
}

/** A number box that shows thousands separators and accepts pasted "₱1,234.50". */
export function MoneyInput({ value, onChange, currency, className = "input", autoFocus, onKeyDown, placeholder, inputRef, onFocus }: {
  value: string; onChange: (v: string) => void; currency: string; className?: string; autoFocus?: boolean;
  onKeyDown?: (e: React.KeyboardEvent<HTMLInputElement>) => void; placeholder?: string; inputRef?: React.Ref<HTMLInputElement>; onFocus?: () => void;
}) {
  return (
    <div className="money">
      <span>{symbolOf(currency).trim()}</span>
      <input ref={inputRef} className={className} inputMode="decimal" value={value} autoFocus={autoFocus} placeholder={placeholder} onFocus={onFocus}
        style={{ paddingLeft: 14 + symbolOf(currency).trim().length * 9 }}
        onKeyDown={onKeyDown}
        onChange={(e) => onChange(formatTyping(e.target.value))} />
    </div>
  );
}

export function formatTyping(s: string) {
  const neg = s.trim().startsWith("-");
  const clean = s.replace(/[^0-9.]/g, "");
  if (!clean) return neg ? "-" : "";
  const [i, ...rest] = clean.split(".");
  const dec = rest.length ? "." + rest.join("").slice(0, 8) : "";
  const int = i.replace(/^0+(?=\d)/, "").replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return (neg ? "-" : "") + (int || "0") + dec;
}
export function parseMoney(s: string): number | null {
  if (!s || s === "-") return null;
  const n = Number(s.replace(/[^0-9.\-]/g, ""));
  return Number.isFinite(n) ? n : null;
}
export function toTyping(n: number | null | undefined) {
  if (n == null) return "";
  return formatTyping(String(n));
}

export function Empty({ icon, title, children }: { icon: string; title: string; children?: ReactNode }) {
  return (
    <div className="empty">
      <div className="ico" style={{ width: 56, height: 56, borderRadius: 16 }}><Icon name={icon} size={26} /></div>
      <h3 style={{ fontSize: 17, color: "#111827" }}>{title}</h3>
      {children}
    </div>
  );
}
