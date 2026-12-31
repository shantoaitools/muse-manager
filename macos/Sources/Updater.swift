import AppKit
import CryptoKit
import Foundation

private let GITHUB_LATEST_RELEASE_URL = "https://api.github.com/repos/shantoaitools/muse-manager/releases/latest"
// Fallback avoiding the unauthenticated REST API quota (60/hour per IP; a
// shared NAT/proxy IP exhausts it and the API answers HTTP 403). github.com
// redirects this to /releases/tag/v<version>.
private let GITHUB_LATEST_RELEASE_PAGE = "https://github.com/shantoaitools/muse-manager/releases/latest"

func cleanVersionString(_ raw: String) -> String {
  var s = raw.trimmingCharacters(in: .whitespacesAndNewlines)
  if s.hasPrefix("v") || s.hasPrefix("V") { s.removeFirst() }
  return s
}

// Version scheme (see UPDATING.md): "<upstream core>.<n>", e.g. 1.9.11.1, 1.9.11.2,
// then 1.9.12.1. Ordering: 1.9.11 < 1.9.11.1 < 1.9.11.2 < 1.9.12.1.
// Plain core = revision 0. Legacy "<core>-custom.<n>" still parses.
// Mirrored in windows updater.rs, Android WebDavSync.kt and src/shared/version.ts.
func parseVersionParts(_ raw: String) -> (core: [Int], customRevision: Int) {
  let cleaned = cleanVersionString(raw)
  let noBuild = cleaned.split(separator: "+", maxSplits: 1).first.map(String.init) ?? cleaned
  let halves = noBuild.split(separator: "-", maxSplits: 1).map(String.init)
  let nums = (halves.first ?? "0").split(separator: ".").map { Int($0) ?? 0 }
  let core = Array(nums.prefix(3))
  var revision = nums.count > 3 ? nums[3] : 0
  if halves.count > 1 {
    let suffix = halves[1].lowercased()
    if suffix.hasPrefix("custom.") {
      revision = max(0, Int(suffix.dropFirst("custom.".count)) ?? 0)
    }
  }
  return (core, revision)
}

func compareSemver(_ a: String, _ b: String) -> Int {
  let pa = parseVersionParts(a)
  let pb = parseVersionParts(b)
  let n = max(pa.core.count, pb.core.count)
  for i in 0..<n {
    let va = i < pa.core.count ? pa.core[i] : 0
    let vb = i < pb.core.count ? pb.core[i] : 0
    if va != vb { return va < vb ? -1 : 1 }
  }
  if pa.customRevision != pb.customRevision {
    return pa.customRevision < pb.customRevision ? -1 : 1
  }
  return 0
}

// Accept both pre-rename (Muse-Switcher-*) and post-rename (Muse-Manager-*) asset
// names so the app rename (Change #7) cannot break in-app updates; prefer Manager.
func updateAssetRank(_ name: String) -> Int {
  let n = name.lowercased()
  if n.hasPrefix("muse-manager-") { return 0 }
  if n.hasPrefix("muse-switcher-") { return 1 }
  return 2
}

private final class TrustedMacUpdaterRedirectDelegate: NSObject, URLSessionTaskDelegate, @unchecked Sendable {
  func urlSession(
    _ session: URLSession,
    task: URLSessionTask,
    willPerformHTTPRedirection response: HTTPURLResponse,
    newRequest request: URLRequest,
    completionHandler: @escaping (URLRequest?) -> Void
  ) {
    guard let nextUrl = request.url, isTrustedMacUpdaterHop(nextUrl) else {
      completionHandler(nil)
      return
    }
    completionHandler(request)
  }
}

private func isTrustedMacUpdaterHop(_ url: URL) -> Bool {
  guard url.scheme?.lowercased() == "https", let host = url.host?.lowercased() else { return false }
  if host == "api.github.com" {
    return url.path.hasPrefix("/repos/shantoaitools/muse-manager/")
  }
  if host == "github.com" {
    return url.path.hasPrefix("/shantoaitools/muse-manager/releases/download/")
      || url.path == "/shantoaitools/muse-manager/releases/latest"
      || url.path.hasPrefix("/shantoaitools/muse-manager/releases/tag/")
  }
  return host == "objects.githubusercontent.com"
    || host == "release-assets.githubusercontent.com"
}

