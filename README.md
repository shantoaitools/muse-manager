<div align="center">

<img src="./icons/muse-manager-logo.png" alt="Muse Manager logo" width="168" />

<img src="./docs/assets/muse-manager-banner.svg" alt="Muse Manager — every Muse account in one calm workspace" width="100%" />

# Muse Manager

**Every Muse account. One calm workspace.**

A lightweight, native multi-account workstation for Meta Muse (`muse.ai`) and Muse Code —
with a Muse Network expert-team operations center, complete chat Transfer between accounts, and a Skills library
you can attach to any chat. English-only, on computer and mobile, with no Electron.

<p>
  <a href="https://github.com/shantoaitools/muse-manager/releases/latest"><img src="https://img.shields.io/github/v/release/shantoaitools/muse-manager?style=flat-square&color=0058d6&label=Release" alt="Latest release" /></a>
  <img src="https://img.shields.io/badge/Windows-10%2F11-0078d4?style=flat-square" alt="Windows 10/11" />
  <img src="https://img.shields.io/badge/macOS-14%2B-111827?style=flat-square" alt="macOS 14+" />
  <img src="https://img.shields.io/badge/Android-8.0%2B-3ddc84?style=flat-square" alt="Android 8.0+" />
  <img src="https://img.shields.io/badge/Linux-deb%20%2B%20AppImage-f59e0b?style=flat-square" alt="Linux .deb + AppImage" />
  <img src="https://img.shields.io/badge/UI-English--only-0ea5e9?style=flat-square" alt="English-only UI" />
  <a href="./LICENSE"><img src="https://img.shields.io/badge/License-MIT-64748b?style=flat-square" alt="MIT License" /></a>
  <a href="https://github.com/shantoaitools/muse-manager/releases"><img src="https://img.shields.io/github/downloads/shantoaitools/muse-manager/total?style=flat-square&color=10b981&label=Downloads" alt="Downloads" /></a>
</p>

<p>
  <a href="https://github.com/shantoaitools/muse-manager/releases/latest"><strong>Download</strong></a> ·
  <a href="https://shantoaitools.github.io/muse-manager/">Website</a> ·
  <a href="https://shantoaitools.github.io/muse-manager/guide.html">Guide</a> ·
  <a href="./UPDATING.md">How updates work</a> ·
  <a href="./PRIVACY.md">Privacy</a> ·
  <a href="https://github.com/shantoaitools/muse-manager/issues">Issues</a>
</p>

<sub>Current version: <strong>1.9.13.2</strong> · Windows 10/11 + Linux native (Rust + Tauri v2) · macOS 14+ native (Swift 6 + WebKit) · Android native (Kotlin + Compose) · Zero Electron</sub>

</div>

<img src="./docs/assets/muse-manager-divider.svg" alt="" width="100%" />

<img src="./docs/assets/muse-manager-features.svg" alt="Muse Network, Transfer, Skills and reliable restore" width="100%" />

<p align="center">
  <a href="#download"><strong>Download 1.9.13.2</strong></a> ·
  <a href="#whats-special-in-muse-manager">Features</a> ·
  <a href="#quick-start">Quick start</a> ·
  <a href="#how-updates-work">Updates</a> ·
  <a href="#architecture">Architecture</a> ·
  <a href="#faq--troubleshooting">FAQ</a> ·
  <a href="#contributing">Contributing</a>
</p>

## What's special in Muse Manager

These are the customizations that define this build. Everything below works on desktop
(Windows/macOS) and mobile (Android app + Muse Relay companion), and the whole interface,
documentation, and release notes are **English-only**.

