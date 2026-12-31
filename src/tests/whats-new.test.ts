import test from "node:test";
import assert from "node:assert/strict";
import {
  getLatestWhatsNew,
  getWhatsNewForVersion,
  normalizeVersionTag,
  shouldAutoShowWhatsNew,
} from "../shared/whats-new";

test("whats-new matches normalized version tags and shows once per release", () => {
  assert.equal(normalizeVersionTag("v1.9.3"), "1.9.3");
  assert.equal(normalizeVersionTag(" 1.9.3 "), "1.9.3");

  const entry = getWhatsNewForVersion("v1.9.3");
  assert.ok(entry);
  assert.equal(entry!.version, "1.9.3");
  assert.ok(entry!.items.length >= 3);

  assert.equal(shouldAutoShowWhatsNew("1.9.3", null), true);
  assert.equal(shouldAutoShowWhatsNew("v1.9.3", "1.9.2"), true);
  assert.equal(shouldAutoShowWhatsNew("1.9.3", "1.9.3"), false);
  assert.equal(shouldAutoShowWhatsNew("1.9.3", "v1.9.3"), false);
  assert.equal(shouldAutoShowWhatsNew("9.9.9", null), false);

  assert.equal(getLatestWhatsNew().version, "1.9.13.2");
  assert.ok(getLatestWhatsNew().items.some((item) => item.id === "updater-rate-limit-fallback"));
  assert.equal(shouldAutoShowWhatsNew("1.9.13.2", "1.9.13.1"), true);
  assert.equal(shouldAutoShowWhatsNew("1.9.13.2", "v1.9.13.2"), false);
  assert.ok(getWhatsNewForVersion("1.9.11.1")!.items.some((item) => item.id === "taskbar-logo-refresh"));
  assert.equal(shouldAutoShowWhatsNew("1.9.9-custom.1", "1.9.9"), true);
  assert.equal(shouldAutoShowWhatsNew("1.9.9-custom.1", "v1.9.9-custom.1"), false);
  assert.equal(shouldAutoShowWhatsNew("1.9.11", "1.9.10"), true);
  assert.equal(shouldAutoShowWhatsNew("1.9.11", "v1.9.11"), false);
  assert.equal(shouldAutoShowWhatsNew("1.9.10", "1.9.9"), true);
  assert.equal(shouldAutoShowWhatsNew("1.9.10", "v1.9.10"), false);
  assert.equal(shouldAutoShowWhatsNew("1.9.8", "1.9.7"), true);
  assert.equal(shouldAutoShowWhatsNew("1.9.8", "v1.9.8"), false);
  assert.equal(shouldAutoShowWhatsNew("1.9.6", "1.9.5"), true);
  assert.equal(shouldAutoShowWhatsNew("1.9.6", "v1.9.6"), false);
  assert.equal(shouldAutoShowWhatsNew("1.9.5", "1.9.4"), true);
  assert.equal(shouldAutoShowWhatsNew("1.9.5", "v1.9.5"), false);
  assert.equal(shouldAutoShowWhatsNew("1.9.4", "1.9.3"), true);
  assert.equal(shouldAutoShowWhatsNew("1.9.4", "v1.9.4"), false);
});