private func makeUpdaterSession(timeout: TimeInterval) -> URLSession {
  let cfg = URLSessionConfiguration.ephemeral
  cfg.timeoutIntervalForRequest = timeout
  cfg.timeoutIntervalForResource = max(timeout, 180)
  cfg.requestCachePolicy = .reloadIgnoringLocalCacheData
  cfg.urlCache = nil
  return URLSession(configuration: cfg, delegate: TrustedMacUpdaterRedirectDelegate(), delegateQueue: nil)
}

private func curlFetchData(url: String, headers: [String: String], timeoutSec: Int = 20) throws -> Data {
  guard let parsed = URL(string: url), isTrustedMacUpdaterHop(parsed) else {
    throw AppError("Update request address is not on the trusted allowlist")
  }
  let proc = Process()
  proc.executableURL = URL(fileURLWithPath: "/usr/bin/curl")
  var args = ["-fsS", "--proto", "=https", "--proto-redir", "=https", "--max-redirs", "0", "--http1.1", "--retry", "2", "--retry-delay", "1", "--connect-timeout", "\(timeoutSec)", "--max-time", "\(timeoutSec + 15)"]
  for (k, v) in headers {
    args.append("-H")
    args.append("\(k): \(v)")
  }
  args.append("--")
  args.append(url)
  proc.arguments = args
  let outPipe = Pipe()
  let errPipe = Pipe()
  proc.standardOutput = outPipe
  proc.standardError = errPipe
  try proc.run()
  let data = outPipe.fileHandleForReading.readDataToEndOfFile()
  let errData = errPipe.fileHandleForReading.readDataToEndOfFile()
  proc.waitUntilExit()
  guard proc.terminationStatus == 0 else {
    let errTxt = String(data: errData, encoding: .utf8)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    throw AppError(errTxt.isEmpty ? "curl request failed (exit code \(proc.terminationStatus))" : errTxt)
  }
  return data
}

