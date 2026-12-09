// Optional online exchange-rate lookup. Off by default (Settings → Currencies).
// The request contains only the date and the currency codes; no asset data is sent.
// Source: Frankfurter (https://frankfurter.dev), which republishes central bank reference rates.
export async function fetchRate(date: string, from: string, to: string): Promise<number> {
  const url = `https://api.frankfurter.dev/v2/rates?date=${encodeURIComponent(date)}&base=${encodeURIComponent(from)}&quotes=${encodeURIComponent(to)}`;
  const res = await fetch(url, { headers: { Accept: "application/json" } });
  if (!res.ok) throw new Error(`Rate service answered ${res.status}`);
  const body = await res.json();
  const list: any[] = Array.isArray(body) ? body : [];
  const hit = list.find((r) => String(r.quote).toUpperCase() === to.toUpperCase());
  if (!hit || !(hit.rate > 0)) throw new Error(`No ${from}→${to} rate published for ${date}`);
  return Number(hit.rate);
}
