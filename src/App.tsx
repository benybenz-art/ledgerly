import { useCallback, useEffect, useRef, useState } from "react";
import { backend, friendlyError } from "./lib/db";
import { ensureSchema, loadAll } from "./lib/repo";
import type { Data } from "./lib/types";
import { AppCtx, type Route } from "./lib/store";
import { latestDate } from "./lib/valuation";
import { setHidden as setFmtHidden, today } from "./lib/format";
import { Icon } from "./components/Icon";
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
  const [route, setRoute] = useState<Route>({ name: "overview" });
  const [toastMsg, setToast] = useState<{ msg: string; kind: string } | null>(null);
  const [lastBackup, setLastBackup] = useState<string | null>(null);
  const toastTimer = useRef<number>(0);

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
    setRoute({ name: "overview" });
    setPhase("open");
    const b = await backend();
    if (b.isDesktop) {
      // A quiet daily safety copy into the app's own backup folder (keeps the last 10).
      try {
        const list = await b.backupList();
        const newest = list.find((x) => !x.path.includes("Before-restore"))?.path ?? "";
        const stamp = newest.match(/(\d{4}-\d{2}-\d{2})/)?.[1];
        if (stamp !== today()) {
          await b.backupNow(null);
          if (d.settings.backup_folder) await b.backupNow(d.settings.backup_folder).catch(() => {});
        }
        setLastBackup(today());
      } catch (e) {
        console.warn("auto backup failed", e);
      }
    }
  }, []);

  const lock = useCallback(async () => {
    const b = await backend();
    await b.lock();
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
    ["reports", "chart", "Reports"],
    ["settings", "cog", "Settings"],
  ];
  const active = route.name === "asset" ? "assets" : route.name;

  return (
    <AppCtx.Provider value={{ data, reload, asOf, setAsOf, hidden, setHidden, go: setRoute, route, toast, lock, isDesktop }}>
      <div className="app">
        <aside className="side">
          <div className="brand"><div className="logo"><Icon name="trend" size={18} color="#fff" stroke={2.2} /></div>Ledgerly</div>
          {nav.map(([n, i, label]) => (
            <button key={n} className={"nav" + (active === n ? " on" : "")} onClick={() => setRoute({ name: n } as Route)}>
              <Icon name={i} />{label}
            </button>
          ))}
          <div className="grow" />
          <div className="secure">
            <b><Icon name="shield" size={15} color="#6EE7B7" /> Encrypted &amp; offline</b>
            {isDesktop ? <>Stored only on this computer.<br />{lastBackup ? "Backed up today" : "Backup pending"}</> : <>Browser preview: data is not saved.</>}
          </div>
          <button className="nav" style={{ marginTop: 8 }} onClick={lock}><Icon name="lock" />Lock now</button>
        </aside>
        <main className="main" key={route.name + ("id" in route ? route.id : "")}>
          {route.name === "overview" && <Overview />}
          {route.name === "assets" && <Assets />}
          {route.name === "asset" && <AssetDetail id={route.id} />}
          {route.name === "update" && <UpdateValues />}
          {route.name === "reports" && <Reports />}
          {route.name === "settings" && <Settings initialTab={route.tab} />}
        </main>
      </div>
      {toastMsg && <div className={"toast" + (toastMsg.kind === "error" ? " error" : "")}>{toastMsg.msg}</div>}
    </AppCtx.Provider>
  );
}
