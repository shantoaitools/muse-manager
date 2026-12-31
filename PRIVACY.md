# Privacy & Network Transparency

Muse Manager is a **100% open-source, local-first** native multi-account client (macOS / Windows / Linux / Android). **The client applications contain zero telemetry, zero analytics SDKs, zero crash-reporting servers, and zero proprietary cloud backends.**

## 1. What We Never Collect or Upload
- **Never uploads** your Muse cookies, session tokens, chat history, local files, or generated media;
- **Never collects** device fingerprints, usage analytics, telemetry, or automatic crash reports;
- **No hidden backends**: no author-operated proxy pools, account servers, or silent background connections;
- Exported diagnostic reports automatically redact proxy credentials, email addresses, API keys, and Bearer tokens locally before leaving your machine.

## 2. Complete List of Outbound Network Requests

| Destination | When It Runs | Purpose |
| :--- | :--- |
| `https://muse.ai` (plus Meta / Google / Apple OAuth during sign-in) | When opening or signing into an account | Connects directly from each account's OS-isolated WebView container; cookies and site storage remain strictly local and isolated per account |
| `https://api.github.com/repos/shantoaitools/muse-manager/releases/latest` & GitHub Release assets | On update check or manual "Check for Updates" | Fetches the latest public release metadata and official installer binaries (no account or device identifiers sent) |
| `https://www.cloudflare.com/cdn-cgi/trace` | Only when you click "Test Proxy" | Checks exit IP and country code through the configured proxy to verify routing and timezone hygiene |
| User-configured per-account proxy (HTTP / HTTPS / SOCKS5) | Only when configured by the user | Routes that account's traffic through your chosen proxy; credentials stay local and are redacted from error messages |
| User-configured WebDAV server | Only when you trigger WebDAV backup/restore | Backups are encrypted locally with **AES-256-GCM + PBKDF2-SHA256** (`.musebackup`) before upload; the server only sees ciphertext |
| LAN / Self-hosted E2EE Relay (Mobile Relay) | Only when you enable Mobile Relay | LAN mode stays inside your local network; remote relay encrypts all payloads end-to-end with **AES-256-GCM** so the relay never sees plaintext or keys |
| User-configured external API / MCP / Webhook endpoints | Only when configured for Group Chat BYOK, Muse Code, or custom plugins | Connects directly to the endpoint you specify, with no intermediary server operated by Muse Manager |

> Note: the desktop and mobile client apps contain zero analytics scripts.

## 3. Where Local Data Is Stored
All account metadata, isolated browser containers, group chat history, and local backups stay on your device, in the app's per-platform application-data directory (macOS Application Support, Windows `%APPDATA%`, Linux `~/.local/share`, Android app-private storage), with per-account WebView profiles isolated from each other.

Uninstalling the app and removing its data directory completely removes all local data.

## 4. Security & Verification
- Built entirely from public MIT-licensed source code — you can audit every line or build from source at any time.
- Muse Manager is based on the open-source [lucaisgrowing/muse-switcher](https://github.com/lucaisgrowing/muse-switcher) project (MIT); downloads and in-app updates for this build come only from [shantoaitools/muse-manager](https://github.com/shantoaitools/muse-manager).
- If you spot any security or privacy concern, please report it via [GitHub Issues](https://github.com/shantoaitools/muse-manager/issues) for prompt investigation.
