import { useCallback, useEffect, useRef, useState } from "react";
import { backend, friendlyError, type SyncStatus } from "./lib/db";
import { syncLine, newerApp } from "./lib/sync";
import { ensureSchema, loadAll, saveSetting } from "./lib/repo";
import type { Data } from "./lib/types";
import { AppCtx, type Route } from "./lib/store";
import Reminders from "./screens/Reminders";
import Insurance from "./screens/Insurance";
import { dueSoon } from "./lib/reminders";
import { latestDate } from "./lib/valuation";
import { setHidden as setFmtHidden, today } from "./lib/format";
import { Icon } from "./components/Icon";
import { CaptureHost } from "./components/Capture";
import LockScreen from "./screens/Lock";
import Overview from "./screens/Overview";
import Assets from "./screens/Assets";
import AssetDetail from "./screens/AssetDetail";
import UpdateValues from "./screens/UpdateValues";
import Reports from "./screens/Reports";
import Settings from "./screens/Settings";

type Phase = "loading" | "locked" | "open";

export default function App() {
  const [phase, setPhase] = useState<Phase>("loading");
  const [exists, setExists] = useState(false);
  const [isDesktop, setIsDesktop] = useState(false);
  const [data, setData] = useState<Data | null>(null);
  const [asOf, setAsOf] = useState(today());
  const [hidden, setHiddenState] = useState(false);
  const [route, setRouteState] = useState<Route>({ name: "overview" });
  const history = useRef<Route[]>([]);
  const routeRef = useRef(route);
  routeRef.current = route;
  const mainRef = useRef<HTMLElement>(null);
  const setRoute = useCallback((r: Route) => {
    if (JSON.stringify(r) === JSON.stringify(routeRef.current)) return;
    history.current = [...history.current, routeRef.current].slice(-50);
    setRouteState(r);
  }, []);
  const back = useCallback(() => {
    const prev = history.current.pop();
    if (prev) setRouteState(prev);
    else if (routeRef.current.name !== "overview") setRouteState({ name: "overview" });
  }, []);
  const [toastMsg, setToast] = useState<{ msg: string; kind: string } | null>(null);
  const [lastBackup, setLastBackup] = useState<string | null>(null);
  const toastTimer = useRef<number>(0);
  const [sync, setSync] = useState<SyncStatus | null>(null);

  useEffect(() => {
    (async () => {
      const b = await backend();
      setIsDesktop(b.isDesktop);
      const s = await b.status();
      setExists(s.exists);
      setPhase("locked");
    })().catch((e) => {
      console.error(e);
      setPhase("locked");
    });
  }, []);

  const toast = useCallback((msg: string, kind: "ok" | "error" = "ok") => {
    setToast({ msg, kind });
    window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), kind === "error" ? 7000 : 3500);
  }, []);

  const reload = useCallback(async () => {
    const d = await loadAll();
    setData(d);
  }, []);

  const onUnlocked = useCallback(async () => {
    await ensureSchema();
    const d = await loadAll();
    setData(d);
    setAsOf(latestDate(d) ?? today());
    history.current = [];
    setRouteState({ name: "overview" });
    setPhase("open");
    const b = await backend();
    if (b.isDesktop) {
      // Touch ID / Windows Hello for the next unlock (this run only), if turned on.
      if (localStorage.getItem("quickUnlock") === "1") await b.quickSet(true).catch(() => {});
      // One-time: move photos and files out of the database into the encrypted files folder.
      try {
        const m = await b.filesMigrate();
        if (m.moved) {
          setData(await loadAll());
          toast(`Moved ${m.moved} file${m.moved === 1 ? "" : "s"} into the photo vault. A full backup was made first.`);
        }
      } catch (e) {
        console.warn("photo vault move failed", e);
        toast("Couldn't move files into the photo vault yet: " + friendlyError(e) + ". Your files are still safe in the database.", "error");
      }
      // Trash older than 30 days, and files nothing refers to.
      await b.filesGc().catch((e) => console.warn("files gc failed", e));
      // A quiet daily safety copy into the app's own backup folder (keeps the last 10).
      try {
        const list = await b.backupList();
        const newest = list.find((x) => /Ledgerly-backup-/.test(x.path))?.path ?? "";
        const stamp = newest.match(/(\d{4}-\d{2}-\d{2})/)?.[1];
        if (stamp !== today()) {
          await b.backupNow(null);
          if (d.settings.backup_folder) {
            await b.backupNow(d.settings.backup_folder).then(() => saveSetting("last_offsite_backup", today())).catch(() => {});
          }
        }
        setLastBackup(today());
      } catch (e) {
        console.warn("auto backup failed", e);
      }
    }
  }, []);

  // Sync between computers: every 2 minutes while open, send changes (and keep the
  // "open on this computer" note fresh); bring in the other computer's newer data
  // when nothing changed here.
  const syncTick = useCallback(async () => {
    const b = await backend();
    if (!b.isDesktop) return;
    const s = await b.syncNow().catch(() => null);
    if (!s) return;
    setSync(s.enabled ? s : null);
    if (s.reloaded) {
      await ensureSchema();
      setData(await loadAll());
      toast(`Brought in the latest changes from ${s.saved_by ?? "your other computer"}.`);
    }
  }, [toast]);
  useEffect(() => {
    if (phase !== "open") return;
    syncTick();
    const t = window.setInterval(syncTick, 120000);
    return () => window.clearInterval(t);
  }, [phase, syncTick]);

  const lock = useCallback(async () => {
    const b = await backend();
    await b.lock(); // also sends the latest data to the sync folder
    setSync(null);
    setData(null);
    setExists(true);
    setPhase("locked");
  }, []);

  // Auto-lock after inactivity.
  useEffect(() => {
    if (phase !== "open" || !data) return;
    const minutes = data.settings.auto_lock_minutes || 0;
    if (!minutes) return;
    let t = window.setTimeout(lock, minutes * 60000);
    const bump = () => {
      window.clearTimeout(t);
      t = window.setTimeout(lock, minutes * 60000);
    };
    const evs = ["mousemove", "keydown", "mousedown", "wheel"];
    evs.forEach((e) => window.addEventListener(e, bump, { passive: true }));
    return () => {
      window.clearTimeout(t);
      evs.forEach((e) => window.removeEventListener(e, bump));
    };
  }, [phase, data?.settings.auto_lock_minutes, lock]);

  // Keyboard: Esc goes back to the previous screen; arrow / page keys scroll the page.
  useEffect(() => {
    if (phase !== "open") return;
    const scrollKeys: Record<string, (m: HTMLElement) => number> = {
      ArrowDown: () => 48, ArrowUp: () => -48,
      PageDown: (m) => m.clientHeight * 0.85, PageUp: (m) => -m.clientHeight * 0.85,
      Home: (m) => -m.scrollHeight, End: (m) => m.scrollHeight,
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey) return;
      if (document.querySelector(".overlay")) return; // an open dialog handles its own keys
      const el = document.activeElement as HTMLElement | null;
      const typing = !!el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT" || el.isContentEditable);
      if (e.key === "Escape") {
        e.preventDefault();
        if (typing) { el!.blur(); mainRef.current?.focus({ preventScroll: true }); return; }
        back();
        return;
      }
      const m = mainRef.current;
      // Lists: items marked data-nav move with the up/down arrows and open with Enter.
      if (m && (e.key === "ArrowDown" || e.key === "ArrowUp" || e.key === "Enter") && el && (el.hasAttribute("data-nav") || (el.hasAttribute("data-nav-start") && e.key === "ArrowDown"))) {
        const items = [...m.querySelectorAll<HTMLElement>("[data-nav]")];
        if (e.key === "Enter") {
          if (el.hasAttribute("data-nav")) { e.preventDefault(); el.click(); }
          return;
        }
        const i = items.indexOf(el);
        const next = items[i < 0 ? 0 : Math.min(items.length - 1, Math.max(0, i + (e.key === "ArrowDown" ? 1 : -1)))];
        if (next) {
          e.preventDefault();
          if (i === 0 && e.key === "ArrowUp") {
            const start = m.querySelector<HTMLElement>("[data-nav-start]");
            if (start) { start.focus(); return; }
          }
          next.focus({ preventScroll: true });
          next.scrollIntoView({ block: "nearest" });
        }
        return;
      }
      if (m && scrollKeys[e.key] && (!el || el === document.body || el === m || el.closest(".side"))) {
        e.preventDefault();
        m.focus({ preventScroll: true });
        m.scrollBy({ top: scrollKeys[e.key](m) });
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [phase, back]);

  // Put keyboard focus on the page after moving between screens, so arrow keys scroll it.
  useEffect(() => {
    const m = mainRef.current;
    const el = document.activeElement as HTMLElement | null;
    if (m && (!el || el === document.body || el.closest(".side"))) m.focus({ preventScroll: true });
  }, [route]);

  const setHidden = (h: boolean) => {
    setFmtHidden(h);
    setHiddenState(h);
  };

  if (phase === "loading") return <div className="lock" />;
  if (phase === "locked" || !data)
    return <LockScreen exists={exists} isDesktop={isDesktop} onUnlocked={() => onUnlocked().catch((e) => toast(friendlyError(e), "error"))} />;

  const nav: [Route["name"], string, string][] = [
    ["overview", "home", "Overview"],
    ["assets", "grid", "Assets"],
    ["update", "edit", "Update values"],
    ["reminders", "bell", "Reminders"],
    ["insurance", "umbrella", "Insurance"],
    ["reports", "chart", "Reports"],
    ["settings", "cog", "Settings"],
  ];
  const active = route.name === "asset" ? "assets" : route.name;
  const sl = syncLine(sync);
  const newer = newerApp(sync, __APP_VERSION__);
  const syncWarn = sync?.conflict
    ? `Your other computer saved changes while this one also has unsent changes. Lock Ledgerly, then unlock to choose which to keep.`
    : sl?.tone === "warn" ? sl.text
    : newer ? `${sync?.saved_by ?? "Your other computer"} uses Ledgerly ${newer}. Update this computer to the same version.` : null;
  const dueCount = dueSoon(data, today()).filter((u) => u.days <= 7).length;

  return (
    <AppCtx.Provider value={{ data, reload, asOf, setAsOf, hidden, setHidden, go: setRoute, back, route, toast, lock, isDesktop }}>
      <div className="app">
        <aside className="side">
          <div className="brand"><div className="logo"><Icon name="trend" size={18} color="#fff" stroke={2.2} /></div>Ledgerly<span className="ver">v{__APP_VERSION__}</span></div>
          {nav.map(([n, i, label]) => (
            <button key={n} className={"nav" + (active === n ? " on" : "")} onClick={() => setRoute({ name: n } as Route)}>
              <Icon name={i} />{label}
              {n === "reminders" && dueCount > 0 && <span className="badge">{dueCount}</span>}
            </button>
          ))}
          <div className="grow" />
          <div className="secure">
            <b><Icon name="shield" size={15} color="#6EE7B7" /> Encrypted &amp; offline</b>
            {isDesktop ? <>{sync ? "Synced through your cloud folder." : "Stored only on this computer."}<br />{lastBackup ? "Backed up today" : "Backup pending"}</> : <>Browser preview: data is not saved.</>}
          </div>
          <button className="nav" style={{ marginTop: 8 }} onClick={lock}><Icon name="lock" />Lock now</button>
        </aside>
        <main className="main" ref={mainRef} tabIndex={-1} key={route.name + ("id" in route ? route.id : "")}>
          {syncWarn && (
            <div className="sync-line warn sync-banner" role="button" style={{ cursor: "pointer" }} onClick={() => setRoute({ name: "settings", tab: "sync" })}>
              <Icon name="refresh" size={14} /> <span>{syncWarn}</span>
            </div>
          )}
          {route.name === "overview" && <Overview />}
          {route.name === "assets" && <Assets />}
          {route.name === "asset" && <AssetDetail key={route.id + (route.open ?? "")} id={route.id} open={route.open} />}
          {route.name === "update" && <UpdateValues />}
          {route.name === "reports" && <Reports key={(route.view ?? "") + (route.month ?? "")} view={route.view} month={route.month} />}
          {route.name === "settings" && <Settings initialTab={route.tab} />}
          {route.name === "reminders" && <Reminders />}
          {route.name === "insurance" && <Insurance id={route.id} />}
        </main>
      </div>
      <CaptureHost />
      {toastMsg && <div className={"toast" + (toastMsg.kind === "error" ? " error" : "")}>{toastMsg.msg}</div>}
    </AppCtx.Provider>
  );
}
