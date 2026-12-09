// Common currencies first; any ISO 4217 code can also be typed in Settings.
export const CURRENCIES: { code: string; name: string; symbol: string }[] = [
  { code: "PHP", name: "Philippine peso", symbol: "₱" },
  { code: "USD", name: "US dollar", symbol: "$" },
  { code: "EUR", name: "Euro", symbol: "€" },
  { code: "JPY", name: "Japanese yen", symbol: "¥" },
  { code: "GBP", name: "British pound", symbol: "£" },
  { code: "SGD", name: "Singapore dollar", symbol: "S$" },
  { code: "HKD", name: "Hong Kong dollar", symbol: "HK$" },
  { code: "AUD", name: "Australian dollar", symbol: "A$" },
  { code: "CAD", name: "Canadian dollar", symbol: "C$" },
  { code: "CNY", name: "Chinese yuan", symbol: "¥" },
  { code: "AED", name: "UAE dirham", symbol: "AED " },
  { code: "SAR", name: "Saudi riyal", symbol: "SAR " },
  { code: "KRW", name: "South Korean won", symbol: "₩" },
  { code: "CHF", name: "Swiss franc", symbol: "CHF " },
  { code: "NZD", name: "New Zealand dollar", symbol: "NZ$" },
  { code: "THB", name: "Thai baht", symbol: "฿" },
  { code: "MYR", name: "Malaysian ringgit", symbol: "RM" },
  { code: "IDR", name: "Indonesian rupiah", symbol: "Rp" },
  { code: "INR", name: "Indian rupee", symbol: "₹" },
  { code: "TWD", name: "New Taiwan dollar", symbol: "NT$" },
  { code: "BTC", name: "Bitcoin", symbol: "₿" },
];

export function symbolOf(code: string) {
  return CURRENCIES.find((c) => c.code === code)?.symbol ?? code + " ";
}