func fetchLatestGithubRelease(currentVersion: String) async -> UpdateState {
  var state = UpdateState.initial(currentVersion: currentVersion)
  state.checkedAtMs = nowMs()

  guard let url = URL(string: GITHUB_LATEST_RELEASE_URL) else {
    state.status = "error"
    state.message = "Invalid update address"
    return state
  }

  var req = URLRequest(url: url, timeoutInterval: 15)
  req.setValue("application/vnd.github+json", forHTTPHeaderField: "Accept")
  req.setValue("2022-11-28", forHTTPHeaderField: "X-GitHub-Api-Version")
  req.setValue("MuseManager/\(currentVersion) (+https://github.com/shantoaitools/muse-manager)", forHTTPHeaderField: "User-Agent")

  var releaseData: Data?
  var lastErrMsg: String?

  let session = makeUpdaterSession(timeout: 15)
  defer { session.invalidateAndCancel() }
  for attempt in 1...2 {
    do {
      let (data, resp) = try await session.data(for: req)
      let code = (resp as? HTTPURLResponse)?.statusCode ?? 0
      if (200..<300).contains(code) {
        releaseData = data
        break
      }
      lastErrMsg = code == 404 ? "The repository has not published any Release yet" : "Update check failed (HTTP \(code))"
      if code == 404 { break }
    } catch {
      lastErrMsg = error.localizedDescription
    }
    if attempt < 2 {
      try? await Task.sleep(nanoseconds: 500_000_000)
    }
  }

  if releaseData == nil {
    do {
      releaseData = try await Task.detached(priority: .utility) {
        try curlFetchData(
          url: GITHUB_LATEST_RELEASE_URL,
          headers: [
            "Accept": "application/vnd.github+json",
            "User-Agent": "MuseManager/\(currentVersion)",
          ],
          timeoutSec: 15
        )
      }.value
    } catch {
      if lastErrMsg == nil { lastErrMsg = error.localizedDescription }
    }
  }

  if releaseData == nil {
    // API unavailable (typically HTTP 403 rate limit): use the github.com
    // latest-release redirect, which has no REST API quota, and build the
    // deterministic macOS zip asset URL. SHA-256 sidecar still verified.
    if let pageUrl = URL(string: GITHUB_LATEST_RELEASE_PAGE) {
      var pageReq = URLRequest(url: pageUrl, timeoutInterval: 15)
      pageReq.setValue("MuseManager/\(currentVersion) (+https://github.com/shantoaitools/muse-manager)", forHTTPHeaderField: "User-Agent")
      if let (_, resp) = try? await session.data(for: pageReq),
         let finalUrl = resp.url,
         finalUrl.path.hasPrefix("/shantoaitools/muse-manager/releases/tag/") {
        let tag = finalUrl.lastPathComponent
        let latest = cleanVersionString(tag)
        if !latest.isEmpty {
          let hasUpdate = compareSemver(currentVersion, latest) < 0
          state.latestVersion = latest
          state.hasUpdate = hasUpdate
          state.releaseUrl = "https://github.com/shantoaitools/muse-manager/releases/tag/v\(latest)"
          let assetName = "Muse-Manager-\(latest)-macOS-arm64.zip"
          state.assetName = assetName
          state.downloadUrl = "https://github.com/shantoaitools/muse-manager/releases/download/v\(latest)/\(assetName)"
          state.status = hasUpdate ? "available" : "up_to_date"
          state.message = hasUpdate ? "New version v\(latest) available" : "Already on the latest version (v\(currentVersion))"
          return state
        }
      }
    }
  }

  guard let data = releaseData else {
    state.status = "error"
    state.releaseUrl = "https://github.com/shantoaitools/muse-manager/releases"
    let detail = lastErrMsg ?? "Unknown error"
    state.message = detail.contains("403") || detail.contains("429")
      ? "GitHub rate-limited the update check (HTTP 403). Please retry in a few minutes, or download the latest version manually from GitHub Releases."
      : "Update check network failure: \(detail)"
    return state
  }

  do {
    guard let obj = try JSONSerialization.jsonObject(with: data) as? [String: Any],
          let tagName = obj["tag_name"] as? String else {
      state.status = "error"
      state.message = "Could not parse Release data"
      return state
    }

    let latest = cleanVersionString(tagName)
    let releaseTitle = (obj["name"] as? String) ?? tagName
    let releaseNotes = (obj["body"] as? String) ?? ""
    let releaseUrl = (obj["html_url"] as? String) ?? "https://github.com/shantoaitools/muse-manager/releases"
    let publishedAt = obj["published_at"] as? String

    var downloadUrl: String? = nil
    var assetName: String? = nil
    var assetSize: Int64? = nil
    var assetSha256: String? = nil

    if let assets = obj["assets"] as? [[String: Any]] {
      // Prefer macOS arm64 .zip for seamless in-place ditto auto-update.
      // Within each tier prefer Muse-Manager-* over Muse-Switcher-* names.
      func bestAsset(where matches: ([String: Any]) -> Bool) -> [String: Any]? {
        assets.filter(matches).min(by: {
          updateAssetRank(($0["name"] as? String) ?? "") < updateAssetRank(($1["name"] as? String) ?? "")
        })
      }
      let zipAsset = bestAsset(where: {
        let n = (($0["name"] as? String) ?? "").lowercased()
        return n.hasSuffix(".zip") && (n.contains("arm64") || n.contains("macos"))
      }) ?? bestAsset(where: {
        (($0["name"] as? String) ?? "").lowercased().hasSuffix(".zip")
      })

      let chosen = zipAsset ?? bestAsset(where: {
        (($0["name"] as? String) ?? "").lowercased().hasSuffix(".dmg")
      })

      if let c = chosen {
        downloadUrl = c["browser_download_url"] as? String
        assetName = c["name"] as? String
        if let sz = c["size"] as? Int64 { assetSize = sz }
        else if let sz = c["size"] as? Int { assetSize = Int64(sz) }
        assetSha256 = parseGithubSha256Digest(c["digest"] as? String)
      }
    }

    let hasUpdate = compareSemver(currentVersion, latest) < 0
    state.latestVersion = latest
    state.hasUpdate = hasUpdate
    state.releaseTitle = releaseTitle
    state.releaseNotes = releaseNotes
    state.releaseUrl = releaseUrl
    state.downloadUrl = downloadUrl
    state.assetName = assetName
    state.assetSize = assetSize
    state.assetSha256 = assetSha256
    state.publishedAt = publishedAt
    state.status = hasUpdate ? "available" : "up_to_date"
    state.message = hasUpdate ? "New version v\(latest) available" : "Already on the latest version (v\(currentVersion))"
    return state
  } catch {
    state.status = "error"
    state.message = "Failed to parse update info: \(error.localizedDescription)"
    return state
  }
}

