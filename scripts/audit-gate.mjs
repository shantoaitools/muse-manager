#!/usr/bin/env node
/**
 * Automated Pre-Commit / Pre-Release Security, Parity & UI Integrity Gate
 * Run via: npm run audit:gate
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const errors = [];
const checks = [];

function read(rel) {
  // Normalize CRLF (Windows checkouts) so content assertions are platform-stable.
  return fs.readFileSync(path.join(ROOT, rel), "utf8").replace(/\r\n/g, "\n");
}

function assert(cond, msg) {
  if (cond) {
    checks.push(`OK: ${msg}`);
  } else {
    errors.push(`FAIL: ${msg}`);
  }
}

// 1. Version parity across all 4 manifests (+ optional CI tag)
const pkg = JSON.parse(read("package.json"));
const pkgVer = String(pkg.version || "").trim();
const plist = read("macos/Info.plist");
const plistVer = (plist.match(/<key>CFBundleShortVersionString<\/key>\s*<string>([^<]+)<\/string>/) || [])[1]?.trim();
const cargoToml = read("windows/src-tauri/Cargo.toml");
const cargoVer = (cargoToml.match(/^version\s*=\s*"([^"]+)"/m) || [])[1]?.trim();
const tauriConf = JSON.parse(read("windows/src-tauri/tauri.conf.json"));
const tauriVer = String(tauriConf.version || "").trim();

assert(Boolean(pkgVer), `package.json version present (${pkgVer})`);
assert(plistVer === pkgVer, `macos/Info.plist version (${plistVer}) matches package.json (${pkgVer})`);
// Cargo/tauri stay at the numeric core (semver/NSIS fields); the full
// "<core>.<n>" version lives in package.json/Info.plist and the app_version
// constant in lib.rs, which the Windows UI + updater use.
const pkgCoreVer = pkgVer.split("-")[0].split(".").slice(0, 3).join(".");
assert(cargoVer === pkgCoreVer, `windows/src-tauri/Cargo.toml version (${cargoVer}) matches package.json core (${pkgCoreVer})`);
assert(read("windows/src-tauri/src/lib.rs").includes(`let app_version = "${pkgVer}"`),
  `windows lib.rs app_version matches package.json (${pkgVer})`);
assert(tauriVer === pkgCoreVer, `windows/src-tauri/tauri.conf.json version (${tauriVer}) matches package.json core (${pkgCoreVer})`);

if (process.env.GITHUB_REF_TYPE === "tag" && process.env.GITHUB_REF_NAME) {
  const tagVer = process.env.GITHUB_REF_NAME.replace(/^v/, "");
  assert(tagVer === pkgVer, `git tag (${tagVer}) matches package.json (${pkgVer})`);
}

// 2. CSS custom properties integrity (every var(--x) used in styles.css must be defined)
function checkCssVars(cssPath) {
  const css = read(cssPath);
  const defined = new Set();
  for (const m of css.matchAll(/(--[a-zA-Z0-9_-]+)\s*:/g)) {
    defined.add(m[1]);
  }
  const missing = new Set();
  for (const m of css.matchAll(/var\(\s*(--[a-zA-Z0-9_-]+)\s*[,)]/g)) {
    if (!defined.has(m[1])) missing.add(m[1]);
  }
  assert(
    missing.size === 0,
    `${cssPath}: zero undefined CSS variables${missing.size ? ` (missing: ${[...missing].join(", ")})` : ""}`
  );
}
checkCssVars("src/renderer/styles.css");
checkCssVars("src/mobile/styles.css");

// 3. Static CSS class coverage check for critical renderer & mobile classes
function checkCssClassesPresent(cssPath, requiredClasses) {
  const css = read(cssPath);
  const missing = requiredClasses.filter((cls) => !new RegExp(`\\.${cls}(?![a-zA-Z0-9_-])`).test(css));
  assert(
    missing.length === 0,
    `${cssPath}: critical classes present${missing.length ? ` (missing: ${missing.join(", ")})` : ""}`
  );
}
checkCssClassesPresent("src/renderer/styles.css", [
  "mc-intro-box",
  "mc-guide",
  "mc-status-grid",
  "mc-status-card",
  "mc-preset-grid",
  "usage-toolbar",
  "usage-range-seg",
  "floating-topbar-notice",
  "pulse-badge",
  "warm-ready",
  "pinned",
  "grp-tpl-grid",
  "grp-tpl-card",
  "gm-mermaid-card",
  "gm-code-wrap",
  "msg-quote-ref",
  "msg-att-thumb",
  "composer-quote-chip",
  "composer-att-strip",
  "rounds-picker",
  "share-preview-frame",
  "lightbox-img",
  "danger-btn",
]);
checkCssClassesPresent("src/mobile/styles.css", [
  "space-full-wrap",
  "space-mirror-busy",
  "space-mirror-busy-pill",
  "space-mirror-progress",
]);

// 4. Mobile PWA XSS & iframe bridge invariants
const mobileMain = read("src/mobile/main.ts");
assert(
  mobileMain.includes("esc(transportStatus.hostOnline ?") &&
    !mobileMain.includes("${transportStatus.hostOnline ?"),
  "src/mobile/main.ts: transportStatus.error escaped"
);
assert(mobileMain.includes("function safeImageDataUrl("), "src/mobile/main.ts: safeImageDataUrl validator present");
assert(mobileMain.includes("function sanitizeSpaceHtml("), "src/mobile/main.ts: sanitizeSpaceHtml sanitizer present");
assert(mobileMain.includes("ev.source !== liveFrame.contentWindow"), "src/mobile/main.ts: postMessage ev.source verified");
assert(mobileMain.includes("data.nonce !== spaceBridgeNonce"), "src/mobile/main.ts: postMessage per-render nonce verified");

// 5. Shared crypto PBKDF2 upper bound
const sharedCrypto = read("src/shared/crypto-sync.ts");
assert(sharedCrypto.includes("1_000_000") && sharedCrypto.includes("Number.isInteger"), "src/shared/crypto-sync.ts: PBKDF2 iterations bounded");

// 6. Relay worker syntax & protocol invariants
const workerJs = read("relay-worker/src/worker.js");
assert(workerJs.includes("version: 2") && workerJs.includes("authHeader: true"), "relay-worker: advertises v2 authHeader capability on /health");
assert(workerJs.includes('"Sec-WebSocket-Protocol": selectedProto'), "relay-worker: echoes Sec-WebSocket-Protocol on 101");
assert(workerJs.includes("MAX_CLIENTS_PER_ROOM"), "relay-worker: enforces client connection cap");
assert(workerJs.includes("message.byteLength"), "relay-worker: checks binary size before TextDecoder");
try {
  execFileSync(process.execPath, ["--check", path.join(ROOT, "relay-worker/src/worker.js")], { stdio: "pipe" });
  checks.push("OK: relay-worker/src/worker.js passes node --check");
} catch (err) {
  errors.push(`FAIL: relay-worker/src/worker.js syntax error: ${err.message}`);
}

// 7. macOS Swift security & reliability invariants
const macApp = read("macos/Sources/AppController.swift");
assert(macApp.includes("func isBundledUiUrl("), "macOS AppController: bundled ui/ origin check present");
assert(macApp.includes("decidePolicyFor navigationAction"), "macOS AppController: uiWebView navigation guard present");
assert(macApp.includes("isSafeExternalHttpUrl("), "macOS AppController: http/https scheme check on NSWorkspace.open");
assert(
  (macApp.match(/relayService\?\.stop\(\)/g) || []).length === 1,
  "macOS AppController: relayService?.stop() only called in applicationWillTerminate (not download handlers)"
);
assert(
  (macApp.match(/UUID\(uuidString:/g) || []).length === 1,
  "macOS AppController: all DataStore lookups go through deterministicDataStoreUUID"
);
const macExt = read("macos/Sources/ExternalTransport.swift");
assert(macExt.includes("getaddrinfo(") && macExt.includes("isForbiddenSockaddr("), "macOS ExternalTransport: webhook DNS + IP SSRF guard present");
const macProxy = read("macos/Sources/MuseCodeProxy.swift");
assert(macProxy.includes("addingReportingOverflow") && macProxy.includes("isAllowedLoopbackHost"), "macOS MuseCodeProxy: chunked overflow & DNS rebinding guards present");
const macRelay = read("macos/Sources/RelayService.swift");
assert(macRelay.includes("Bearer \\(hostToken)") && macRelay.includes("probeRelayWorkerSupportsHeaderAuth"), "macOS RelayService: prefers Bearer header auth with explicit v1 Worker version probe");
assert(macRelay.includes("seenE2eeReplayKeys") && macRelay.includes("maxRelayBodyBytes"), "macOS RelayService: E2EE replay guard & body cap present");
const macUpdater = read("macos/Sources/Updater.swift");
assert(macUpdater.includes("/shantoaitools/muse-manager/releases/download/") && macUpdater.includes("--proto-redir"), "macOS Updater: repo path & curl https-only redirect guard present");

// 8. Windows Rust security & reliability invariants
const winLib = read("windows/src-tauri/src/lib.rs");
assert(!winLib.includes("block_on("), "Windows lib.rs: no main-thread block_on deadlock");
const winMgr = read("windows/src-tauri/src/manager.rs");
assert(winMgr.includes("fn is_safe_account_id(") && winMgr.includes("fn safe_profile_dir("), "Windows manager.rs: account profile path traversal guard present");
assert(winMgr.includes("fn remap_group_chat_account_ids("), "Windows manager.rs: backup import migrates group chat account references");
assert(winMgr.includes("fn is_safe_external_http_url("), "Windows manager.rs: openExternalUrl http/https scheme guard present");
const winRelay = read("windows/src-tauri/src/relay.rs");
assert(winRelay.includes("Bearer {host_token}") && winRelay.includes("probe_relay_worker_supports_header_auth"), "Windows relay.rs: prefers Bearer header auth with explicit v1 Worker version probe");
assert(winRelay.includes("seen_replay_keys") && winRelay.includes("diag{:08x}"), "Windows relay.rs: E2EE replay guard & zero-padded diag_room present");
const winProxy = read("windows/src-tauri/src/muse_code_proxy.rs");
assert(winProxy.includes("is_allowed_loopback_host") && winProxy.includes("MAX_PROXY_RESPONSE_BYTES"), "Windows muse_code_proxy.rs: loopback host & response cap present");
const winProxyRelay = read("windows/src-tauri/src/proxy_relay.rs");
assert(winProxyRelay.includes("is_http_connect_200") && winProxyRelay.includes("impl Drop for ProxyRelay"), "Windows proxy_relay.rs: strict CONNECT status & Drop cleanup present");
const winUpdater = read("windows/src-tauri/src/updater.rs");
assert(winUpdater.includes("/shantoaitools/muse-manager/releases/download/") && winUpdater.includes("is_trusted_updater_hop"), "Windows updater.rs: repo path & per-hop redirect allowlist present");
const winGroup = read("windows/src-tauri/src/group_engine.rs");
assert(winGroup.includes("kill_on_drop(true)") && winGroup.includes("parsed.set_host("), "Windows group_engine.rs: CLI kill_on_drop & trailing-dot DNS pin normalization present");
const winScripts = read("windows/src-tauri/src/muse_scripts.rs");
assert(!winScripts.includes('.replace("__ADAPTER__", &a_json)\n    .replace("__JOB_ID__"'), "Windows muse_scripts.rs: single JSON payload substitution (no chained replace injection)");

// 9. v1.9.0 Group Chat parity & security invariants
const mermaidLite = read("src/renderer/mermaid-lite.ts").replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
assert(!mermaidLite.includes("foreignObject"), "mermaid-lite.ts: zero <foreignObject> in code (Canvas PNG safe)");
assert(macApp.includes("stopGroupGeneration") && macApp.includes("saveGroupShareImage") && macApp.includes("runCommanderPipeline"), "macOS AppController: v1.9.0 commander/stop/share IPCs present");
assert(winMgr.includes("stopGroupGeneration") && winMgr.includes("saveGroupShareImage") && winMgr.includes("run_commander_pipeline"), "Windows manager.rs: v1.9.0 commander/stop/share IPCs present");
assert(macApp.includes("groupRunGen") && winMgr.includes("group_cancel_flags"), "Both platforms track group generation cancellation cleanly");

// 10. v1.9.1 Shared Relay Vault & Auto-Handoff security invariants
const macVault = read("macos/Sources/RelayVaultService.swift");
assert(
  macVault.includes("resolveSafeLocalVaultRoot") &&
    macVault.includes("isSafeVaultFileName") &&
    macVault.includes("O_NOFOLLOW") &&
    macVault.includes("resolvingSymlinksInPath"),
  "macOS RelayVaultService: O_NOFOLLOW symlink-safe IO, canonical containment & filename guard present"
);
assert(
  macVault.includes("https://www.googleapis.com/drive/v3/files") &&
    macVault.includes("NoRedirectRelayVaultDelegate") &&
    macVault.includes("isValidDriveId") &&
    macVault.includes("redactToken"),
  "macOS RelayVaultService: Google Drive host pinned, ID validated, redirects disabled & tokens redacted"
);
assert(
  macVault.includes("autoRelayCooldownMs") &&
    macApp.includes("relayVaultInFlight") &&
    macApp.includes("relayVaultLatchedAccounts"),
  "macOS RelayVault: anti-loop cooldown, hysteresis latch & in-flight reentrancy guard present"
);
const winVault = read("windows/src-tauri/src/relay_vault.rs");
assert(
  winVault.includes("resolve_safe_local_vault_root") &&
    winVault.includes("is_safe_vault_file_name") &&
    winVault.includes("Prefix::Disk") &&
    winVault.includes("is_symlink_path"),
  "Windows relay_vault.rs: disk-only UNC block, symlink rejection & filename guard present"
);
assert(
  winVault.includes("https://www.googleapis.com/drive/v3/files") &&
    winVault.includes("Policy::none()") &&
    winVault.includes("is_valid_drive_id") &&
    winVault.includes("to_ascii_lowercase"),
  "Windows relay_vault.rs: Google Drive pinned, ID validated, redirects disabled & UTF-8-safe XML parser present"
);
assert(
  winVault.includes("AUTO_RELAY_COOLDOWN_MS") &&
    winMgr.includes("relay_vault_sem") &&
    winMgr.includes("relay_vault_latched_accounts"),
  "Windows relay_vault: anti-loop cooldown, hysteresis latch & RAII semaphore guard present"
);

// 11. Anti-false-logout invariants (never auto-hit /api/logout or invalidate on transient 403 / arbitrary /api/* 401)
assert(
  !macApp.includes("https://muse.ai/api/logout"),
  "macOS AppController: must never auto-navigate to /api/logout on heuristic staleSession"
);
const macScripts = read("macos/Sources/MuseScripts.swift");
assert(
  !macScripts.includes("markAuthInvalid('muse_sub_auth')") &&
    !macScripts.includes("markAuthInvalid('http_401')") &&
    macScripts.includes("authCheck.failCount >= 2") &&
    !winScripts.includes("markAuthInvalid('muse_sub_auth')") &&
    !winScripts.includes("markAuthInvalid('http_401')") &&
    winScripts.includes("authCheck.failCount >= 2"),
  "Both platforms: require >=2 core-auth 401 failures and never invalidate on quota action or arbitrary /api/* errors"
);

// 12. Release version sync across all platforms and official website
{
  const pkgVersion = JSON.parse(read("package.json")).version;
  const tauriConfRaw = read("windows/src-tauri/tauri.conf.json");
  const cargoTomlRaw = read("windows/src-tauri/Cargo.toml");
  const androidGradleRaw = read("android/app/build.gradle.kts");
  const docsEn = read("docs/index.html");
  const docsV2En = read("docs/v2/index.html");
  const nsisHooksRaw = read("windows/src-tauri/installer-hooks.nsh");
  assert(
    !/taskkill[^\n]*\/T\b/i.test(nsisHooksRaw) &&
      nsisHooksRaw.includes("taskkill") &&
      nsisHooksRaw.includes("SetLnkAppUserModelId"),
    "installer-hooks.nsh: taskkill without /T (in-app auto-update) + shortcut/AUMID refresh preserved"
  );
  assert(
    !fs.existsSync(path.join(ROOT, "windows/src-tauri/nsis/hooks.nsh")),
    "installer-hooks.nsh is the single NSIS hooks file (no upstream nsis/hooks.nsh duplicate)"
  );

  assert(
    tauriConfRaw.includes(`"version": "${pkgVersion.split("-")[0].split(".").slice(0, 3).join(".")}"`) &&
      cargoTomlRaw.includes(`version = "${pkgVersion.split("-")[0].split(".").slice(0, 3).join(".")}"`) &&
      (androidGradleRaw.includes(`versionName = "${pkgVersion}"`) ||
        androidGradleRaw.includes("versionName = appVersionName")),
    `Platform manifests match package.json version (${pkgVersion}; tauri.conf/Cargo core-only)`
  );
  // Download buttons point at our repo's latest release (direct asset URLs
  // would 404 before the first custom release exists). Release assets are
  // Muse-Manager-*; Muse-Switcher-* remains only as the legacy updater
  // fallback prefix (section 14).
  assert(
    docsEn.includes(`v${pkgVersion}`) &&
      docsEn.includes("github.com/shantoaitools/muse-manager/releases/latest") &&
      !docsEn.includes("lucaisgrowing/muse-switcher/releases") &&
      docsV2En.includes(`v${pkgVersion}`) &&
      docsV2En.includes("github.com/shantoaitools/muse-manager/releases/latest") &&
      !docsV2En.includes("lucaisgrowing/muse-switcher/releases"),
    `Official website (docs/index.html, docs/v2/index.html) synced to v${pkgVersion} and our repo`
  );
}

// 13. English-only docs: no localized pages/readme may reappear
for (const rel of ["docs/zh.html", "docs/v2/zh.html", "docs/guide-zh.html", "docs/sponsor-zh.html", "README.zh-CN.md"]) {
  assert(!fs.existsSync(path.join(ROOT, rel)), `English-only: ${rel} absent`);
}

// 14. Update source: in-app updaters must target OUR repo, never upstream.
// Upstream (lucaisgrowing/muse-switcher) is attribution/sync source only.
{
  const OUR_API = "https://api.github.com/repos/shantoaitools/muse-manager/releases/latest";
  const updaterFiles = {
    "macos/Sources/Updater.swift": read("macos/Sources/Updater.swift"),
    "windows/src-tauri/src/updater.rs": read("windows/src-tauri/src/updater.rs"),
    "android WebDavSync.kt": read("android/app/src/main/java/org/museswitcher/android/data/WebDavSync.kt"),
  };
  for (const [name, rawSrc] of Object.entries(updaterFiles)) {
    // Negative test cases may name the upstream URL; only production code is checked.
    const src = rawSrc.split("#[cfg(test)]")[0];
    assert(src.includes(OUR_API), `${name}: update check targets our repo`);
    assert(
      src.includes("/shantoaitools/muse-manager/releases/download/"),
      `${name}: trusted download path is our repo`
    );
    assert(
      !src.includes("lucaisgrowing/muse-switcher/releases") &&
        !src.includes("repos/lucaisgrowing/muse-switcher"),
      `${name}: no upstream update endpoint/trust path remains`
    );
    assert(
      src.includes("muse-manager-") && src.includes("muse-switcher-"),
      `${name}: accepts both Muse-Manager-* and Muse-Switcher-* asset names`
    );
  }
  const base = JSON.parse(read("UPSTREAM_BASE.json"));
  assert(base.ourRepo === "shantoaitools/muse-manager", "UPSTREAM_BASE.json: ourRepo is our repo");
  assert(base.upstreamRepo === "lucaisgrowing/muse-switcher", "UPSTREAM_BASE.json: upstreamRepo recorded");
  assert(base.ourVersion === pkgVer, `UPSTREAM_BASE.json ourVersion (${base.ourVersion}) matches package.json (${pkgVer})`);
  assert(
    new RegExp(`^${base.upstreamBaseVersion.replace(/\./g, "\\.")}\\.\\d+$`).test(pkgVer) || pkgVer === base.upstreamBaseVersion,
    `Version scheme: package.json (${pkgVer}) is upstream base (${base.upstreamBaseVersion}) + our release number`
  );
}

// 15. Rename: frontend branding is Muse Manager everywhere; the old name may
// survive only in backend identifiers (bundle/package IDs, data dirs, store
// and sync filenames, backup/diagnostics format IDs, relay service ID,
// single-instance mutex), upstream attribution, and the legacy asset-name
// fallback asserted in section 14.
{
  assert(tauriConf.productName === "Muse Manager", "tauri.conf.json productName is Muse Manager");
  assert(plist.includes("<string>Muse Manager</string>") && plist.includes("<string>MuseManager</string>"),
    "macos/Info.plist display name + executable are Muse Manager / MuseManager");
  assert(read("android/app/src/main/res/values/strings.xml").includes(">Muse Manager<"),
    "Android app_name label is Muse Manager");
  assert(JSON.parse(read("src/mobile/public/manifest.webmanifest")).name === "Muse Manager",
    "Mobile PWA manifest name is Muse Manager");
  assert(read("README.md").includes("\n# Muse Manager\n"), "README title is Muse Manager");
  assert(read("src/shared/whats-new.ts").includes('id: "renamed-muse-manager"'),
    "whats-new announces the Muse Manager rename");
  for (const wf of [".github/workflows/build-windows.yml", ".github/workflows/build-macos.yml", ".github/workflows/build-android.yml", ".github/workflows/build-linux.yml"]) {
    const src = read(wf);
    assert(src.includes("Muse-Manager-") && !src.includes("Muse-Switcher-"),
      `${wf}: release assets are Muse-Manager-*`);
  }
  // Prompt markers are user-visible in chat and must match across platforms.
  const markerFiles = {
    "src/shared/transfer.ts": ["[Muse Manager Transfer]"],
    "src/shared/skill-attach.ts": ["[Muse Manager Skills]"],
    "src/shared/local-bridge.ts": ["[Muse Manager Local Computer Bridge Enabled]"],
    "src/shared/network.ts": ["[Muse Network]"],
    "android/app/src/main/java/org/museswitcher/android/data/MuseNetwork.kt": ["[Muse Network]"],
    "android/app/src/main/java/org/museswitcher/android/webview/MuseNetworkJs.kt": ["[Muse Network]"],
    "android/app/src/main/java/org/museswitcher/android/data/SkillTransfer.kt": ["[Muse Manager Transfer]", "[Muse Manager Skills]"],
    "macos/Sources/AppController.swift": ["[Muse Manager Transfer]", "[Muse Manager Skills]", "[Muse Network]"],
    "windows/src-tauri/src/manager.rs": ["[Muse Manager Transfer]", "[Muse Manager Skills]", "[Muse Network]"],
  };
  for (const [rel, markers] of Object.entries(markerFiles)) {
    const src = read(rel);
    assert(markers.every((m) => src.includes(m)) && !src.includes("[Muse Switcher"),
      `${rel}: prompt markers use Muse Manager`);
  }
  // No old branding in the primary frontend entry surfaces.
  for (const rel of ["src/renderer/index.html", "src/mobile/index.html", "docs/index.html", "docs/guide.html"]) {
    assert(!read(rel).includes("Muse Switcher"), `${rel}: no old app name`);
  }
  // The big frontend entry modules must not resurrect the old name either
  // (any casing). Internal identifiers like renderAccountSwitcherSheet and
  // the muse-switcher-sync backup filename are not the app name.
  for (const rel of ["src/renderer/main.ts", "src/mobile/main.ts"]) {
    const src = read(rel);
    assert(!/muse switcher/i.test(src), `${rel}: no old app name (any casing)`);
  }
}


// Error-boundary ("Something went wrong") recovery parity: grace, stuck
// soft-flag expiry, exhausted cooldown, and probe flag clearing must stay
// aligned across Windows/macOS/Android so a stuck working/busy flag can
// never veto recovery forever on one platform.
{
  const winMgr = read("windows/src-tauri/src/manager.rs");
  const winProbe = read("windows/src-tauri/src/muse_scripts.rs");
  const macCtrl = read("macos/Sources/AppController.swift");
  const macProbe = read("macos/Sources/MuseScripts.swift");
  const andRec = read("android/app/src/main/java/org/museswitcher/android/webview/ErrorPageRecovery.kt");
  const andPool = read("android/app/src/main/java/org/museswitcher/android/webview/ProfileWebViewPool.kt");
  assert(winMgr.includes("ERROR_BOUNDARY_GRACE_MS: i64 = 800")
    && macCtrl.includes("errorBoundaryGraceMs: Int64 = 800")
    && andRec.includes("GRACE_MS: Long = 800L"),
    "error-boundary watchdog grace is 800ms on all platforms");
  assert(winMgr.includes("ERROR_BOUNDARY_STUCK_WORKING_MS: i64 = 2_500")
    && macCtrl.includes("errorBoundaryStuckWorkingMs: Int64 = 2_500")
    && andRec.includes("STUCK_WORKING_MS: Long = 2_500L"),
    "stuck working/needs-auth expiry is 2.5s on all platforms");
  assert(winMgr.includes("ERROR_BOUNDARY_STUCK_BUSY_MS: i64 = 10_000")
    && macCtrl.includes("errorBoundaryStuckBusyMs: Int64 = 10_000")
    && andRec.includes("STUCK_BUSY_MS: Long = 10_000L"),
    "stuck busy expiry is 10s on all platforms");
  assert(macCtrl.includes("errorBoundaryExhaustedCooldownMs: Int64 = 90_000")
    && andRec.includes("EXHAUSTED_COOLDOWN_MS: Long = 90_000L")
    && winMgr.includes("RESTORE_COOLDOWN_MS: i64 = 90_000"),
    "exhausted error-boundary cooldown is 90s on all platforms");
  assert(winProbe.includes("out.working = false;")
    && macProbe.includes("out.botWorking = false;")
    && andRec.includes("out.working = false;"),
    "probes clear stale working flag on the exact error page");
  assert(winMgr.includes("1s fast error-boundary watchdog")
    && macCtrl.includes("errorWatchdogTimer = Timer.scheduledTimer(withTimeInterval: 1.0")
    && andRec.includes("WATCHDOG_INTERVAL_MS: Long = 1_000L"),
    "fast 1s error-boundary watchdog on all platforms");
  assert(winMgr.includes("error_boundary_decision_stuck_flags_age_out_but_draft_never_does")
    && andPool.includes("errorBoundaryProbeFailures"),
    "stuck-flag regression tests / probe-failure recovery present");
}

console.log(`[audit:gate] ${checks.length} passed, ${errors.length} failed.`);
if (errors.length > 0) {
  for (const e of errors) console.error("  " + e);
  process.exit(1);
}