| Feature | What it does |
| :--- | :--- |
| **Muse Network — expert-team operations** | Run several Muse accounts as a permanent expert team: Command overview, Chief of Staff, Team Directory with Active/Paused expert cards, global Task Board, Decisions inbox, Reports with completion % and date/business filters, Activity, Status/Healthy, scheduled recurring tasks, and project teams with dependencies, parallel dispatch, per-member skills, pause / retry / reassign, and an integrator assembling the final result. |
| **Transfer — move a whole chat** | The **Transfer** button beside Handoff exports **only the current chat, in full** — transcript, files/attachments, progress so far, pending items, and next step — then moves that export into a **new chat in the target account** you choose, with an import prompt so the new chat reads it, understands how far the work got, and continues from there. |
| **Skills — train Muse per chat** | Keep a library of `SKILL.md` skill files, then use the **Skills** button beside Handoff/Transfer to search, multi-select, or import a skill on the spot and attach it to the current chat as a file with a training prompt, so Muse learns it and keeps applying it. Falls back to inserting the skill content if file attachment is unavailable. |
| **Reliable idle-account restore** | Accounts you haven't visited for a while come back cleanly instead of landing on a network error. The app remembers each account's last chat, health-checks the page when you switch back, detects the `Something went wrong` error page explicitly, and auto-recovers with bounded reload retries. |
| **Automatic upstream sync + in-app updates** | Upstream improvements are checked on a schedule, merged in while preserving every customization above, verified, built, and released from **this repo**. In-app updates on Windows, macOS, and Android check this repo only — see [UPDATING.md](./UPDATING.md). |
| **Computer + mobile** | The same accounts, Transfer, Skills, and Muse Network on your computer and your phone (native Android app, plus the Muse Relay companion for iPhone/Android paired with your desktop). |
| **English-only** | Every screen, menu, prompt, doc, and release note in English. No language switching to configure, nothing half-translated. |

## Feature overview

| Area | Highlights |
| :--- | :--- |
| **OS-level account isolation** | Dedicated per-account containers (`WKWebsiteDataStore` on macOS / WebView2 Profile on Windows / WebView multi-profile on Android), instant `⌘1–9` / `Ctrl+1–9` switching (up to 20 accounts), idle hibernation |
| **Group Chat studio** | Commander dispatch + 4 scenario templates, image upload, Mermaid diagrams, 1-click shareable long-image PNG, multi-round auto-discussion, stop & quote-reply |
| **Per-account proxies** | Dedicated HTTP / SOCKS5 proxies & custom timezones; built-in Windows loopback auth relay with masked credential display |
| **Muse Code provider manager** | Safe `~/.config/muse/settings.json` management with 7 built-in presets + local loopback hot-switch proxy (no plaintext API keys on disk, zero terminal restarts) |
| **Usage & token analytics** | Per-account quota deltas / turns / estimated tokens + exact external BYOK token tracking, 14-day trend chart, CSV / JSON export |
| **Mobile companion (Muse Relay)** | Full-screen PWA synced via QR code: live desktop chat history, one-thumb account picker, direct LAN/Tailscale or 4G/5G `AES-256-GCM` E2EE relay |
| **Shared vault & encrypted sync** | Per-account workspace backup (`tasks` / `agents` / `skills` / `soul.md`) to Google Drive / iCloud / OneDrive or WebDAV; cross-platform `.musebackup` encrypted sync (`PBKDF2-SHA256` + `AES-256-GCM`) |
| **Quota handoff** | Live quota sync per account, one-click jump to the best-quota account, and context handoff into a fresh account |
| **Topbar drawer & login diagnostics** | Collapse the module bar to one pill with `><` (visible modules, incl. Muse Network, are toggleable in Settings); sign-in issues pinpoint Network/Proxy → Page → Session in the top bar, and single-chat video-limit hits auto-mark cooldown for one-click switching |

## Highlights in detail

### 1. Muse Network, Group Chat & team work

- **Muse Network** sits at the top beside Workspace and Group Chat (toggleable in
  Preferences → Visible topbar modules). It is a full operations center: Command, Chief of
  Staff, Team Directory, Task Board, Decisions, Reports, Activity, Status, Updates and
  Settings, with business + date filters, expert templates, Give Instruction, scheduled
  recurring tasks, completion tracking and daily briefings. Project teams still work as
  before: assign roles/responsibilities, break goals into dependent tasks, dispatch in
  parallel, attach skills per member, and let the integrator assemble the final output.