private func downloadViaURLSession(
  url: URL,
  zipFile: URL,
  expectedSize: Int64?,
  currentVersion: String,
  onProgress: @escaping @Sendable (String, Double, String) -> Void
) async throws -> Int64 {
  let session = makeUpdaterSession(timeout: 45)
  defer { session.invalidateAndCancel() }
  var req = URLRequest(url: url, timeoutInterval: 180)
  req.setValue("MuseManager/\(currentVersion)", forHTTPHeaderField: "User-Agent")

  let (bytes, resp) = try await session.bytes(for: req)
  let code = (resp as? HTTPURLResponse)?.statusCode ?? 0
  guard (200..<300).contains(code) else {
    throw AppError("Failed to download the update package (HTTP \(code))")
  }

  let totalBytes = max(expectedSize ?? 0, resp.expectedContentLength)
  try? FileManager.default.removeItem(at: zipFile)
  FileManager.default.createFile(atPath: zipFile.path, contents: nil)
  let fh = try FileHandle(forWritingTo: zipFile)
  var received: Int64 = 0
  var chunk = Data()
  chunk.reserveCapacity(65536)
  var lastEmitMs = nowMs()

  do {
    for try await byte in bytes {
      chunk.append(byte)
      if chunk.count >= 65536 {
        try fh.write(contentsOf: chunk)
        received += Int64(chunk.count)
        chunk.removeAll(keepingCapacity: true)
        let now = nowMs()
        if now - lastEmitMs > 180 {
          lastEmitMs = now
          let frac = totalBytes > 0 ? min(0.82, Double(received) / Double(totalBytes) * 0.82) : 0.4
          let mb = String(format: "%.1f MB", Double(received) / 1_048_576.0)
          onProgress("downloading", frac, "Downloading update package (\(mb))…")
        }
      }
    }
    if !chunk.isEmpty {
      try fh.write(contentsOf: chunk)
      received += Int64(chunk.count)
    }
    try fh.close()
  } catch {
    try? fh.close()
    throw error
  }
  return received
}

private func downloadViaCurlFallback(
  downloadUrl: String,
  zipFile: URL,
  expectedSize: Int64?,
  currentVersion: String,
  onProgress: @escaping @Sendable (String, Double, String) -> Void
) async throws -> Int64 {
  guard let parsed = URL(string: downloadUrl), isTrustedMacReleaseUrl(parsed) else {
    throw AppError("Update download address is not on the official trusted allowlist")
  }
  try? FileManager.default.removeItem(at: zipFile)
  let totalBytes = expectedSize ?? 0
  return try await Task.detached(priority: .userInitiated) {
    let proc = Process()
    proc.executableURL = URL(fileURLWithPath: "/usr/bin/curl")
    proc.arguments = [
      "-fL",
      "--proto", "=https",
      "--proto-redir", "=https",
      "--max-redirs", "5",
      "--http1.1",
      "--retry", "3",
      "--retry-delay", "1",
      "--connect-timeout", "20",
      "--max-time", "240",
      "-A", "MuseManager/\(currentVersion)",
      "-o", zipFile.path,
      "--",
      downloadUrl,
    ]
    let errPipe = Pipe()
    proc.standardOutput = FileHandle.nullDevice
    proc.standardError = errPipe
    try proc.run()

    while proc.isRunning {
      try? await Task.sleep(nanoseconds: 220_000_000)
      if let attrs = try? FileManager.default.attributesOfItem(atPath: zipFile.path),
         let sz = (attrs[.size] as? NSNumber)?.int64Value, sz > 0 {
        let frac = totalBytes > 0 ? min(0.82, Double(sz) / Double(totalBytes) * 0.82) : 0.45
        let mb = String(format: "%.1f MB", Double(sz) / 1_048_576.0)
        onProgress("downloading", frac, "Downloading update package via the compatibility channel (\(mb))…")
      }
    }
    proc.waitUntilExit()
    let errData = errPipe.fileHandleForReading.readDataToEndOfFile()
    guard proc.terminationStatus == 0 else {
      let errTxt = String(data: errData, encoding: .utf8)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
      let lastLine = errTxt.split(whereSeparator: \.isNewline).last.map(String.init) ?? ""
      throw AppError(lastLine.isEmpty ? "Compatibility-channel download failed (exit code \(proc.terminationStatus))" : "Compatibility-channel download failed: \(lastLine)")
    }
    let attrs = try FileManager.default.attributesOfItem(atPath: zipFile.path)
    return (attrs[.size] as? NSNumber)?.int64Value ?? 0
  }.value
}

