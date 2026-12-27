#!/usr/bin/env node
/**
 * Stub-DOM tests for the three error-boundary health probes
 * (Windows RESTORE_HEALTH_PROBE_JS, macOS restoreHealthProbeJs,
 * Android ErrorPageRecovery.PROBE_JS).
 *
 * The probe JS is extracted verbatim from each platform source and run
 * against a minimal DOM stub, so a probe edit that breaks the exact
 * "Something went wrong" classification (or starts flagging a healthy /
 * working / draft page) fails here without needing a device.
 *
 * Run: node scripts/test-error-boundary-probes.mjs
 */
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8").replace(/\r\n/g, "\n");

function extract(rel, startMarker, endMarker) {
  const src = read(rel);
  const start = src.indexOf(startMarker);
  if (start < 0) throw new Error(`${rel}: start marker not found: ${startMarker}`);
  const bodyStart = start + startMarker.length;
  const end = src.indexOf(endMarker, bodyStart);
  if (end < 0) throw new Error(`${rel}: end marker not found: ${endMarker}`);
  return src.slice(bodyStart, end);
}

const PROBES = {
  windows: extract(
    "windows/src-tauri/src/muse_scripts.rs",
    'pub const RESTORE_HEALTH_PROBE_JS: &str = r####"',
    '"####;',
  ),
  macos: extract(
    "macos/Sources/MuseScripts.swift",
    'static let restoreHealthProbeJs: String = #"""\n',
    '\n  """#',
  ),
  android: extract(
    "android/app/src/main/java/org/museswitcher/android/webview/ErrorPageRecovery.kt",
    'const val PROBE_JS: String = """\n',
    '\n    """',
  ),
};

function el({ text = "", value, attrs = {}, w = 200, h = 40, tag = "DIV" } = {}) {
  return {
    tagName: tag,
    innerText: text,
    textContent: text,
    value,
    disabled: false,
    readOnly: false,
    isConnected: true,
    getAttribute: (name) => (name in attrs ? attrs[name] : null),
    getBoundingClientRect: () => ({ width: w, height: h, left: 0, top: 0, bottom: h }),
    closest: () => null,
  };
}

function runProbe(js, scenario) {
  const {
    bodyText = "",
    path: pathname = "/chat/1",
    readyState = "complete",
    composers = [],
    chatNodes = [],
    headings = [],
    workingEls = [],
    appChrome = false,
    genericChrome = false,
    loginInput = false,
    approvalPending = false,
  } = scenario;
  const bySelector = (selector) => {
    const sel = String(selector);
    if (sel.startsWith("h1")) return headings;
    if (sel.includes("textarea")) return composers;
    if (sel.includes("data-message-author-role")) return chatNodes;
    if (sel.includes("Stop")) return workingEls;
    if (sel.includes("[aria-live]") || sel.includes('[role="status"]')) return [];
    return [];
  };
  const document = {
    readyState,
    body: { innerText: bodyText },
    querySelectorAll: (sel) => bySelector(sel),
    querySelector: (sel) => {
      const s = String(sel);
      if (s.includes('input[type="email"]')) return loginInput ? el({ tag: "INPUT" }) : null;
      if (s.includes("data-hatch")) return appChrome ? el({}) : null;
      if (s === "nav, header") return genericChrome ? el({}) : null;
      return null;
    },
  };
  const window = {
    innerWidth: 1200,
    innerHeight: 800,
    __museHasPendingApproval: () => approvalPending,
    __museFindAuthPrompt: () => (approvalPending ? el({ tag: "BUTTON" }) : null),
  };
  const sandbox = {
    document,
    window,
    location: {
      href: `https://muse.ai${pathname}`,
      hostname: "muse.ai",
      pathname,
      protocol: "https:",
    },
    getComputedStyle: () => ({ display: "block", visibility: "visible", opacity: "1" }),
    console,
  };
  sandbox.globalThis = sandbox;
  const raw = vm.runInNewContext(js, sandbox, { timeout: 1000 });
  return JSON.parse(raw);
}

function normalize(platform, out) {
  return {
    errorBoundary: Boolean(out.errorBoundary),
    hasComposer: Boolean(out.hasComposer),
    hasChat: Boolean(out.hasChat ?? out.hasChatContent),
    working: Boolean(out.working ?? out.botWorking),
    needsAuth: Boolean(out.needsAuth),
    draft: Boolean(out.draft ?? out.hasDraft),
    isAuthPage: Boolean(out.isAuthPage),
    state: out.state || "",
    reason: out.reason || "",
    platform,
  };
}

