# Updating & Upstream Sync

This build is a customized derivative of the upstream open-source project
[lucaisgrowing/muse-switcher](https://github.com/lucaisgrowing/muse-switcher)
(MIT). **All in-app updates come from our repo,
[shantoaitools/muse-manager](https://github.com/shantoaitools/muse-manager),
never from upstream.** Upstream is only an attribution credit and the sync
source described below.

## Update endpoints (per platform)

Every updater checks the same endpoint and only trusts download URLs under
our repo (plus GitHub's asset CDN hosts, reached by redirect):

```
GET https://api.github.com/repos/shantoaitools/muse-manager/releases/latest
```

| Platform | Code | Trusted download path | Asset picked from the release |
| --- | --- | --- | --- |
| Windows | `windows/src-tauri/src/updater.rs` | `github.com/shantoaitools/muse-manager/releases/download/…` | `*-Windows-x64-setup.exe` (NSIS), SHA-256 verified |
| macOS | `macos/Sources/Updater.swift` | same | `*-macOS-arm64.zip` for in-place update (`.dmg` fallback for manual install), SHA-256 verified |
| Android | `android/…/data/WebDavSync.kt` + `UpdateInstaller.kt` | same | `*-Android.apk`, SHA-256 verified |
| Linux | `windows/src-tauri/src/updater.rs` (shared Tauri shell) | same | No in-app installer: update check offers the release page; manual `.deb` / `.AppImage` install |
| Mobile relay (PWA) | `src/mobile/main.ts` | n/a (link only) | GitHub link points to our repo; the PWA itself updates when the desktop host serves a new build |

Release asset names start with `Muse-Manager-` (the app was renamed from
its upstream name). Every updater also accepts the legacy `Muse-Switcher-`
prefix and prefers `Muse-Manager-*`, so the rename can never break updates
for installed builds.
Each installer asset is published with a matching `<asset>.sha256` file;
updaters prefer GitHub's native asset `digest` and fall back to the
`.sha256` file, and abort the install if neither verifies.

## Version scheme

```
<upstream core>.<n>        e.g. 1.9.11.1, 1.9.11.2, then 1.9.12.1
```

- The first three numbers are the upstream (Muse Switcher) release this
  build is based on. When upstream releases a new version, that core goes
  in first; the fourth number is our own release count on that core,
  starting at 1 and incrementing (`.1`, `.2`, `.3`, …) for each of our
  releases, resetting to `.1` on the next upstream core.
- Ordering:

  ```
  1.9.11 < 1.9.11.1 < 1.9.11.2 < 1.9.12.1
  ```

  A plain core counts as revision 0. Legacy `<core>-custom.<n>` versions
  (releases up to `1.9.9-custom.9`) still parse as core + revision n in
  every updater, so old installs are offered new-style updates
  (`1.9.11.1` > `1.9.9-custom.8`). The compare logic is implemented
  identically in macOS (`compareSemver`), Windows (`compare_semver`),
  Android (`compareSemver`) and shared TypeScript
  (`src/shared/version.ts`, pinned by `src/tests/version.test.ts`).
- Release tag = `v` + version, e.g. `v1.9.11.1`. Workflows refuse to
  attach assets when the tag does not match `package.json`.
- Where the version lives:
  - `package.json`, `macos/Info.plist` (`CFBundleShortVersionString`),
    Android `versionName` (via workflow / Gradle property),
    `src/shared/whats-new.ts`, `UPSTREAM_BASE.json`, README/docs:
    the full `1.9.11.1`.
  - `windows/src-tauri/Cargo.toml` and `tauri.conf.json`: numeric core
    only (`1.9.11`), because Cargo/NSIS version fields are semver/numeric.
    The full version shown in the UI and used by the Windows updater is
    the `app_version` constant in `windows/src-tauri/src/lib.rs` — bump
    it with every release (audit gate checks it matches `package.json`).
  - macOS `CFBundleVersion` is a plain increasing build number;
    bump it every release.
  - Android `versionCode` = `((major*100 + minor)*100 + patch)*100 + n`
    (e.g. `1.9.11.1` → `1091101`), computed by
    `.github/workflows/build-android.yml`. It must increase every release
    or Android will refuse the update. This assumes minor/patch/n each
    stay below 100.

`UPSTREAM_BASE.json` records the upstream repo, the base version and commit
we are synced to, our version, and the last sync date. Update it on every
sync and every custom release.

## Automatic flow (normal case)

Responsibility: **Muse**, on a scheduled check (daily, Asia/Dhaka), plus the
weekly detection workflow in this repo. **No user approval is required
before merging upstream** — the safety gate is verification, not approval.

1. **Detect.** `.github/workflows/upstream-sync-check.yml` runs weekly
   (Mon 09:17 Asia/Dhaka) and on demand. It compares upstream's latest
   release and `main` commits against `UPSTREAM_BASE.json`. If upstream is
   newer, it opens or updates **one** tracking issue labelled
   `upstream-sync` (upstream version, release-notes link, changed areas).
   If upstream is not newer, it does nothing. It never merges.
2. **Merge.** Muse fetches upstream, merges the new upstream release into
   our branch **preserving all customizations** (English-only, Transfer,
   network fix, Skills, Muse Network, update system, rename, README), and
   resolves conflicts in favour of keeping both upstream fixes and our
   features. New upstream non-English strings are translated/removed to
   keep the app English-only; new upstream update endpoints/links are
   repointed to our repo (the audit gate fails if an updater points
   upstream again).
3. **Bump.** Set the new version (`<new core>.1` for a new upstream core, or
   increment the fourth number for our own release on the same core) in every location listed
   above, update `UPSTREAM_BASE.json` (base version/commit, our version,
   sync date), and add a `whats-new` entry.
4. **Verify.** Run the audit gate, typecheck, and unit tests (TS, Rust,
   Android) plus platform builds. **Release only if checks and builds
   succeed.** If anything fails and cannot be fixed safely, stop, do not
   tag or release, and report the blocker (comment on the tracking issue).
   Never publish a broken build to make the schedule.
5. **Tag & build.** Push tag `v<version>`. The four build workflows
   (`build-windows.yml`, `build-macos.yml`, `build-android.yml`,
   `build-linux.yml`) build the NSIS installer, macOS `.dmg` + updater
   `.zip`, Android `.apk`, and Linux `.deb` + `.AppImage`, each
   with a `.sha256`, and attach them to a **draft** GitHub Release in our
   repo (created automatically if missing).
6. **Publish.** After the workflows succeed and the draft contains
   every expected asset, publish the release with English release notes
   (what changed upstream, what changed in our customizations). Only then
   do in-app updaters on Windows/macOS/Android see it via
   `releases/latest`. The mobile relay PWA ships inside the desktop
   builds, so it updates with them.
7. **Close the loop.** Comment the outcome on the `upstream-sync` tracking
   issue (merged version, release link) and close it. The issue is the log
   of the sync, not an approval request.

## Manual maintainer steps (fallback)

```bash
# 1. See what upstream has
gh api repos/lucaisgrowing/muse-switcher/releases/latest --jq .tag_name
cat UPSTREAM_BASE.json

# 2. Merge upstream into our branch, preserving customizations
git remote add upstream https://github.com/lucaisgrowing/muse-switcher.git  # once
git fetch upstream --tags
git merge <upstream-tag>   # resolve conflicts; keep custom features + English-only

# 3. Bump version everywhere (see list above) + UPSTREAM_BASE.json + whats-new
# 4. Verify
npm run audit:gate && npm run typecheck && npm test
#    (plus cargo test in windows/src-tauri and gradle testDebugUnitTest in android/)

# 5. Tag and push; workflows build and attach assets to a draft release
git tag v<version> && git push origin main v<version>

# 6. When Windows + macOS + Android (+ Linux) workflows are green and all assets
#    (installer/.dmg/.zip/.apk/.deb/.AppImage + .sha256 files) are on the draft, publish it
gh release edit v<version> --draft=false
```

To rebuild assets for an existing release without a new tag, run the build
workflows manually (`workflow_dispatch`) with `release_tag` set to that
release's tag; the tag must still match `package.json`.

## Safety rules

- **Never release broken.** A failed check/build means no tag, no publish —
  report the blocker instead. A draft release with missing platform assets
  must stay a draft: `releases/latest` would otherwise offer an update some
  platforms cannot download.
- **Never point updaters upstream.** If a merge reintroduces an upstream
  update endpoint, trusted-host path, or repo/issue link, repoint it to
  `shantoaitools/muse-manager` before releasing (audit gate
  section 14 enforces this for the updaters).
- **Keep signing continuity** (see limitations): changing the Android
  signing key or macOS bundle identity breaks in-place updates for
  installed users.
- The Telegram release notifier is opt-in only
  (`TELEGRAM_NOTIFY_ENABLED=true` repo variable + our own bot/chat
  secrets); leave it off unless announcements should go to our chat.

## Known limitations

- **macOS signing/notarization:** builds are ad-hoc signed
  (`codesign --sign -`), not Developer ID signed or notarized. Gatekeeper
  may warn on first launch (`xattr -cr "/Applications/Muse Manager.app"`
  clears quarantine; the in-app updater does this itself). Proper
  notarization needs an Apple Developer account and CI secrets.
- **Android signing key continuity:** release APKs must always be signed
  with the same keystore (`ANDROID_KEYSTORE_BASE64` / alias / passwords in
  repo secrets). If the secrets are absent, CI falls back to the debug
  key, and users who installed a differently-signed build must uninstall
  before updating. Users coming from the upstream-signed APK likewise
  cannot update in place to our build.
- **Windows signing:** the NSIS installer is unsigned; SmartScreen may warn
  on first run ("More info" → "Run anyway").
- **Version style:** releases are `<upstream core>.<n>` (e.g. `v1.9.11.1`,
  then `v1.9.11.2`; a new upstream core restarts at `.1`). Legacy
  `-custom.<n>` tags still parse for update comparison.