- **Group Chat** combines isolated Muse accounts, OpenAI-compatible APIs, and local CLIs
  (Claude Code / Codex CLI) in Commander Dispatch (Plan → Parallel Execute → Final Synthesis),
  Parallel, Review Pipeline, or A2A Relay modes, with ready-to-use templates, image upload,
  pure-SVG Mermaid diagrams, precision stop/quote-reply controls, and 2–5 round autonomous
  discussion.

### 2. Transfer, Handoff & Skills

- **Transfer** is for moving work, not just context: one click creates a complete export/backup
  file of the current chat (start to finish, including attachments), you pick the target account,
  and the file is carried into a new chat there and imported automatically with a prompt to
  continue from exactly where you left off.
- **Handoff** is the lightweight option: carry recent conversation context into the account with
  the most remaining quota.
- **Skills** turns your `SKILL.md` library into per-chat training. Import, edit, export, and
  organize skills once; attach one or several to any chat — on desktop, in the mobile relay, or
  in the Android app — whenever a task needs them.

### 3. Isolation, proxies & reliable switching

- **True container isolation**: cookies, `localStorage`, and `IndexedDB` stay strictly separated
  per account, with JSON / Netscape `cookies.txt` / HTTP `Cookie:` import, tags, and pinning.
- **Per-account proxies**: `http://`, `socks5://`, and authenticated
  `socks5://user:pass@host:port` with latency testing, masked credentials, and the Windows
  loopback auth relay for proxies WebView2 can't authenticate to directly.
- **Idle accounts restore properly**: hibernated accounts reopen on their last chat; if the page
  comes back broken (including the `Something went wrong` screen), the app detects it on
  switch-back and recovers automatically instead of leaving you on an error page.

### 4. Muse Code, usage analytics & mobile

- **Muse Code provider manager**: 7 presets (Local Magpie, OpenRouter, Gemini, OpenAI/GPT,
  Claude gateway, DeepSeek, Custom), automatic backup before first edit, 1-click restore to Meta
  defaults, and a local loopback proxy (`127.0.0.1:18421/v1`) that hot-switches providers with
  zero terminal restarts and exact token accounting.
- **Usage dashboard**: filter by Today / 7 Days / 30 Days / All Time, 14-day trend chart,
  per-account quota `%` deltas, and CSV / JSON export.
- **Muse Relay mobile companion**: pair in seconds via offline QR code — LAN/Tailscale direct,
  or your own free self-hosted [`relay-worker/`](./relay-worker/README.md) for 4G/5G with
  `AES-256-GCM` end-to-end encryption and zero server storage. The native **Android app** is a
  full multi-account client of its own, with the same Transfer, Skills, and Muse Network.

<img src="./docs/assets/muse-manager-divider.svg" alt="" width="100%" />

## Download