let failures = 0;
let checks = 0;
function expect(name, scenario, assertions) {
  for (const [platform, js] of Object.entries(PROBES)) {
    const got = normalize(platform, runProbe(js, scenario));
    for (const [key, want] of Object.entries(assertions)) {
      if (key === "state" || key === "reason") {
        if (platform !== "windows") continue; // only Windows probe classifies state
      }
      if (key === "isAuthPage" && platform === "windows") continue;
      checks += 1;
      if (got[key] !== want) {
        failures += 1;
        console.error(
          `FAIL ${name} [${platform}] ${key}: want ${JSON.stringify(want)}, got ${JSON.stringify(got[key])} (${JSON.stringify(got)})`,
        );
      }
    }
  }
}

const composer = (text = "") =>
  el({ tag: "TEXTAREA", value: text, w: 600, h: 60, attrs: { "aria-placeholder": "Message Muse" } });
const chatArticle = (text) => el({ tag: "ARTICLE", text, w: 700, h: 200 });

// 1. The reported screenshot page, plus the stale flags that used to veto
//    recovery forever: a viewport-sized aria-busy shell and an approval
//    helper still answering true on the crashed page.
expect(
  "screenshot page with stuck working/needs-auth flags",
  {
    bodyText: "Something went wrong",
    headings: [el({ tag: "H1", text: "Something went wrong" })],
    workingEls: [el({ w: 1200, h: 800, attrs: { "aria-busy": "true" } })],
    approvalPending: true,
  },
  {
    errorBoundary: true,
    hasComposer: false,
    hasChat: false,
    working: false,
    needsAuth: false,
    draft: false,
    state: "unhealthy",
    reason: "error_page",
  },
);

// 2. Healthy chat merely containing the phrase: never the error page.
expect(
  "healthy chat containing phrase",
  {
    bodyText: "Something went wrong with my build, can you help?\nSure, let me look at the logs.",
    composers: [composer()],
    chatNodes: [chatArticle("Something went wrong with my build, can you help? Sure, let me look.")],
    appChrome: true,
  },
  { errorBoundary: false, hasComposer: true, hasChat: true, working: false },
);

// 3. Real working generation: stop button + composer + chat.
expect(
  "real working chat",
  {
    bodyText: "Working on your request and streaming the reply now.",
    composers: [composer()],
    chatNodes: [chatArticle("Working on your request and streaming the reply now.")],
    workingEls: [el({ tag: "BUTTON", w: 32, h: 32, attrs: { "aria-label": "Stop" } })],
    appChrome: true,
  },
  { errorBoundary: false, hasComposer: true, hasChat: true, working: true },
);

// 4. Typed draft: protected, never the error page.
expect(
  "draft in composer",
  {
    bodyText: "New chat",
    composers: [composer("half-typed message the user has not sent")],
    appChrome: true,
  },
  { errorBoundary: false, hasComposer: true, draft: true },
);

// 5. Error card wrapped in <article>, a search box masquerading as a
//    composer, and a heading with a suffix: still the error page.
expect(
  "error card in article with search box",
  {
    bodyText: "Something went wrong — please try again later.",
    chatNodes: [chatArticle("Something went wrong — please try again later.")],
    composers: [el({ tag: "DIV", w: 240, h: 36, attrs: { role: "textbox", "aria-label": "Search chats" } })],
  },
  { errorBoundary: true, hasComposer: false, hasChat: false },
);

// 6. Longer error page (support text) matches only without app chrome.
const longError =
  "Something went wrong\n" + "Please check your connection and try again. ".repeat(12);
expect(
  "longer error page without app chrome",
  { bodyText: longError },
  { errorBoundary: true },
);
expect(
  "longer error text with app chrome alive",
  { bodyText: longError, appChrome: true },
  { errorBoundary: false },
);

// 7. Heading element present but body innerText empty (not yet painted).
expect(
  "heading only, empty body text",
  { bodyText: "", headings: [el({ tag: "H1", text: "Application Error" })] },
  { errorBoundary: true, state: "unhealthy", reason: "error_page" },
);

// 8. Sign-in page carrying the phrase: classified auth, not reloadable
//    (Windows state/reason, macOS/Android isAuthPage hard-protect it).
expect(
  "sign-in page with phrase",
  {
    bodyText: "Something went wrong\nLog in\nContinue with Google",
    path: "/login",
    loginInput: true,
  },
  { isAuthPage: true, state: "healthy", reason: "sign_in" },
);

// 9. macOS security-check wording keeps needsAuth (checked on macOS only
//    via the platform-specific run below).
{
  const got = normalize(
    "macos",
    runProbe(PROBES.macos, { bodyText: "Something went wrong\nVerify you are human" }),
  );
  checks += 2;
  if (!got.errorBoundary || !got.needsAuth) {
    failures += 1;
    console.error(`FAIL security check [macos]: ${JSON.stringify(got)}`);
  }
}

console.log(`[error-boundary-probes] ${checks - failures}/${checks} checks passed.`);
if (failures > 0) process.exit(1);
