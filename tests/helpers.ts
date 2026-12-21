import initSqlJs from "sql.js";
import type { Backend, Param } from "../src/lib/db";

export async function memoryBackend(): Promise<Backend> {
  const SQL = await initSqlJs();
  const db = new SQL.Database();
  db.run("PRAGMA foreign_keys = ON");
  const norm = (p: Param[] = []) => p.map((x) => (typeof x === "boolean" ? (x ? 1 : 0) : x)) as any;
  const rows = (res: any[]) => (res.length ? res[0].values.map((v: any[]) => Object.fromEntries(res[0].columns.map((c: string, i: number) => [c, v[i]]))) : []);
  const no = async () => { throw new Error("n/a"); };
  return {
    isDesktop: false,
    status: async () => ({ exists: true, unlocked: true, folder: "" }),
    create: no as any, unlock: no as any, recover: no as any, changePassword: no as any, newRecoveryKey: no as any, lock: async () => {},
    query: async (sql, p) => rows(db.exec(sql, norm(p))),
    execute: async (sql, p) => { db.run(sql, norm(p)); return { changes: db.getRowsModified(), last_id: 0 }; },
    script: async (sql) => { db.exec(sql); },
    batch: async (stmts) => {
      db.exec("BEGIN");
      try { for (const s of stmts) db.run(s.sql, norm(s.params)); db.exec("COMMIT"); } catch (e) { db.exec("ROLLBACK"); throw e; }
      return stmts.length;
    },
    attachmentPut: no as any, attachmentGet: no as any, openMail: no as any, priceFetch: no as any, quickStatus: no as any, quickSet: no as any, quickUnlock: no as any, syncStatus: no as any, syncNow: no as any, syncInspect: no as any, syncSetup: no as any, syncOff: no as any, captureStart: no as any, captureSwitch: no as any, captureStop: no as any, captureCatalog: async () => {}, captureStatus: no as any, onCapture: no as any, backupNow: no as any, backupBeforeUpdate: async () => "(test)", backupSave: no as any, filesMigrate: no as any, filesStatus: no as any, filesGc: no as any, backupList: async () => [], backupRestore: no as any,
    pickSavePath: async () => null, pickFolder: async () => null, pickOpenPath: async () => null, writeFile: no as any, readFile: no as any,
  };
}
