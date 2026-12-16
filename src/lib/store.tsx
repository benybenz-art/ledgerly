import { createContext, useContext } from "react";
import type { Data } from "./types";

export type Route =
  | { name: "overview" }
  | { name: "assets" }
  | { name: "asset"; id: string; open?: "edit" | "value" }
  | { name: "update" }
  | { name: "reports"; view?: "changes" | "owners" | "income"; month?: string }
  | { name: "settings"; tab?: string }
  | { name: "reminders" }
  | { name: "insurance"; id?: string };

export interface Ctx {
  data: Data;
  reload: () => Promise<void>;
  asOf: string;
  setAsOf: (d: string) => void;
  hidden: boolean;
  setHidden: (h: boolean) => void;
  go: (r: Route) => void;
  /** Return to the previous screen (Esc). */
  back: () => void;
  route: Route;
  toast: (msg: string, kind?: "ok" | "error") => void;
  lock: () => void;
  isDesktop: boolean;
}

export const AppCtx = createContext<Ctx>(null as any);
export const useApp = () => useContext(AppCtx);
