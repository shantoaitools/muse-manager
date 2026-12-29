import test from "node:test";
import assert from "node:assert/strict";
import {
  compareVersions,
  parseVersionParts,
  updateAssetRank,
  UPDATE_LATEST_RELEASE_API,
} from "../shared/version";

test("custom revision sorts after the plain upstream core", () => {
  assert.equal(compareVersions("1.9.9-custom.1", "1.9.9"), 1);
  assert.equal(compareVersions("1.9.9", "1.9.9-custom.1"), -1);
  assert.equal(compareVersions("v1.9.9-custom.2", "1.9.9-custom.1"), 1);
  assert.equal(compareVersions("1.9.9-custom.1", "1.9.9-custom.1"), 0);
  assert.equal(compareVersions("1.9.9", "1.9.9"), 0);
});

test("core version dominates the custom revision", () => {
  // New style: <upstream core>.<our release number>
  assert.equal(compareVersions("1.9.11.1", "1.9.11"), 1);
  assert.equal(compareVersions("1.9.11.2", "1.9.11.1"), 1);
  assert.equal(compareVersions("1.9.12.1", "1.9.11.2"), 1);
  assert.equal(compareVersions("v1.9.11.1", "1.9.11.1"), 0);
  // Old installed builds are offered the new-style update
  assert.equal(compareVersions("1.9.11.1", "1.9.9-custom.8"), 1);
  assert.equal(compareVersions("1.9.11.1", "1.9.9-custom.9"), 1);
  assert.deepEqual(parseVersionParts("1.9.11.1"), { core: [1, 9, 11], customRevision: 1 });
  assert.equal(compareVersions("1.9.10-custom.1", "1.9.9-custom.9"), 1);
  assert.equal(compareVersions("1.10.0", "1.9.9-custom.9"), 1);
  assert.equal(compareVersions("1.9.9-custom.9", "1.9.10"), -1);
  assert.equal(compareVersions("2.0.0-custom.1", "1.99.99-custom.99"), 1);
});

test("parseVersionParts handles tags, build metadata and junk", () => {
  assert.deepEqual(parseVersionParts("v1.9.9-custom.4"), {
    core: [1, 9, 9],
    customRevision: 4,
  });
  assert.deepEqual(parseVersionParts("1.9.9"), {
    core: [1, 9, 9],
    customRevision: 0,
  });
  assert.deepEqual(parseVersionParts(" 1.9.9-custom.1+build.5 "), {
    core: [1, 9, 9],
    customRevision: 1,
  });
  assert.equal(compareVersions("", "0.0.0"), 0);
  assert.equal(compareVersions(null, "1.0.0"), -1);
});

test("asset rank accepts Manager and Switcher names, preferring Manager", () => {
  assert.ok(
    updateAssetRank("Muse-Manager-1.9.9-custom.1-Windows-x64-setup.exe") <
      updateAssetRank("Muse-Switcher-1.9.9-Windows-x64-setup.exe")
  );
  assert.ok(
    updateAssetRank("Muse-Switcher-1.9.9-Android.apk") <
      updateAssetRank("something-else.apk")
  );
  assert.equal(updateAssetRank("Muse-Manager-1.9.9-custom.1-macOS-arm64.zip"), 0);
});

test("update source is our repo, not upstream", () => {
  assert.equal(
    UPDATE_LATEST_RELEASE_API,
    "https://api.github.com/repos/shantoaitools/muse-manager/releases/latest"
  );
});