private func parseGithubSha256Digest(_ raw: String?) -> String? {
  guard let s = raw?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased(), !s.isEmpty else { return nil }
  let hex = s.hasPrefix("sha256:") ? String(s.dropFirst("sha256:".count)) : s
  let hexSet = CharacterSet(charactersIn: "0123456789abcdef")
  guard hex.count == 64 && hex.unicodeScalars.allSatisfy({ hexSet.contains($0) }) else { return nil }
  return hex
}

private func isTrustedMacReleaseUrl(_ url: URL) -> Bool {
  guard url.scheme?.lowercased() == "https", let host = url.host?.lowercased() else { return false }
  if host == "github.com" {
    return url.path.hasPrefix("/shantoaitools/muse-manager/releases/download/")
      || url.path == "/shantoaitools/muse-manager/releases/latest"
      || url.path.hasPrefix("/shantoaitools/muse-manager/releases/tag/")
  }
  return host == "objects.githubusercontent.com"
    || host == "release-assets.githubusercontent.com"
}

private func fetchExpectedZipSha256(downloadUrl: String, currentVersion: String) async throws -> String {
  guard let shaUrl = URL(string: "\(downloadUrl).sha256"), isTrustedMacReleaseUrl(shaUrl) else {
    throw AppError("Invalid SHA-256 checksum file address")
  }
  var req = URLRequest(url: shaUrl)
  req.timeoutInterval = 20
  req.setValue("MuseManager/\(currentVersion)", forHTTPHeaderField: "User-Agent")
  let session = makeUpdaterSession(timeout: 20)
  defer { session.finishTasksAndInvalidate() }
  let (data, resp) = try await session.data(for: req)
  let code = (resp as? HTTPURLResponse)?.statusCode ?? 0
  guard code == 200 else {
    throw AppError("This version is missing the official .sha256 checksum file (HTTP \(code)). Automatic update aborted for safety; verify and download manually from GitHub.")
  }
  let text = String(data: data, encoding: .utf8) ?? ""
  let first = text.split(whereSeparator: { $0.isWhitespace }).first.map { String($0).lowercased() } ?? ""
  let hexSet = CharacterSet(charactersIn: "0123456789abcdef")
  guard first.count == 64 && first.unicodeScalars.allSatisfy({ hexSet.contains($0) }) else {
    throw AppError("Invalid official .sha256 checksum file format; automatic update aborted")
  }
  return first
}

