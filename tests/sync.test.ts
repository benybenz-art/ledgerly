import { describe, expect, it } from "vitest";
import { newerApp, syncCode, syncLine, whenText, minutesText } from "../src/lib/sync";
import type { SyncStatus } from "../src/lib/db";

const base: SyncStatus = {
  enabled: true, folder: "C:\\Users\\Benz\\OneDrive\\Ledgerly", folder_found: true, this_computer: "HOME-PC", remote: "same",
  saved_by: "WORK-PC", saved_at: "2026-12-21T18:02:00+08:00", saved_by_me: false, saved_with: "1.6.0", local_changes: false, conflict: false,
  other_open: null, conflict_copies: [], last_sync_at: null, error: null, reloaded: false,
};

describe("sync words", () => {
  it("is quiet when sync is off", () => {
    expect(syncLine({ ...base, enabled: false })).toBeNull();
    expect(syncLine(null)).toBeNull();
  });
  it("puts the most urgent problem first", () => {
    expect(syncLine({ ...base, folder_found: false })!.tone).toBe("warn");
    const open = syncLine({ ...base, other_open: { computer: "WORK-PC", seen_at: "", minutes_ago: 3, stale: false }, remote: "newer" })!;
    expect(open.text).toMatch(/open on WORK-PC/);
    expect(syncLine({ ...base, remote: "newer", local_changes: true, conflict: true })!.text).toMatch(/Both computers/);
    expect(syncLine({ ...base, remote: "syncing" })!.text).toMatch(/still downloading/);
    expect(syncLine({ ...base, remote: "newer" })!.text).toMatch(/Newer data from WORK-PC/);
    expect(syncLine(base)!.tone).toBe("ok");
    expect(syncLine({ ...base, saved_by_me: true })!.text).toMatch(/this computer/);
  });
  it("a stale open note is only information", () => {
    expect(syncLine({ ...base, other_open: { computer: "WORK-PC", seen_at: "2026-12-20T17:00:00+08:00", minutes_ago: 900, stale: true } })!.tone).toBe("info");
  });
  it("asks to update when the other computer has a newer Ledgerly", () => {
    expect(newerApp({ ...base, saved_with: "1.10.0" }, "1.6.0")).toBe("1.10.0");
    expect(newerApp({ ...base, saved_with: "1.6.0" }, "1.6.0")).toBeNull();
    expect(newerApp({ ...base, saved_with: "1.5.0" }, "1.6.0")).toBeNull();
  });
  it("reads codes from errors", () => {
    expect(syncCode(new Error("SYNC_CONFLICT"))).toBe("SYNC_CONFLICT");
    expect(syncCode("WRONG_SECRET")).toBeNull();
  });
  it("says when", () => {
    const now = new Date(2026, 11, 21, 20, 0);
    expect(whenText(new Date(2026, 11, 21, 18, 2).toISOString(), now)).toMatch(/^today 6:02/);
    expect(whenText(new Date(2026, 11, 20, 9, 15).toISOString(), now)).toMatch(/^yesterday 9:15/);
    expect(whenText(new Date(2026, 11, 18, 9, 15).toISOString(), now)).toMatch(/^Dec 18, 9:15/);
    expect(whenText(null)).toBe("never");
    expect(minutesText(1)).toBe("just now");
    expect(minutesText(130)).toBe("2 hours ago");
  });
});
