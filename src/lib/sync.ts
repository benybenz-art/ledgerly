// Words for sync between computers (the work is done in src-tauri/src/sync.rs).
import type { SyncStatus } from "./db";

/** "today 6:02 PM", "yesterday 9:15 AM" or "Dec 18, 9:15 AM". */
export function whenText(stamp: string | null | undefined, now = new Date()): string {
  if (!stamp) return "never";
  const d = new Date(stamp);
  if (isNaN(d.getTime())) return stamp;
  const time = d.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
  const day = (x: Date) => `${x.getFullYear()}-${x.getMonth()}-${x.getDate()}`;
  const y = new Date(now);
  y.setDate(now.getDate() - 1);
  if (day(d) === day(now)) return `today ${time}`;
  if (day(d) === day(y)) return `yesterday ${time}`;
  return `${d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: d.getFullYear() === now.getFullYear() ? undefined : "numeric" })}, ${time}`;
}

export function minutesText(n: number): string {
  if (n <= 1) return "just now";
  if (n < 60) return `${n} minutes ago`;
  const h = Math.round(n / 60);
  if (h < 48) return `${h} hour${h === 1 ? "" : "s"} ago`;
  return `${Math.round(h / 24)} days ago`;
}

export type SyncTone = "ok" | "info" | "warn";

/** One line about sync for the lock screen and Settings, or null when sync is off. */
export function syncLine(s: SyncStatus | null): { tone: SyncTone; text: string } | null {
  if (!s || !s.enabled) return null;
  const other = s.saved_by && !s.saved_by_me ? s.saved_by : "your other computer";
  if (!s.folder_found) return { tone: "warn", text: `The sync folder can't be found (${s.folder}). Check that OneDrive is running and signed in.` };
  if (s.other_open && !s.other_open.stale) return { tone: "warn", text: `Ledgerly is open on ${s.other_open.computer} (active ${minutesText(s.other_open.minutes_ago)}). Lock or close it there first.` };
  if (s.conflict) return { tone: "warn", text: `Both computers changed your data. ${other} saved ${whenText(s.saved_at)}, and this computer has changes that weren't sent. You'll choose which to keep.` };
  if (s.remote === "syncing") return { tone: "warn", text: `Newer data from ${other} is still downloading into the sync folder. Wait for OneDrive to finish.` };
  if (s.remote === "newer") return { tone: "info", text: `Newer data from ${other} (saved ${whenText(s.saved_at)}) will be brought in when you unlock.` };
  if (s.error) return { tone: "warn", text: `Last sync didn't finish: ${s.error}` };
  if (s.other_open?.stale) return { tone: "info", text: `Ledgerly on ${s.other_open.computer} wasn't closed properly (last active ${whenText(s.other_open.seen_at)}). Anything it saved before then is here.` };
  if (s.remote === "empty") return { tone: "info", text: "Nothing has been sent to the sync folder yet." };
  return { tone: "ok", text: `Up to date. Last saved by ${s.saved_by_me ? "this computer" : s.saved_by ?? "your other computer"} ${whenText(s.saved_at)}.` };
}

export const SYNC_CODES = ["SYNC_OPEN_ELSEWHERE", "SYNC_WAITING", "SYNC_CONFLICT", "SYNC_FOLDER_MISSING"] as const;
export type SyncCode = (typeof SYNC_CODES)[number];
export function syncCode(e: unknown): SyncCode | null {
  const s = String((e as any)?.message ?? e);
  return SYNC_CODES.find((c) => s.includes(c)) ?? null;
}

/** The other computer's Ledgerly version when it is newer than this one. */
export function newerApp(s: SyncStatus | null, mine: string): string | null {
  const v = s?.saved_with;
  if (!v || s?.saved_by_me) return null;
  const n = (x: string) => x.split(".").map((p) => parseInt(p, 10) || 0);
  const [a, b] = [n(v), n(mine)];
  for (let i = 0; i < 3; i++) if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) > (b[i] ?? 0) ? v : null;
  return null;
}
