// A quiet "…" menu for rows, and a confirmation dialog whose buttons say "Keep" and "Delete".
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Icon } from "./Icon";
import { Modal } from "./ui";

export interface MenuItem { label: string; onClick: () => void; danger?: boolean; disabled?: boolean; hint?: string }

export function MoreMenu({ items, label = "More actions" }: { items: MenuItem[]; label?: string }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const down = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") { e.stopPropagation(); setOpen(false); } };
    document.addEventListener("mousedown", down);
    window.addEventListener("keydown", key, true);
    return () => { document.removeEventListener("mousedown", down); window.removeEventListener("keydown", key, true); };
  }, [open]);
  return (
    <div ref={ref} style={{ position: "relative" }} onClick={(e) => e.stopPropagation()}>
      <button type="button" className="iconbtn sm" aria-label={label} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}><Icon name="more" size={16} /></button>
      {open && (
        <div className="menu" role="menu">
          {items.map((it) => (
            <button key={it.label} role="menuitem" type="button" disabled={it.disabled} className={it.danger ? "danger" : ""} title={it.hint}
              onClick={() => { setOpen(false); it.onClick(); }}>{it.label}</button>
          ))}
        </div>
      )}
    </div>
  );
}

export function Confirm({ title, children, onKeep, onDelete, deleteLabel = "Delete", busy }: {
  title: string; children: ReactNode; onKeep: () => void; onDelete: () => void; deleteLabel?: string; busy?: boolean;
}) {
  return (
    <Modal title={title} onClose={onKeep}>
      <div style={{ fontSize: 14, lineHeight: 1.6 }}>{children}</div>
      <div className="modal-foot">
        <button className="pill" autoFocus onClick={onKeep}>Keep</button>
        <button className="btn danger" disabled={busy} onClick={onDelete}>{deleteLabel}</button>
      </div>
    </Modal>
  );
}
