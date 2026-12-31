import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const root = join(__dirname, "..", "..");

class FakeEl {
  textContent: string;
  parentElement: any = null;
  isConnected = true;
  hidden = false;
  disabled = false;
  offsetParent: any = {};
  tagName = "DIV";
  buttons: any[] = [];
  headings: any[] = [];
  constructor(text = "") { this.textContent = text; }
  getAttribute() { return null; }
  closest() { return null; }
  getBoundingClientRect() { return { width: 400, height: 200, left: 0, top: 0 }; }
  querySelectorAll(selector: string) {
    if (selector.includes("h1")) return this.headings;
    if (selector.includes("button")) return this.buttons;
    return [];
  }
}

function makeCard(title: string, payload: string) {
  const allow = new FakeEl("Always Allow");
  const deny = new FakeEl("Deny");
  const box = new FakeEl(`${title}\n${payload}\nAlways Allow Deny`);
  const heading = new FakeEl(title);
  box.buttons = [allow, deny];
  box.headings = [heading];
  allow.parentElement = box;
  deny.parentElement = box;
  heading.parentElement = box;
  return { box, allow, deny };
}

function loadDesktop(rel: string) {
  const src = readFileSync(join(root, rel), "utf8");
  const start = src.indexOf("const ACCOUNT_SAFETY_RE");
  const end = src.indexOf("window.__museHasPendingApproval");
  assert.ok(start >= 0 && end > start, rel);
  const segment = src.slice(start, end);
  assert.ok(!/length\s*(?:>|<=)\s*4500/.test(segment), `${rel} still caps approval card size`);
  const factory = new Function("window", "document", "getComputedStyle", "NodeFilter",
    `${segment}; return { findApprovalTarget, hasPendingApproval, approvalHeaderText };`);
  return (box: any) => factory(
    { __museAutoApprovePreferAlways: true, innerWidth: 1200, innerHeight: 800 },
    {
      hidden: false,
      body: new FakeEl("body"),
      querySelectorAll: (sel: string) => sel.includes("dialog") ? [box] : box.buttons,
      createTreeWalker: () => ({ nextNode: () => null }),
    },
    () => ({ display: "block", visibility: "visible", opacity: "1", maxHeight: "none", overflow: "visible", overflowY: "visible" }),
    { SHOW_TEXT: 4 },
  );
}

function loadAndroid() {
  const src = readFileSync(join(root, "android/app/src/main/assets/muse_bridge.js"), "utf8").replace(/\r\n/g, "\n");
  assert.ok(!src.includes("4500"), "Android still caps approval card size");
  const start = src.indexOf("const ACCOUNT_SAFETY_RE");
  const end = src.indexOf("/**\n   * Extracts recent conversation");
  assert.ok(start >= 0 && end > start);
  const segment = src.slice(start, end)
    .replace(/if \(window\.__museAndroidBridgeInit\) return;[\s\S]*?let coreAuthFailCount = 0;/, "const clickedAt = new WeakMap(); let coreAuthFailCount = 0;");
  const factory = new Function("window", "document", "getComputedStyle", "NodeFilter", "location",
    `${segment}; return { findApprovalCandidate, approvalHeaderText };`);
  return (box: any) => factory(
    { __museAutoApprovePreferAlways: true, __museAutoApproveAllTools: false },
    {
      hidden: false,
      body: new FakeEl("body"),
      querySelectorAll: () => box.buttons,
      createTreeWalker: () => ({ nextNode: () => null }),
    },
    () => ({ display: "block", visibility: "visible", opacity: "1" }),
    { SHOW_TEXT: 4 },
    { hostname: "muse.ai" },
  );
}

const largePayload = ("Transfer Muse Network delete payment password sign out rm -rf /tmp/x\n").repeat(400);
assert.ok(largePayload.length > 20000);

for (const rel of ["windows/src-tauri/src/muse_scripts.rs", "macos/Sources/MuseScripts.swift"]) {
  test(`${rel}: large GitHub push card approves from header, ignoring payload words`, () => {
    const { box, allow } = makeCard("GitHub push_files — Allow Muse to push files?", largePayload);
    const api = loadDesktop(rel)(box);
    assert.equal(api.approvalHeaderText(box), "GitHub push_files — Allow Muse to push files?");
    assert.equal(api.findApprovalTarget(), allow);
    assert.equal(api.hasPendingApproval(), true);
  });

  test(`${rel}: high-risk action titles still block auto-approve`, () => {
    for (const title of ["Delete file?", "Confirm payment", "Sign out?", "Change password", "Transfer money", "Accept network invite"]) {
      const { box } = makeCard(title, "ordinary payload");
      assert.equal(loadDesktop(rel)(box).findApprovalTarget(), null, title);
    }
  });

  test(`${rel}: destructive command payload blocks only for command actions`, () => {
    const cmd = makeCard("Run command?", "rm -rf /tmp/x");
    assert.equal(loadDesktop(rel)(cmd.box).findApprovalTarget(), null);
    const push = makeCard("GitHub push_files — Allow Muse to push files?", "rm -rf /tmp/x");
    assert.equal(loadDesktop(rel)(push.box).findApprovalTarget(), push.allow);
  });
}

test("Android: large GitHub push card approves from header, ignoring payload words", () => {
  const { box, allow } = makeCard("GitHub push_files — Allow Muse to push files?", largePayload);
  const api = loadAndroid()(box);
  assert.equal(api.approvalHeaderText(box), "GitHub push_files — Allow Muse to push files?");
  assert.equal(api.findApprovalCandidate()?.button, allow);
});

test("Android: high-risk action titles still block auto-approve", () => {
  for (const title of ["Delete file?", "Confirm payment", "Sign out?", "Change password", "Transfer money", "Accept network invite"]) {
    const { box } = makeCard(title, "ordinary payload");
    assert.equal(loadAndroid()(box).findApprovalCandidate(), null, title);
  }
});
