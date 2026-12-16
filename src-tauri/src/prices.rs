//! Optional online price lookup for stocks and crypto (Settings → Currencies & rates, off by default).
//!
//! Only a ticker symbol and a date leave the computer, for example "JFC.PS on 2026-12-16".
//! The webview can't call these sites itself (they don't allow it), so the app asks here.
//! Only two fixed hosts are used; the caller can't choose the URL.
//!  - Yahoo Finance chart data for stocks and ETFs (PSE symbols end in .PS).
//!  - Coinbase spot prices for crypto (documented as needing no sign-in).
//! The answer is returned as text and read by src/lib/prices.ts.

use std::time::Duration;

/// A symbol is letters, digits and . - ^ = only (e.g. JFC.PS, BRK-B, BTC-PHP).
pub fn valid_symbol(s: &str) -> bool {
    !s.is_empty() && s.len() <= 24 && s.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '^' | '='))
}

/// YYYY-MM-DD only.
pub fn valid_date(s: &str) -> bool {
    let b = s.as_bytes();
    b.len() == 10 && b[4] == b'-' && b[7] == b'-' && b.iter().enumerate().all(|(i, c)| i == 4 || i == 7 || c.is_ascii_digit())
}

/// Seconds since 1970 at 00:00 UTC of a YYYY-MM-DD date.
pub fn day_start(date: &str) -> i64 {
    let y: i64 = date[0..4].parse().unwrap_or(1970);
    let m: i64 = date[5..7].parse().unwrap_or(1);
    let d: i64 = date[8..10].parse().unwrap_or(1);
    // Days from civil (Howard Hinnant's algorithm).
    let (y, m) = if m <= 2 { (y - 1, m + 9) } else { (y, m - 3) };
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = y - era * 400;
    let doy = (153 * m + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    (era * 146097 + doe - 719468) * 86400
}

pub fn url_for(source: &str, symbol: &str, date: &str, latest: bool) -> Result<String, String> {
    if !valid_symbol(symbol) {
        return Err(format!("“{symbol}” isn't a ticker symbol."));
    }
    if !valid_date(date) {
        return Err("Bad date.".into());
    }
    match source {
        // Daily closes from 10 days before the date to the day after, so a weekend or holiday finds the last close.
        "yahoo" => {
            let to = day_start(date) + 2 * 86400;
            let from = day_start(date) - 10 * 86400;
            Ok(format!("https://query1.finance.yahoo.com/v8/finance/chart/{symbol}?period1={from}&period2={to}&interval=1d"))
        }
        "coinbase" => Ok(if latest {
            format!("https://api.coinbase.com/v2/prices/{symbol}/spot")
        } else {
            format!("https://api.coinbase.com/v2/prices/{symbol}/spot?date={date}")
        }),
        _ => Err("Unknown price source.".into()),
    }
}

pub fn fetch(source: &str, symbol: &str, date: &str, latest: bool) -> Result<String, String> {
    let url = url_for(source, symbol, date, latest)?;
    let agent = ureq::AgentBuilder::new().timeout(Duration::from_secs(15)).build();
    match agent.get(&url).set("User-Agent", "Mozilla/5.0 (Ledgerly)").set("Accept", "application/json").call() {
        Ok(r) => r.into_string().map_err(|e| format!("Couldn't read the answer: {e}")),
        Err(ureq::Error::Status(404, _)) => Err(format!("No price found for {symbol}. Check the ticker.")),
        Err(ureq::Error::Status(code, _)) => Err(format!("The price service answered {code}.")),
        Err(e) => Err(format!("Couldn't reach the price service: {e}")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn checks_input() {
        assert!(valid_symbol("JFC.PS") && valid_symbol("BTC-PHP") && valid_symbol("^PSEI"));
        assert!(!valid_symbol("JFC/../x") && !valid_symbol("a b") && !valid_symbol(""));
        assert!(valid_date("2026-12-16") && !valid_date("2026-12-1") && !valid_date("2026/12/16"));
        assert_eq!(day_start("1970-01-01"), 0);
        assert_eq!(day_start("2026-12-16"), 1797379200);
        assert!(url_for("other", "X", "2026-12-16", false).is_err());
        assert_eq!(url_for("coinbase", "BTC-PHP", "2026-11-30", false).unwrap(), "https://api.coinbase.com/v2/prices/BTC-PHP/spot?date=2026-11-30");
    }
}