func downloadAndPrepareAutoUpdate(
  downloadUrl: String,
  expectedSize: Int64?,
  expectedSha256 expectedSha256Hint: String? = nil,
  currentVersion: String,
  onProgress: @escaping @Sendable (String, Double, String) -> Void
) async throws -> (scriptArgs: [String], targetAppPath: String) {
  guard let url = URL(string: downloadUrl), isTrustedMacReleaseUrl(url) else {
    throw AppError("Update download address is not a trusted official GitHub domain; blocked")
  }
  guard downloadUrl.lowercased().hasSuffix(".zip") else {
    throw AppError("This Release only provides a non-ZIP installer. Click “Download from GitHub” to install manually.")
  }

  let expectedSha256: String
  if let validHint = parseGithubSha256Digest(expectedSha256Hint) {
    expectedSha256 = validHint
  } else {
    onProgress("downloading", 0.03, "Fetching the official SHA-256 checksum…")
    expectedSha256 = try await fetchExpectedZipSha256(downloadUrl: downloadUrl, currentVersion: currentVersion)
  }

  let workDir = FileManager.default.temporaryDirectory
    .appendingPathComponent("muse-manager-update-\(UUID().uuidString.prefix(8))", isDirectory: true)
  try FileManager.default.createDirectory(at: workDir, withIntermediateDirectories: true)
  let zipFile = workDir.appendingPathComponent("update.zip")
  let extractDir = workDir.appendingPathComponent("extracted", isDirectory: true)
  try FileManager.default.createDirectory(at: extractDir, withIntermediateDirectories: true)

  onProgress("downloading", 0.05, "Connecting to GitHub to download the update package…")

  var downloadedBytes: Int64 = 0
  var lastDownloadErr: Error?

  for attempt in 1...2 {
    do {
      if attempt > 1 {
        onProgress("downloading", 0.08, "Network connection unstable; retrying download (attempt \(attempt))…")
      }
      let sz = try await downloadViaURLSession(
        url: url,
        zipFile: zipFile,
        expectedSize: expectedSize,
        currentVersion: currentVersion,
        onProgress: onProgress
      )
      if sz >= 100_000 {
        downloadedBytes = sz
        break
      }
      lastDownloadErr = AppError("Downloaded file is incomplete (only \(sz) bytes)")
    } catch {
      lastDownloadErr = error
      try? await Task.sleep(nanoseconds: 700_000_000)
    }
  }

  // Fallback to macOS /usr/bin/curl (--http1.1 + auto-retry) when URLSession hits proxy/TLS issues
  if downloadedBytes < 100_000 {
    onProgress("downloading", 0.12, "Direct TLS connection unstable; switching to the HTTP/1.1 compatibility channel and retrying…")
    do {
      let sz = try await downloadViaCurlFallback(
        downloadUrl: downloadUrl,
        zipFile: zipFile,
        expectedSize: expectedSize,
        currentVersion: currentVersion,
        onProgress: onProgress
      )
      if sz >= 100_000 {
        downloadedBytes = sz
      } else {
        throw AppError("Compatibility-channel download is incomplete (only \(sz) bytes)")
      }
    } catch {
      try? FileManager.default.removeItem(at: workDir)
      let firstMsg = lastDownloadErr?.localizedDescription ?? ""
      let msg = firstMsg.isEmpty ? error.localizedDescription : "\(firstMsg) (compatibility channel: \(error.localizedDescription))"
      throw AppError(msg)
    }
  }

  onProgress("installing", 0.84, "Verifying the installer SHA-256 checksum…")
  let zipData = try Data(contentsOf: zipFile, options: .mappedIfSafe)
  let actualSha256 = SHA256.hash(data: zipData).map { String(format: "%02x", $0) }.joined()
  guard actualSha256 == expectedSha256 else {
    try? FileManager.default.removeItem(at: workDir)
    throw AppError("Installer SHA-256 verification failed (expected \(expectedSha256.prefix(12))…, got \(actualSha256.prefix(12))…); the file may be corrupted or tampered with")
  }

  onProgress("installing", 0.86, "SHA-256 verified; extracting the update package…")
  let ditto = Process()
  ditto.executableURL = URL(fileURLWithPath: "/usr/bin/ditto")
  ditto.arguments = ["-xk", zipFile.path, extractDir.path]
  try ditto.run()
  ditto.waitUntilExit()
  guard ditto.terminationStatus == 0 else {
    try? FileManager.default.removeItem(at: workDir)
    throw AppError("Failed to extract the update package (exit code \(ditto.terminationStatus))")
  }

  let items = (try? FileManager.default.contentsOfDirectory(at: extractDir, includingPropertiesForKeys: nil)) ?? []
  guard let newApp = items.first(where: { $0.pathExtension == "app" }) else {
    try? FileManager.default.removeItem(at: workDir)
    throw AppError("No .app found inside the update package")
  }

  // Accept the renamed executable, and the pre-rename one in legacy fallback
  // packages, so a fallback asset can never fail verification on name alone.
  let binPaths = ["MuseManager", "MuseSwitcher"].map {
    newApp.appendingPathComponent("Contents/MacOS/\($0)").path
  }
  guard binPaths.contains(where: { FileManager.default.isExecutableFile(atPath: $0) }) else {
    try? FileManager.default.removeItem(at: workDir)
    throw AppError("Update package verification failed: executable missing")
  }

  let xattrProc = Process()
  xattrProc.executableURL = URL(fileURLWithPath: "/usr/bin/xattr")
  xattrProc.arguments = ["-dr", "com.apple.quarantine", newApp.path]
  try? xattrProc.run()
  xattrProc.waitUntilExit()

  let currentBundle = Bundle.main.bundleURL
  let currentPath = currentBundle.path
  let currentParent = currentBundle.deletingLastPathComponent().path
  let targetAppPath: String
  // Rename migration: an install still living in the pre-rename bundle folder
  // is moved to the Muse Manager bundle name on update, and the helper
  // removes the old folder after a successful swap (oldAppPath arg).
  var oldAppPath = ""
  if currentPath.hasSuffix(".app") && !currentPath.hasPrefix("/Volumes/") && FileManager.default.isWritableFile(atPath: currentParent) {
    if currentBundle.lastPathComponent == "Muse Switcher.app" {
      targetAppPath = currentBundle.deletingLastPathComponent()
        .appendingPathComponent("Muse Manager.app").path
      oldAppPath = currentPath
    } else {
      targetAppPath = currentPath
    }
  } else if FileManager.default.isWritableFile(atPath: "/Applications") {
    targetAppPath = "/Applications/Muse Manager.app"
  } else {
    try? FileManager.default.removeItem(at: workDir)
    throw AppError("No write permission for the current directory. Click “Download from GitHub” and overwrite manually.")
  }

  onProgress("installing", 0.96, "Update verified; replacing and restarting automatically…")
  let pid = "\(ProcessInfo.processInfo.processIdentifier)"
  return (scriptArgs: [pid, newApp.path, targetAppPath, workDir.path, oldAppPath], targetAppPath: targetAppPath)
}

