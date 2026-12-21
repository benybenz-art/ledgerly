# Ledgerly

A private, offline desktop app for tracking what you own (bank accounts, investments, real property, stocks, crypto, and anything else you add) and how its value changes over time. It replaces the Excel asset tracker and can import it directly.

## Privacy and security

- All data lives in **one encrypted file on your computer** (SQLite + SQLCipher, 256-bit AES). Nothing is uploaded; there is no account and no cloud.
- The database key is random. It is stored only in wrapped form (Argon2id + XChaCha20-Poly1305), unlocked by **your password** or by the **recovery key** shown once at setup.
- Files you attach (title, tax declaration, certificates, receipts, photos) are stored inside the same encrypted file.
- Auto-lock after inactivity (default 5 minutes), "hide amounts" toggle, masked account numbers.
- The only optional network call is the **Fetch rate** button (off by default), which sends a date and currency codes to frankfurter.dev.
- Excel exports are **not** encrypted: keep them somewhere safe.

## Where the data is

| System  | Folder |
| ------- | ------ |
| Windows | `%APPDATA%\app.ledgerly.desktop\` |
| Mac     | `~/Library/Application Support/app.ledgerly.desktop/` |

`ledgerly.db` (encrypted data), `vault.json` (wrapped key) and `backups/` (daily encrypted copies, last 10). Backups made with "Back up now" to your own folder are single `.ledgerly` files that open with the password in use when they were made.

### Using two computers (Settings → Sync between computers)

Pick a folder that OneDrive, Google Drive or Dropbox keeps in sync on both computers. Each computer keeps working on its own copy above; the live database is never inside the cloud folder (sync clients can damage a SQLite file that changes while they copy it). Instead:

- On lock, quit, and every 2 minutes while open, Ledgerly puts a finished copy in `<folder>/Ledgerly/`: photos (`files/`) first, then `vault.json` and `ledgerly.db` (written under a `.tmp` name and renamed), then `ledgerly-sync.json`, which records who saved it, when, and the data's fingerprint.
- On unlock, if the other computer saved something newer, Ledgerly brings it in (a `Before-sync-…` backup of this computer's copy is kept first, newest 10).
- It warns instead of opening when Ledgerly is still open on the other computer (`ledgerly-open.json`, refreshed every 2 minutes, ignored after 10), when the newest copy hasn't fully downloaded (fingerprints don't match), or when both computers changed the data (you choose which to keep; the other is kept as a backup).
- Everything in the folder is already encrypted; the password is never stored there. `sync-state.json` beside the vault remembers the folder and what this computer last saw.

## Installing

Installers are built by GitHub Actions on every push to `main` and attached to the latest release of this repository.

These builds are not code-signed yet, so the first launch needs one extra step:

- **Mac:** open the `.dmg`, drag Ledgerly to Applications, then right-click Ledgerly → **Open** → **Open**. If macOS says the app is damaged, run `xattr -cr /Applications/Ledgerly.app` in Terminal once.
- **Windows:** run the `.msi` or `-setup.exe`. If SmartScreen appears, click **More info** → **Run anyway**.

## Development

```bash
npm install
npm run dev          # browser preview (in-memory data, nothing saved)
npm run tauri dev    # the real desktop app
npx vitest run       # unit tests; set LEDGERLY_SAMPLE=/path/to/workbook.xlsx to include the Excel import checks
cargo test --manifest-path src-tauri/Cargo.toml   # encryption tests
```

Stack: Tauri 2, React 19 + TypeScript, rusqlite with bundled SQLCipher, ExcelJS.