Installers are published on this repo's
**[GitHub Releases](https://github.com/shantoaitools/muse-manager/releases/latest)**
page. Current version: **1.9.13.2**.

| Platform | Release asset | Notes |
| :--- | :--- | :--- |
| **Windows 10 / 11 (x64)** | `Muse-Manager-<version>-Windows-x64-setup.exe` | NSIS installer. If SmartScreen appears on first run, click **"More info" → "Run anyway"**. |
| **Android 8.0+** | `Muse-Manager-<version>-Android.apk` | Native multi-account app (Chromium 119+ WebView recommended). Allow installs from your browser/files app if Android asks. |
| **macOS 14+ (Apple Silicon)** | `Muse-Manager-<version>-macOS-*.dmg` | If Gatekeeper flags the unsigned open-source app on first launch, run `xattr -cr "/Applications/Muse Manager.app"` in Terminal. |
| **Linux (x64)** | `Muse-Manager-<version>-Linux-amd64.deb` / `Muse-Manager-<version>-Linux-x86_64.AppImage` | Built on Ubuntu 24.04 (WebKitGTK); runs on Ubuntu 24.04 and newer. In-app update opens the release page for manual install. |

Each asset ships with a matching `.sha256` file, and the in-app updaters verify the checksum
before installing.

**Direct downloads — v1.9.13.2**

- [Windows x64 installer](https://github.com/shantoaitools/muse-manager/releases/download/v1.9.13.2/Muse-Manager-1.9.13.2-Windows-x64-setup.exe)
- [Android APK](https://github.com/shantoaitools/muse-manager/releases/download/v1.9.13.2/Muse-Manager-1.9.13.2-Android.apk)
- [Linux .deb](https://github.com/shantoaitools/muse-manager/releases/download/v1.9.13.2/Muse-Manager-1.9.13.2-Linux-amd64.deb)
- [Linux AppImage](https://github.com/shantoaitools/muse-manager/releases/download/v1.9.13.2/Muse-Manager-1.9.13.2-Linux-x86_64.AppImage)
- [All releases](https://github.com/shantoaitools/muse-manager/releases)

## Quick start

1. **Install** the build for your platform from the table above and open **Muse Manager**.
2. **Add your accounts** — each one signs in inside its own isolated container. Switch instantly
   with `⌘1–9` / `Ctrl+1–9`, or click an account card.
3. **Work as a team** — open **Muse Network** at the top, create a project, give each account a
   responsibility, and dispatch tasks.
4. **Move or train a chat** — use **Transfer** to move the current chat to another account in
   full, or **Skills** to attach `SKILL.md` files that train Muse for the task at hand.
5. **Take it mobile** — install the Android app, or pair Muse Relay from the desktop app with
   the QR code and add it to your phone's home screen.
6. **Stay updated** — the app checks this repo for new versions and updates in place; you don't
   need to reinstall by hand.

## How updates work

<img src="./docs/assets/muse-manager-workflow.svg" alt="Upstream check, careful merge, verify and build, release and update" width="100%" />

Muse Manager is a customized build, so updates are handled deliberately:

- **In-app updates** on Windows, macOS, and Android check
  `shantoaitools/muse-manager` releases — never upstream — and verify SHA-256 before
  installing.
- **Upstream sync is automatic**: new upstream releases are detected on a schedule, merged while
  preserving all customizations (English-only, Muse Network, Transfer, Skills, reliability
  fixes, rename), then verified and built. A release is published **only if checks and builds
  succeed**; otherwise the blocker is reported instead of shipping something broken.
- **Version scheme**: `<upstream core>.<n>` — this build is `1.9.13.2`, based on
  upstream core `1.9.13`; our next release on this core is `1.9.13.3`, and the
  next upstream core starts again at `.1`.

Full details, endpoints, and maintainer steps: **[UPDATING.md](./UPDATING.md)**.

## Architecture

| Part | Location | Stack |
| :--- | :--- | :--- |
| Desktop UI (shared) | [`src/renderer/`](./src/renderer) | TypeScript + Vite |
| Shared logic (network, transfer, skills, quota, sync) | [`src/shared/`](./src/shared) | TypeScript, unit-tested in [`src/tests/`](./src/tests) |
| macOS app | [`macos/`](./macos) | Swift 6 + AppKit + WebKit (`WKWebsiteDataStore` per account) |
| Windows app | [`windows/`](./windows) | Rust + Tauri v2 + WebView2 profiles |
| Android app | [`android/`](./android) | Kotlin + Jetpack Compose + WebView multi-profile |
| Mobile relay companion | [`src/mobile/`](./src/mobile) | TypeScript PWA served by the desktop app |
| 4G/5G E2EE relay (optional, self-hosted) | [`relay-worker/`](./relay-worker/README.md) | Cloudflare Worker |
| Website & docs | [`docs/`](./docs) | Static HTML, published via GitHub Pages |

## Build from source

```bash
# macOS (macOS 14+, Swift 6, Node.js 20+)
npm install
npm run build:app   # Outputs dist/Muse Manager.app
npm start           # Build and launch

# Windows (Rust stable, Node.js 20+)
npm install
npm run build:win   # Audit gate + UI builds + NSIS setup installer

# Typecheck, audit gate & unit tests
npm run typecheck
npm run audit:gate
npm test
```

Android builds run in CI (`.github/workflows/build-android.yml`) or from Android Studio with the
project in [`android/`](./android). Release builds for all platforms (Windows, macOS, Android, Linux) are produced by the
GitHub Actions workflows in [`.github/workflows/`](./.github/workflows) when a version tag is
pushed — see [UPDATING.md](./UPDATING.md).

## FAQ & troubleshooting

**Windows SmartScreen / macOS Gatekeeper warns on first launch.**
The builds are open-source and unsigned. On Windows choose **"More info" → "Run anyway"**; on
macOS run `xattr -cr "/Applications/Muse Manager.app"` once in Terminal. The in-app updater
handles quarantine itself after that.

**An account I haven't opened for a while shows an error.**
That used to happen when an idle account's page went stale. Muse Manager now health-checks the
page when you switch back, recognizes the `Something went wrong` error screen, and reloads with
bounded retries until the chat is back — no manual refresh or re-login needed. If a page is ever
stuck, switching away and back triggers the same recovery.

**Transfer vs. Handoff — which should I use?**
Use **Transfer** when the work itself must move: it exports the complete chat (with attachments
and progress) into a new chat in another account. Use **Handoff** for a quick context carry-over
to the best-quota account.

**Where do my skills live, and do they sync?**
Skills are `SKILL.md` files in the built-in library (import / edit / export / delete). They
persist across restarts and accounts, can be attached to any chat, assigned per member in Muse
Network, and travel with the encrypted `.musebackup` / WebDAV sync.

**Why isn't an update showing up?**
Updates come only from this repo's published releases, and a release is published only after all
platform builds pass. If no newer release exists yet, the app correctly reports that you're up
to date. Android additionally requires the new APK to be signed with the same key as the
installed one; if Android refuses an update, install the latest APK from Releases (your account
data is kept unless you uninstall first).

**Is my data private?**
Accounts are isolated on-device, backups and WebDAV sync are end-to-end encrypted locally
(`PBKDF2-SHA256` + `AES-256-GCM`), and the mobile relay is either direct on your LAN/Tailscale or
through your own self-hosted worker with `AES-256-GCM` E2EE. No shared public relay is hardcoded.
See [PRIVACY.md](./PRIVACY.md) for the full network & data transparency list (local-first, zero telemetry).

**Something else broken?**
Open an issue on [this repo](https://github.com/shantoaitools/muse-manager/issues)
with your platform, app version (shown in the top bar), and what you expected to happen.

<img src="./docs/assets/muse-manager-divider.svg" alt="" width="100%" />

## Contributing

Issues and focused pull requests are welcome. Please keep the interface and documentation
**English-only**, preserve account isolation and privacy guarantees, and run
`npm run typecheck`, `npm test`, and `npm run audit:gate` before submitting. For a bug report,
include your platform, Muse Manager version, steps to reproduce, and a screenshot with private
account details hidden.

## License & credits

MIT License — see [LICENSE](./LICENSE).

Muse Manager is based on the open-source
[lucaisgrowing/muse-switcher](https://github.com/lucaisgrowing/muse-switcher) project (MIT),
with the customizations described above. Upstream is credited here and used as the sync source;
all downloads and in-app updates for this build come from
[shantoaitools/muse-manager](https://github.com/shantoaitools/muse-manager).

Thanks to the upstream contributors whose work this build merges — see the
[upstream contributors graph](https://github.com/lucaisgrowing/muse-switcher/graphs/contributors)
and this repo's own [contributors](https://github.com/shantoaitools/muse-manager/graphs/contributors).