func spawnSwapAndRelaunchHelper(scriptArgs: [String]) throws {
  let innerScript = """
  PID="$1"
  NEW_APP="$2"
  TARGET_APP="$3"
  WORK_DIR="$4"
  OLD_APP="$5"
  echo "[updater] start pid=$PID target=$TARGET_APP"
  for _ in $(seq 1 120); do
    if ! kill -0 "$PID" 2>/dev/null; then break; fi
    sleep 0.15
  done
  sleep 0.25
  BACKUP="${TARGET_APP}.old.$$"
  if [ -e "$TARGET_APP" ]; then
    mv "$TARGET_APP" "$BACKUP" || { echo "[updater] mv target->backup failed"; exit 1; }
  fi
  if mv "$NEW_APP" "$TARGET_APP"; then
    rm -rf "$BACKUP"
    if [ -n "$OLD_APP" ] && [ "$OLD_APP" != "$TARGET_APP" ]; then rm -rf "$OLD_APP"; fi
  else
    echo "[updater] mv new->target failed, restoring"
    if [ -e "$BACKUP" ]; then mv "$BACKUP" "$TARGET_APP"; fi
    exit 1
  fi
  /usr/bin/xattr -dr com.apple.quarantine "$TARGET_APP" 2>/dev/null || true
  rm -rf "$WORK_DIR"
  sleep 0.35
  /usr/bin/open -n "$TARGET_APP" || /usr/bin/open "$TARGET_APP"
  echo "[updater] relaunched $TARGET_APP"
  rm -f "$0"
  """
  let helperScript = URL(fileURLWithPath: NSTemporaryDirectory())
    .appendingPathComponent("muse-updater-\(UUID().uuidString.prefix(8)).sh")
  try innerScript.write(to: helperScript, atomically: true, encoding: .utf8)
  try FileManager.default.setAttributes([.posixPermissions: 0o755], ofItemAtPath: helperScript.path)

  // Write updater log to user-private ~/Library/Logs/MuseSwitcher instead of world-writable /tmp
  let logDir = FileManager.default.homeDirectoryForCurrentUser
    .appendingPathComponent("Library/Logs/MuseSwitcher", isDirectory: true)
  try? FileManager.default.createDirectory(
    at: logDir,
    withIntermediateDirectories: true,
    attributes: [.posixPermissions: 0o700]
  )
  let logFile = logDir.appendingPathComponent("updater.log")

  // Launch truly detached via nohup so parent app termination never interrupts the swap/relaunch
  let launcher = Process()
  launcher.executableURL = URL(fileURLWithPath: "/bin/sh")
  launcher.arguments = [
    "-c",
    "nohup /bin/sh \"$1\" \"$2\" \"$3\" \"$4\" \"$5\" \"$6\" </dev/null >>\"$7\" 2>&1 &",
    "muse-updater-launcher",
    helperScript.path,
  ] + scriptArgs + [logFile.path]
  launcher.standardInput = FileHandle.nullDevice
  launcher.standardOutput = FileHandle.nullDevice
  launcher.standardError = FileHandle.nullDevice
  try launcher.run()
  launcher.waitUntilExit()
}
