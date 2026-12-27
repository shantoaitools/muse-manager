/**
 * Version scheme for this build (see UPDATING.md):
 *
 *   "<upstream core>-custom.<n>"   e.g. 1.9.9-custom.1
 *
 * The core is the upstream release this build is based on; `custom.<n>` is our
 * post-release revision of that core. It sorts AFTER the plain core:
 *
 *   1.9.9 < 1.9.9-custom.1 < 1.9.9-custom.2 < 1.9.10 < 1.9.10-custom.1
 *
 * A plain core counts as revision 0. This is intentionally NOT semver
 * prerelease ordering (where 1.9.9-custom.1 would sort before 1.9.9).
 *
 * The native updaters mirror this logic exactly:
 *   - macOS:   macos/Sources/Updater.swift        (compareSemver)
 *   - Windows: windows/src-tauri/src/updater.rs   (compare_semver)
 *   - Android: WebDavSync.kt                      (compareSemver)
 * Keep all four in sync; src/tests/version.test.ts pins the shared cases.
 */

export interface VersionParts {
  core: number[];
  customRevision: number;
}

export function parseVersionParts(raw: string | null | undefined): VersionParts {
  const cleaned = String(raw || "").trim().replace(/^v/i, "");
  const noBuild = cleaned.split("+")[0] || "";
  const dash = noBuild.indexOf("-");
  const coreStr = dash >= 0 ? noBuild.slice(0, dash) : noBuild;
  const suffix = dash >= 0 ? noBuild.slice(dash + 1).toLowerCase() : "";
  const core = coreStr.split(".").map((p) => {
    const n = Number.parseInt(p, 10);
    return Number.isFinite(n) && n > 0 ? n : 0;
  });
  let customRevision = 0;
  if (suffix.startsWith("custom.")) {
    const n = Number.parseInt(suffix.slice("custom.".length), 10);
    customRevision = Number.isFinite(n) && n > 0 ? n : 0;
  }
  return { core, customRevision };
}

/** Returns -1, 0 or 1 like the native compareSemver implementations. */
export function compareVersions(
  a: string | null | undefined,
  b: string | null | undefined
): number {
  const pa = parseVersionParts(a);
  const pb = parseVersionParts(b);
  const n = Math.max(pa.core.length, pb.core.length);
  for (let i = 0; i < n; i++) {
    const va = pa.core[i] ?? 0;
    const vb = pb.core[i] ?? 0;
    if (va !== vb) return va < vb ? -1 : 1;
  }
  if (pa.customRevision !== pb.customRevision) {
    return pa.customRevision < pb.customRevision ? -1 : 1;
  }
  return 0;
}

/**
 * Release-asset preference shared by the native updaters: accept both the
 * pre-rename (Muse-Switcher-*) and post-rename (Muse-Manager-*) asset names
 * so the app rename cannot break in-app updates; prefer Manager names.
 * Lower is better.
 */
export function updateAssetRank(name: string | null | undefined): number {
  const n = String(name || "").toLowerCase();
  if (n.startsWith("muse-manager-")) return 0;
  if (n.startsWith("muse-switcher-")) return 1;
  return 2;
}

/** Our update source. Upstream is only an attribution/sync source now. */
export const UPDATE_REPO = "shantoaitoolsforsmartwork/muse-manager";
export const UPDATE_LATEST_RELEASE_API =
  "https://api.github.com/repos/shantoaitoolsforsmartwork/muse-manager/releases/latest";
export const UPDATE_RELEASES_URL =
  "https://github.com/shantoaitoolsforsmartwork/muse-manager/releases";
