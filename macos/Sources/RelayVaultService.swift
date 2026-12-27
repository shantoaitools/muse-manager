import Foundation
import Darwin

private final class NoRedirectRelayVaultDelegate: NSObject, URLSessionTaskDelegate, @unchecked Sendable {
  func urlSession(
    _ session: URLSession,
    task: URLSessionTask,
    willPerformHTTPRedirection response: HTTPURLResponse,
    newRequest request: URLRequest,
    completionHandler: @escaping (URLRequest?) -> Void
  ) {
    completionHandler(nil)
  }
}

struct AccountVaultDocuments {
  let slug: String
  let soulMd: String
  let skillsMd: String
  let agentsMd: String
  let tasksMd: String
}

struct EmergencyTaskWithContent {
  let meta: RelayVaultEmergencyTask
  let rawMarkdown: String
}

enum RelayVaultService {
  static let maxFileBytes = 512 * 1024
  static let maxPropfindBytes = 1024 * 1024
  static let autoRelayCooldownMs: Int64 = 10 * 60 * 1000
  private static let googleDriveApiBase = "https://www.googleapis.com/drive/v3/files"
  private static let googleDriveUploadBase = "https://www.googleapis.com/upload/drive/v3/files"
  private static let reservedWinDeviceStems: Set<String> = [
    "con", "prn", "aux", "nul",
    "com1", "com2", "com3", "com4", "com5", "com6", "com7", "com8", "com9",
    "lpt1", "lpt2", "lpt3", "lpt4", "lpt5", "lpt6", "lpt7", "lpt8", "lpt9",
  ]

  private static func makeSession(timeout: TimeInterval = 20) -> URLSession {
    let cfg = URLSessionConfiguration.ephemeral
    cfg.timeoutIntervalForRequest = timeout
    cfg.timeoutIntervalForResource = max(timeout, 35)
    return URLSession(configuration: cfg, delegate: NoRedirectRelayVaultDelegate(), delegateQueue: nil)
  }

  static func redactSecret(_ text: String, secrets: [String]) -> String {
    var out = text
    for secret in secrets {
      let trimmed = secret.trimmingCharacters(in: .whitespacesAndNewlines)
      if trimmed.count >= 4 {
        out = out.replacingOccurrences(of: trimmed, with: "[REDACTED]")
      }
    }
    return out
  }

  static func redactToken(_ text: String, token: String) -> String {
    redactSecret(text, secrets: [token])
  }

  static func isValidDriveId(_ id: String) -> Bool {
    id.range(of: "^[a-zA-Z0-9_-]{8,128}$", options: .regularExpression) != nil
  }

  static func sanitizeVaultSlug(alias: String, accountId: String) -> String {
    let ascii = alias.lowercased()
      .replacingOccurrences(of: "[^a-z0-9]+", with: "-", options: .regularExpression)
      .trimmingCharacters(in: CharacterSet(charactersIn: "-"))
    let shortAlias = String(ascii.prefix(32))
    let idClean = accountId.lowercased()
      .replacingOccurrences(of: "[^a-z0-9]", with: "", options: .regularExpression)
    let suffix = idClean.isEmpty ? "acct" : String(idClean.prefix(8))
    return shortAlias.isEmpty ? "muse-\(suffix)" : "\(shortAlias)-\(suffix)"
  }

  static func isSafeVaultFileName(_ name: String) -> Bool {
    guard !name.isEmpty, name.count <= 120 else { return false }
    if name.contains("..") || name.contains("/") || name.contains("\\") || name.contains("\0") {
      return false
    }
    guard name.range(of: "^[a-zA-Z0-9._-]+\\.md$", options: .regularExpression) != nil else {
      return false
    }
    let stem = String(name.dropLast(3)).lowercased()
    let baseStem = stem.split(separator: ".").first.map(String.init) ?? stem
    return !reservedWinDeviceStems.contains(baseStem)
  }

  static func sanitizeVaultSubdir(_ raw: String) -> String {
    let segments = raw.trimmingCharacters(in: .whitespacesAndNewlines)
      .replacingOccurrences(of: "\\", with: "/")
      .split(separator: "/")
      .map { String($0).trimmingCharacters(in: .whitespacesAndNewlines) }
      .filter { seg in
        !seg.isEmpty && seg != "." && seg != ".." &&
        seg.range(of: "^[a-zA-Z0-9._\\- \\u{4e00}-\\u{9fff}]+$", options: .regularExpression) != nil
      }
    let joined = segments.prefix(3).joined(separator: "/")
    return joined.isEmpty ? "Muse-Relay-Vault" : joined
  }

  static func remainingQuotaPercent(_ acc: MuseAccountRecord) -> Int? {
    if let d = acc.quotaDetail {
      let lower = d.planValue.lowercased()
      if lower.contains("unlimited") || lower.contains("∞") {
        return 100
      }
      if let p = d.planUsedPercent {
        if p < 100 {
          return max(0, min(100, 100 - p))
        }
        if let e = d.extraUsedPercent, e < 100 {
          return max(0, min(100, 100 - e))
        }
        return 0
      }
    }
    if let pct = acc.quotaPercent {
      return max(0, min(100, pct))
    }
    return nil
  }

  static func pickNextRelayAccount(
    chainIds: [String],
    sourceAccountId: String?,
    excludingIds: Set<String> = [],
    accounts: [MuseAccountRecord],
    thresholdRemainingPct: Int
  ) -> MuseAccountRecord? {
    let byId = Dictionary(uniqueKeysWithValues: accounts.map { ($0.id, $0) })
    let ordered = chainIds.compactMap { byId[$0] }
    guard !ordered.isEmpty else { return nil }
    let startIdx = sourceAccountId.flatMap { sid in ordered.firstIndex(where: { $0.id == sid }) } ?? -1
    let threshold = max(0, min(50, thresholdRemainingPct))

    for step in 1...ordered.count {
      let candidate = ordered[(startIdx + step) % ordered.count]
      if let sid = sourceAccountId, candidate.id == sid { continue }
      if excludingIds.contains(candidate.id) { continue }
      if candidate.authState == "logged_out" { continue }
      if let rem = remainingQuotaPercent(candidate), rem <= threshold { continue }
      return candidate
    }
    return nil
  }

  static func shouldTriggerAutoRelay(
    account: MuseAccountRecord,
    chainIds: [String],
    thresholdRemainingPct: Int,
    lastTriggeredAtMs: Int64?,
    now: Int64 = nowMs()
  ) -> Bool {
    guard chainIds.contains(account.id) else { return false }
    guard account.authState != "logged_out" else { return false }
    if let last = lastTriggeredAtMs, now - last < autoRelayCooldownMs { return false }
    guard let rem = remainingQuotaPercent(account) else { return false }
    return rem <= max(0, min(50, thresholdRemainingPct))
  }

  static func isoNow(_ tsMs: Int64 = nowMs()) -> String {
    let fmt = ISO8601DateFormatter()
    fmt.formatOptions = [.withInternetDateTime]
    return fmt.string(from: Date(timeIntervalSince1970: TimeInterval(tsMs) / 1000.0))
  }

  static func localDateString(_ date: Date = Date()) -> String {
    let fmt = DateFormatter()
    fmt.locale = Locale(identifier: "en_US_POSIX")
    fmt.dateFormat = "yyyy-MM-dd"
    return fmt.string(from: date)
  }

  static func buildAccountVaultDocuments(
    account: MuseAccountRecord,
    soulMd: String,
    skills: [SkillRecord],
    agents: [ExternalAgentRecord],
    quickPrompts: [QuickPromptRecord],
    recentConversationMd: String
  ) -> AccountVaultDocuments {
    let iso = isoNow()
    let slug = sanitizeVaultSlug(alias: account.alias, accountId: account.id)
    let trimmedSoul = soulMd.trimmingCharacters(in: .whitespacesAndNewlines)
    let soulBody = trimmedSoul.isEmpty
      ? "# Soul · \(account.alias)\n\n- Account alias: \(account.alias)\n- Note: \(account.note.isEmpty ? "None" : account.note)\n- Role: general-purpose AI collaboration assistant (persona and long-term memory can be customized in the Muse Manager shared relay vault)\n"
      : (trimmedSoul + "\n")

    let enabledSkills = skills.filter { $0.enabled }
    var skillsLines = [
      "# Skills Snapshot · \(account.alias)",
      "> Updated: \(iso) · Enabled: \(enabledSkills.count)/\(skills.count)",
      "",
    ]
    if enabledSkills.isEmpty {
      skillsLines.append("_No enabled skills._")
    } else {
      for sk in enabledSkills.prefix(40) {
        skillsLines.append("## \(sk.name) (`\(sk.slug)`)")
        if !sk.description.isEmpty { skillsLines.append(sk.description) }
        let body = sk.content.trimmingCharacters(in: .whitespacesAndNewlines)
        if !body.isEmpty {
          skillsLines.append("")
          skillsLines.append(String(body.prefix(2000)))
        }
        skillsLines.append("")
      }
    }

    var agentsLines = [
      "# Agents & Prompts · \(account.alias)",
      "> Updated: \(iso)",
      "",
      "## External Agents",
    ]
    if agents.isEmpty {
      agentsLines.append("_No external agents configured._")
    } else {
      for ag in agents.prefix(30) {
        let desc = ag.kind == "openai_api" ? "API · \(ag.model)" : "CLI · \(ag.command)"
        agentsLines.append("- **\(ag.name)** (\(desc))")
      }
    }
    agentsLines.append("")
    agentsLines.append("## Quick Prompts")
    if quickPrompts.isEmpty {
      agentsLines.append("_No quick prompts configured._")
    } else {
      for qp in quickPrompts.prefix(30) {
        let oneLine = qp.content.replacingOccurrences(of: "\\s+", with: " ", options: .regularExpression).trimmingCharacters(in: .whitespacesAndNewlines)
        agentsLines.append("- **\(qp.label)**: \(String(oneLine.prefix(240)))")
      }
    }

    let remPct = remainingQuotaPercent(account)
    let remPart = remPct.map { " · Remaining Quota: \($0)%" } ?? ""
    let convBody = recentConversationMd.trimmingCharacters(in: .whitespacesAndNewlines)
    let tasksLines = [
      "# Tasks & Conversation Snapshot · \(account.alias)",
      "> Account ID: \(account.id) · Updated: \(iso)\(remPart)",
      "",
      convBody.isEmpty ? "_No recent conversation excerpt yet (open this account page and back up again to capture the latest conversation progress automatically)._" : String(convBody.prefix(8000)),
      "",
    ]

    return AccountVaultDocuments(
      slug: slug,
      soulMd: soulBody,
      skillsMd: skillsLines.joined(separator: "\n") + "\n",
      agentsMd: agentsLines.joined(separator: "\n") + "\n",
      tasksMd: tasksLines.joined(separator: "\n")
    )
  }

  static func buildPeerSharePrompt(
    sourceAlias: String,
    rule: RelayVaultPeerRule,
    soulMd: String?,
    skillsMd: String?,
    agentsMd: String?,
    tasksMd: String?
  ) -> String {
    var sections = [
      "[Cross-account shared memory sync · Source: \(sourceAlias)]",
      "First absorb the latest shared profile from the collaborating account below, then continue the task in the current conversation:",
      "",
    ]
    if rule.includeSoul, let s = soulMd?.trimmingCharacters(in: .whitespacesAndNewlines), !s.isEmpty {
      sections.append("## 1. Shared persona and memory (soul.md)")
      sections.append(String(s.prefix(2800)))
      sections.append("")
    }
    if rule.includeSkills, let s = skillsMd?.trimmingCharacters(in: .whitespacesAndNewlines), !s.isEmpty {
      sections.append("## 2. Shared skill list (skills.md)")
      sections.append(String(s.prefix(2800)))
      sections.append("")
    }
    if rule.includeAgents, let s = agentsMd?.trimmingCharacters(in: .whitespacesAndNewlines), !s.isEmpty {
      sections.append("## 3. Shared agents and instructions (agents.md)")
      sections.append(String(s.prefix(1800)))
      sections.append("")
    }
    if rule.includeTasks, let s = tasksMd?.trimmingCharacters(in: .whitespacesAndNewlines), !s.isEmpty {
      sections.append("## 4. Latest task progress (tasks.md)")
      sections.append(String(s.prefix(4000)))
      sections.append("")
    }
    sections.append("Briefly confirm that you have received the shared context above and are ready to take over or help with the next step.")
    return sections.joined(separator: "\n")
  }

  static func buildEmergencyHandoffMarkdown(
    taskId: String,
    sourceAccountId: String,
    sourceAccountAlias: String,
    targetAccountId: String?,
    reason: String,
    soulMd: String,
    skillsSummary: String,
    conversationContext: String,
    createdAtMs: Int64 = nowMs()
  ) -> String {
    let safeAlias = sourceAccountAlias.replacingOccurrences(of: "[\\r\\n]+", with: " ", options: .regularExpression)
    let safeReason = reason.replacingOccurrences(of: "[\\r\\n]+", with: " ", options: .regularExpression)
    let sSoul = soulMd.trimmingCharacters(in: .whitespacesAndNewlines)
    let sSkills = skillsSummary.trimmingCharacters(in: .whitespacesAndNewlines)
    let sConv = conversationContext.trimmingCharacters(in: .whitespacesAndNewlines)
    return [
      "---",
      "taskId: \(taskId)",
      "sourceAccountId: \(sourceAccountId)",
      "sourceAccountAlias: \(safeAlias)",
      "targetAccountId: \(targetAccountId ?? "")",
      "createdAtMs: \(createdAtMs)",
      "createdAt: \(isoNow(createdAtMs))",
      "reason: \(safeReason)",
      "---",
      "",
      "# Emergency task handoff package · From “\(safeAlias)”",
      "",
      "> Trigger reason: \(safeReason)",
      "",
      "## Account persona and principles (soul.md)",
      sSoul.isEmpty ? "_No custom soul.md configured_" : String(sSoul.prefix(2400)),
      "",
      "## Related skills (skills)",
      sSkills.isEmpty ? "_No additional skills_" : String(sSkills.prefix(2000)),
      "",
      "## Current task context and unfinished progress",
      sConv.isEmpty ? "_No body text captured; continue based on the prompt_" : String(sConv.prefix(6000)),
      "",
      "---",
      "As the receiving account, seamlessly take over the unfinished task above, continue from where it left off, and directly output the next progress.",
      "",
    ].joined(separator: "\n")
  }

  static func parseEmergencyTaskMarkdown(fileName: String, raw: String, status: String = "pending") -> RelayVaultEmergencyTask {
    var meta: [String: String] = [:]
    var body = raw
    if raw.hasPrefix("---\n") || raw.hasPrefix("---\r\n") {
      let lines = raw.components(separatedBy: .newlines)
      if let endIdx = lines.dropFirst().firstIndex(where: { $0.trimmingCharacters(in: .whitespaces) == "---" }) {
        for line in lines[1..<endIdx] {
          if let colon = line.firstIndex(of: ":") {
            let k = String(line[..<colon]).trimmingCharacters(in: .whitespaces)
            let v = String(line[line.index(after: colon)...]).trimmingCharacters(in: .whitespaces)
            if !k.isEmpty { meta[k] = v }
          }
        }
        body = lines[(endIdx + 1)...].joined(separator: "\n")
      }
    }
    let stem = fileName.hasSuffix(".md") ? String(fileName.dropLast(3)) : fileName
    var heading = stem
    for line in body.components(separatedBy: .newlines) {
      let t = line.trimmingCharacters(in: .whitespaces)
      if t.hasPrefix("# ") {
        heading = String(t.dropFirst(2)).trimmingCharacters(in: .whitespaces)
        break
      }
    }
    let previewLines = body.components(separatedBy: .newlines)
      .map { $0.trimmingCharacters(in: .whitespaces) }
      .filter { !$0.isEmpty && !$0.hasPrefix("#") }
      .joined(separator: " ")
    let targetRaw = (meta["targetAccountId"] ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
    return RelayVaultEmergencyTask(
      id: (meta["taskId"]?.isEmpty == false ? meta["taskId"]! : stem),
      fileName: fileName,
      sourceAccountId: meta["sourceAccountId"] ?? "",
      sourceAccountAlias: (meta["sourceAccountAlias"]?.isEmpty == false ? meta["sourceAccountAlias"]! : "External submission"),
      targetAccountId: targetRaw.isEmpty ? nil : targetRaw,
      title: heading,
      createdAtMs: Int64(meta["createdAtMs"] ?? "") ?? nowMs(),
      status: status,
      preview: String(previewLines.prefix(160))
    )
  }

  // MARK: - Local Folder Validation & Symlink-Safe IO (O_NOFOLLOW + Atomic Rename)

  private static func isForbiddenMacRoot(_ path: String) -> Bool {
    let homePath = URL(fileURLWithPath: NSHomeDirectory(), isDirectory: true)
      .standardizedFileURL.resolvingSymlinksInPath().path
    let exactForbidden: Set<String> = [
      "/", "/System", "/Library", "/Applications", "/usr", "/bin", "/sbin",
      "/etc", "/var", "/private", "/private/etc", "/private/var", "/dev", "/Volumes", homePath,
    ]
    if exactForbidden.contains(path) { return true }
    let forbiddenPrefixes = [
      "/System/", "/usr/", "/bin/", "/sbin/", "/private/etc/", "/private/var/db/",
      "/private/var/root/", "/Library/", "/Applications/", "/dev/",
    ]
    return forbiddenPrefixes.contains(where: { path.hasPrefix($0) })
  }

  private static func resolvePathResolvingDeepestExistingAncestor(_ url: URL) -> URL {
    var cursor = url.standardizedFileURL
    var tail: [String] = []
    while !FileManager.default.fileExists(atPath: cursor.path) && cursor.path != "/" {
      tail.append(cursor.lastPathComponent)
      cursor = cursor.deletingLastPathComponent()
    }
    var resolved = cursor.resolvingSymlinksInPath()
    for seg in tail.reversed() {
      resolved = resolved.appendingPathComponent(seg)
    }
    return resolved.standardizedFileURL
  }

  static func resolveSafeLocalVaultRoot(_ rawPath: String, createIfMissing: Bool = true) throws -> URL {
    let trimmed = rawPath.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmed.isEmpty else {
      throw AppError("Select a local shared directory first (such as a Google Drive / iCloud sync folder)")
    }
    let expanded = (trimmed as NSString).expandingTildeInPath
    guard expanded.hasPrefix("/") else {
      throw AppError("Shared directory must be an absolute path")
    }
    if expanded.components(separatedBy: "/").contains("..") {
      throw AppError("Shared directory path must not contain ..")
    }
    let candidate = resolvePathResolvingDeepestExistingAncestor(URL(fileURLWithPath: expanded, isDirectory: true))
    if isForbiddenMacRoot(candidate.path) {
      throw AppError("System directories and the user home root cannot be used as the shared vault path; choose a dedicated subdirectory")
    }
    if createIfMissing {
      try FileManager.default.createDirectory(at: candidate, withIntermediateDirectories: true)
      let finalResolved = candidate.resolvingSymlinksInPath()
      if isForbiddenMacRoot(finalResolved.path) {
        throw AppError("Shared directory resolves to a protected path; access denied")
      }
      return finalResolved
    }
    return candidate
  }

  private static func isPathSymlink(_ path: String) -> Bool {
    var st = stat()
    guard lstat(path, &st) == 0 else { return false }
    return (st.st_mode & S_IFMT) == S_IFLNK
  }

  private static func validateVaultPathComponents(_ components: [String]) throws {
    for comp in components {
      guard !comp.isEmpty, comp != ".", comp != "..",
            !comp.contains("/"), !comp.contains("\\"), !comp.contains("\0") else {
        throw AppError("Illegal path component detected: \(comp)")
      }
    }
  }

  private static func ensureLocalChild(_ root: URL, components: [String], createParents: Bool) throws -> URL {
    try validateVaultPathComponents(components)
    let canonicalRoot = root.resolvingSymlinksInPath().path
    var cur = URL(fileURLWithPath: canonicalRoot, isDirectory: true)
    for (idx, comp) in components.enumerated() {
      let isLast = idx == components.count - 1
      cur = cur.appendingPathComponent(comp, isDirectory: !isLast)
      if isPathSymlink(cur.path) {
        throw AppError("Symbolic link detected (out-of-bounds read/write denied): \(comp)")
      }
      if !isLast {
        if createParents {
          var isDir: ObjCBool = false
          if FileManager.default.fileExists(atPath: cur.path, isDirectory: &isDir) {
            guard isDir.boolValue else {
              throw AppError("A file with the same name conflicts in the shared vault path: \(comp)")
            }
          } else {
            do {
              try FileManager.default.createDirectory(at: cur, withIntermediateDirectories: false)
            } catch let err as NSError where err.code == NSFileWriteFileExistsError {
              var recheckDir: ObjCBool = false
              guard FileManager.default.fileExists(atPath: cur.path, isDirectory: &recheckDir), recheckDir.boolValue else {
                throw AppError("A file with the same name conflicts in the shared vault path: \(comp)")
              }
            }
          }
        } else if !FileManager.default.fileExists(atPath: cur.path) {
          return cur
        }
        let canon = cur.resolvingSymlinksInPath().path
        guard canon == canonicalRoot || canon.hasPrefix(canonicalRoot + "/") else {
          throw AppError("Target path is outside the shared vault directory boundary")
        }
      }
    }
    let parentCanon = cur.deletingLastPathComponent().resolvingSymlinksInPath().path
    guard parentCanon == canonicalRoot || parentCanon.hasPrefix(canonicalRoot + "/") else {
      throw AppError("Target path is outside the shared vault directory boundary")
    }
    return cur
  }

  /// Opens with O_NOFOLLOW + fstat + bounded read to prevent symlink escape and OOM.
  private static func readLimitedFileNoFollow(_ url: URL) throws -> String {
    let fd = open(url.path, O_RDONLY | O_NOFOLLOW)
    if fd < 0 {
      if errno == ELOOP {
        throw AppError("Symbolic link file detected (read denied): \(url.lastPathComponent)")
      }
      throw AppError("Failed to read shared file: \(url.lastPathComponent)")
    }
    defer { close(fd) }
    var st = stat()
    guard fstat(fd, &st) == 0 else {
      throw AppError("Could not read file attributes: \(url.lastPathComponent)")
    }
    guard (st.st_mode & S_IFMT) == S_IFREG else {
      throw AppError("Target is not a regular file: \(url.lastPathComponent)")
    }
    if st.st_size > Int64(maxFileBytes) {
      throw AppError("Shared file exceeds the 512 KB safety limit: \(url.lastPathComponent)")
    }
    var buf = [UInt8](repeating: 0, count: 16384)
    var out = Data()
    out.reserveCapacity(min(Int(max(0, st.st_size)), maxFileBytes))
    while true {
      let n = read(fd, &buf, buf.count)
      if n < 0 {
        if errno == EINTR { continue }
        throw AppError("Error reading shared file: \(url.lastPathComponent)")
      }
      if n == 0 { break }
      if out.count + n > maxFileBytes {
        throw AppError("Shared file exceeds the 512 KB safety limit: \(url.lastPathComponent)")
      }
      out.append(contentsOf: buf[0..<n])
    }
    return String(decoding: out, as: UTF8.self)
  }

  /// Atomically writes via O_CREAT|O_EXCL temp file + rename, rejecting symlink targets.
  private static func writeAtomicNoFollow(_ content: String, to dest: URL) throws {
    if isPathSymlink(dest.path) {
      throw AppError("Target file is a symbolic link; overwrite denied: \(dest.lastPathComponent)")
    }
    let dir = dest.deletingLastPathComponent()
    let tmp = dir.appendingPathComponent(".muse-vault-tmp-\(UUID().uuidString)")
    let fd = open(tmp.path, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW, 0o600)
    guard fd >= 0 else {
      throw AppError("Could not create a temporary write file")
    }
    let data = Data(content.utf8)
    var writeErr: Error?
    data.withUnsafeBytes { rawBuf in
      guard let base = rawBuf.baseAddress else { return }
      var offset = 0
      while offset < data.count {
        let written = write(fd, base.advanced(by: offset), data.count - offset)
        if written < 0 {
          if errno == EINTR { continue }
          writeErr = AppError("Failed to write the temporary file")
          break
        }
        offset += written
      }
    }
    close(fd)
    if let err = writeErr {
      try? FileManager.default.removeItem(at: tmp)
      throw err
    }
    if isPathSymlink(dest.path) {
      try? FileManager.default.removeItem(at: tmp)
      throw AppError("Target file is a symbolic link; overwrite denied: \(dest.lastPathComponent)")
    }
    if rename(tmp.path, dest.path) != 0 {
      try? FileManager.default.removeItem(at: tmp)
      throw AppError("Failed to atomically save the shared file: \(dest.lastPathComponent)")
    }
  }

  // MARK: - Bounded Streaming HTTP Helper

  private static func fetchBoundedData(
    for req: URLRequest,
    session: URLSession,
    maxBytes: Int,
    secrets: [String] = []
  ) async throws -> (Data, Int) {
    do {
      let (asyncBytes, resp) = try await session.bytes(for: req)
      let httpResp = resp as? HTTPURLResponse
      let code = httpResp?.statusCode ?? 0
      if resp.expectedContentLength > Int64(maxBytes) {
        throw AppError("Remote response body exceeds the \(maxBytes / 1024) KB safety limit")
      }
      var data = Data()
      if resp.expectedContentLength > 0 {
        data.reserveCapacity(min(Int(resp.expectedContentLength), maxBytes))
      }
      for try await byte in asyncBytes {
        if data.count >= maxBytes {
          throw AppError("Remote response body exceeds the \(maxBytes / 1024) KB safety limit")
        }
        data.append(byte)
      }
      return (data, code)
    } catch let err as AppError {
      throw AppError(redactSecret(err.localizedDescription, secrets: secrets))
    } catch {
      throw AppError(redactSecret(error.localizedDescription, secrets: secrets))
    }
  }

  // MARK: - WebDAV Helpers

  private static func isStrictLanHost(_ host: String) -> Bool {
    let h = host.trimmingCharacters(in: CharacterSet(charactersIn: "[]")).lowercased()
    if h == "localhost" || h.hasSuffix(".local") || h == "::1" { return true }
    let parts = h.split(separator: ".").compactMap { Int($0) }
    guard parts.count == 4, parts.allSatisfy({ $0 >= 0 && $0 <= 255 }),
          parts.map(String.init).joined(separator: ".") == h else {
      return false
    }
    let (a, b) = (parts[0], parts[1])
    return a == 127 || a == 10 || (a == 192 && b == 168) || (a == 172 && (16...31).contains(b)) || (a == 100 && (64...127).contains(b))
  }

  private static func resolveWebDavBaseAndSubdir(_ webdav: WebDavConfig, subdir: String) throws -> (base: URL, subSegments: [String], root: URL) {
    let raw = webdav.url.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !raw.isEmpty, var comps = URLComponents(string: raw), let host = comps.host?.lowercased(), !host.isEmpty else {
      throw AppError("Configure a valid WebDAV address under “Encrypted Backup & Cloud Sync” first")
    }
    let scheme = comps.scheme?.lowercased() ?? ""
    guard scheme == "https" || (scheme == "http" && isStrictLanHost(host)) else {
      throw AppError("Public WebDAV only supports HTTPS (LAN addresses may use HTTP)")
    }
    comps.query = nil
    comps.fragment = nil
    guard let cleanBase = comps.url else {
      throw AppError("Invalid WebDAV base address")
    }
    let subSegments = sanitizeVaultSubdir(subdir).split(separator: "/").map(String.init)
    var root = cleanBase
    for seg in subSegments {
      root = root.appendingPathComponent(seg)
    }
    return (cleanBase, subSegments, root)
  }

  private static func webDavSecrets(_ webdav: WebDavConfig) -> [String] {
    var list: [String] = []
    if !webdav.password.isEmpty { list.append(webdav.password) }
    if let comps = URLComponents(string: webdav.url), let p = comps.password, !p.isEmpty {
      list.append(p)
    }
    return list
  }

  private static func webDavEnsureDirs(base: URL, segments: [String], webdav: WebDavConfig, session: URLSession) async {
    var cur = base
    for seg in segments {
      cur = cur.appendingPathComponent(seg, isDirectory: true)
      var req = URLRequest(url: cur)
      req.httpMethod = "MKCOL"
      if let auth = webDavAuthHeader(webdav) { req.setValue(auth, forHTTPHeaderField: "Authorization") }
      _ = try? await session.data(for: req)
    }
  }

  private static func webDavPut(url: URL, text: String, webdav: WebDavConfig, session: URLSession) async throws {
    var req = URLRequest(url: url)
    req.httpMethod = "PUT"
    req.setValue("text/markdown; charset=utf-8", forHTTPHeaderField: "Content-Type")
    if let auth = webDavAuthHeader(webdav) { req.setValue(auth, forHTTPHeaderField: "Authorization") }
    req.httpBody = Data(text.utf8)
    do {
      let (_, resp) = try await session.data(for: req)
      let code = (resp as? HTTPURLResponse)?.statusCode ?? 0
      guard (200...299).contains(code) else {
        throw AppError("WebDAV write failed (HTTP \(code))")
      }
    } catch let err as AppError {
      throw err
    } catch {
      throw AppError("WebDAV write failed: \(redactSecret(error.localizedDescription, secrets: webDavSecrets(webdav)))")
    }
  }

  private static func webDavGet(url: URL, webdav: WebDavConfig, session: URLSession) async throws -> String? {
    var req = URLRequest(url: url)
    req.httpMethod = "GET"
    if let auth = webDavAuthHeader(webdav) { req.setValue(auth, forHTTPHeaderField: "Authorization") }
    let (data, code) = try await fetchBoundedData(for: req, session: session, maxBytes: maxFileBytes, secrets: webDavSecrets(webdav))
    if code == 404 { return nil }
    guard (200...299).contains(code) else {
      throw AppError("WebDAV read failed (HTTP \(code))")
    }
    return String(decoding: data, as: UTF8.self)
  }

  private static func webDavListPendingFiles(pendingDir: URL, webdav: WebDavConfig, session: URLSession) async throws -> [String] {
    let dirUrl = pendingDir.absoluteString.hasSuffix("/") ? pendingDir : URL(string: pendingDir.absoluteString + "/") ?? pendingDir
    var req = URLRequest(url: dirUrl)
    req.httpMethod = "PROPFIND"
    req.setValue("1", forHTTPHeaderField: "Depth")
    req.setValue("application/xml; charset=utf-8", forHTTPHeaderField: "Content-Type")
    if let auth = webDavAuthHeader(webdav) { req.setValue(auth, forHTTPHeaderField: "Authorization") }
    req.httpBody = Data(#"<?xml version="1.0" encoding="utf-8"?><d:propfind xmlns:d="DAV:"><d:prop><d:displayname/></d:prop></d:propfind>"#.utf8)
    let (data, code) = try await fetchBoundedData(for: req, session: session, maxBytes: maxPropfindBytes, secrets: webDavSecrets(webdav))
    if code == 404 { return [] }
    guard (200...299).contains(code) || code == 207 else {
      throw AppError("WebDAV directory listing failed (HTTP \(code))")
    }
    let xml = String(decoding: data, as: UTF8.self)
    guard let rx = try? NSRegularExpression(pattern: "<[^>\\s]*href(?:\\s[^>]*)?>([^<]+)</[^>]*href>", options: [.caseInsensitive]) else {
      return []
    }
    var files: [String] = []
    var seen: Set<String> = []
    let ns = xml as NSString
    for m in rx.matches(in: xml, range: NSRange(location: 0, length: ns.length)) {
      var href = ns.substring(with: m.range(at: 1)).trimmingCharacters(in: .whitespacesAndNewlines)
      if let q = href.firstIndex(of: "?") { href = String(href[..<q]) }
      if let h = href.firstIndex(of: "#") { href = String(href[..<h]) }
      let decoded = href.removingPercentEncoding ?? href
      let last = decoded.trimmingCharacters(in: CharacterSet(charactersIn: "/")).split(separator: "/").last.map(String.init) ?? ""
      if isSafeVaultFileName(last) && !seen.contains(last) {
        seen.insert(last)
        files.append(last)
      }
    }
    return files.sorted()
  }

  // MARK: - Google Drive Direct API (Strictly pinned to www.googleapis.com)

  private static func escapeDriveQuery(_ value: String) -> String {
    value.replacingOccurrences(of: "\\", with: "\\\\")
      .replacingOccurrences(of: "'", with: "\\'")
  }

  private static func requireDriveToken(_ cfg: RelayVaultConfig) throws -> String {
    let tok = cfg.googleDriveAccessToken.trimmingCharacters(in: .whitespacesAndNewlines)
    guard tok.count >= 12 else {
      throw AppError("Enter a valid Google Drive OAuth Access Token first (or use a “Local sync directory” pointing directly at the Google Drive desktop folder)")
    }
    return tok
  }

  private static func makeDriveUrl(_ base: String, pathSuffix: String = "", queryItems: [URLQueryItem] = []) throws -> URL {
    guard var comps = URLComponents(string: base + pathSuffix) else {
      throw AppError("Failed to build the Google Drive API address")
    }
    if !queryItems.isEmpty { comps.queryItems = queryItems }
    guard let url = comps.url, url.scheme == "https", url.host == "www.googleapis.com" else {
      throw AppError("Google Drive API host validation failed")
    }
    return url
  }

  private static func driveQueryFirstId(query: String, token: String, session: URLSession) async throws -> String? {
    let url = try makeDriveUrl(googleDriveApiBase, queryItems: [
      URLQueryItem(name: "q", value: query),
      URLQueryItem(name: "fields", value: "files(id,name)"),
      URLQueryItem(name: "pageSize", value: "1"),
      URLQueryItem(name: "spaces", value: "drive"),
    ])
    var req = URLRequest(url: url)
    req.httpMethod = "GET"
    req.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
    let (data, code) = try await fetchBoundedData(for: req, session: session, maxBytes: maxFileBytes, secrets: [token])
    if code == 401 || code == 403 {
      throw AppError("Google Drive token is invalid or expired (HTTP \(code)); update the Access Token")
    }
    guard (200...299).contains(code) else {
      throw AppError("Google Drive query failed (HTTP \(code))")
    }
    let obj = (try? JSONSerialization.jsonObject(with: data) as? [String: Any]) ?? [:]
    let files = (obj["files"] as? [[String: Any]]) ?? []
    guard let id = files.first?["id"] as? String else { return nil }
    guard isValidDriveId(id) else {
      throw AppError("Google Drive returned an illegal resource ID")
    }
    return id
  }

  private static func driveFindFolder(name: String, parentId: String?, token: String, session: URLSession) async throws -> String? {
    let safeName = escapeDriveQuery(name)
    var q = "name='\(safeName)' and mimeType='application/vnd.google-apps.folder' and trashed=false"
    if let p = parentId, !p.isEmpty {
      q += " and '\(escapeDriveQuery(p))' in parents"
    }
    return try await driveQueryFirstId(query: q, token: token, session: session)
  }

  private static func driveEnsureFolder(name: String, parentId: String?, token: String, session: URLSession) async throws -> String {
    if let existing = try await driveFindFolder(name: name, parentId: parentId, token: token, session: session) {
      return existing
    }
    let url = try makeDriveUrl(googleDriveApiBase)
    var req = URLRequest(url: url)
    req.httpMethod = "POST"
    req.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
    req.setValue("application/json; charset=utf-8", forHTTPHeaderField: "Content-Type")
    var body: [String: Any] = [
      "name": name,
      "mimeType": "application/vnd.google-apps.folder",
    ]
    if let p = parentId, !p.isEmpty { body["parents"] = [p] }
    req.httpBody = try JSONSerialization.data(withJSONObject: body)
    let (data, code) = try await fetchBoundedData(for: req, session: session, maxBytes: maxFileBytes, secrets: [token])
    guard (200...299).contains(code),
          let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
          let id = obj["id"] as? String, isValidDriveId(id) else {
      throw AppError("Google Drive folder creation failed (HTTP \(code))")
    }
    return id
  }

  private static func driveResolveRootId(cfg: RelayVaultConfig, token: String, session: URLSession, createIfMissing: Bool) async throws -> String? {
    let customId = cfg.googleDriveFolderId.trimmingCharacters(in: .whitespacesAndNewlines)
    if !customId.isEmpty {
      guard isValidDriveId(customId) else {
        throw AppError("Invalid Google Drive Folder ID format")
      }
      return customId
    }
    let name = sanitizeVaultSubdir(cfg.googleDriveFolderName).replacingOccurrences(of: "/", with: "-")
    if createIfMissing {
      return try await driveEnsureFolder(name: name, parentId: nil, token: token, session: session)
    }
    return try await driveFindFolder(name: name, parentId: nil, token: token, session: session)
  }

  private static func driveUpsertMarkdown(name: String, parentId: String, text: String, token: String, session: URLSession) async throws {
    let q = "name='\(escapeDriveQuery(name))' and '\(escapeDriveQuery(parentId))' in parents and trashed=false"
    if let existingId = try await driveQueryFirstId(query: q, token: token, session: session) {
      let url = try makeDriveUrl(googleDriveUploadBase, pathSuffix: "/\(existingId)", queryItems: [
        URLQueryItem(name: "uploadType", value: "media"),
      ])
      var req = URLRequest(url: url)
      req.httpMethod = "PATCH"
      req.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
      req.setValue("text/markdown; charset=utf-8", forHTTPHeaderField: "Content-Type")
      req.httpBody = Data(text.utf8)
      let (_, code) = try await fetchBoundedData(for: req, session: session, maxBytes: maxFileBytes, secrets: [token])
      guard (200...299).contains(code) else {
        throw AppError("Google Drive file update failed (HTTP \(code))")
      }
      return
    }

    let boundary = "muse-vault-\(UUID().uuidString.replacingOccurrences(of: "-", with: ""))"
    let metaJson = try JSONSerialization.data(withJSONObject: [
      "name": name,
      "parents": [parentId],
      "mimeType": "text/markdown",
    ])
    var payload = Data()
    payload.append(Data("--\(boundary)\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n".utf8))
    payload.append(metaJson)
    payload.append(Data("\r\n--\(boundary)\r\nContent-Type: text/markdown; charset=UTF-8\r\n\r\n".utf8))
    payload.append(Data(text.utf8))
    payload.append(Data("\r\n--\(boundary)--\r\n".utf8))

    let url = try makeDriveUrl(googleDriveUploadBase, queryItems: [
      URLQueryItem(name: "uploadType", value: "multipart"),
    ])
    var req = URLRequest(url: url)
    req.httpMethod = "POST"
    req.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
    req.setValue("multipart/related; boundary=\(boundary)", forHTTPHeaderField: "Content-Type")
    req.httpBody = payload
    let (_, code) = try await fetchBoundedData(for: req, session: session, maxBytes: maxFileBytes, secrets: [token])
    guard (200...299).contains(code) else {
      throw AppError("Google Drive file upload failed (HTTP \(code))")
    }
  }

  private static func driveReadMarkdown(name: String, parentId: String, token: String, session: URLSession) async throws -> String? {
    let q = "name='\(escapeDriveQuery(name))' and '\(escapeDriveQuery(parentId))' in parents and trashed=false"
    guard let fileId = try await driveQueryFirstId(query: q, token: token, session: session) else { return nil }
    let url = try makeDriveUrl(googleDriveApiBase, pathSuffix: "/\(fileId)", queryItems: [
      URLQueryItem(name: "alt", value: "media"),
    ])
    var req = URLRequest(url: url)
    req.httpMethod = "GET"
    req.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
    let (data, code) = try await fetchBoundedData(for: req, session: session, maxBytes: maxFileBytes, secrets: [token])
    if code == 404 { return nil }
    if code == 401 || code == 403 {
      throw AppError("Google Drive token is invalid or lacks permission (HTTP \(code))")
    }
    guard (200...299).contains(code) else {
      throw AppError("Google Drive file read failed (HTTP \(code))")
    }
    return String(decoding: data, as: UTF8.self)
  }

  private static func driveListMarkdownFiles(parentId: String, token: String, session: URLSession) async throws -> [(id: String, name: String)] {
    let url = try makeDriveUrl(googleDriveApiBase, queryItems: [
      URLQueryItem(name: "q", value: "'\(escapeDriveQuery(parentId))' in parents and trashed=false and mimeType!='application/vnd.google-apps.folder' and name contains '.md'"),
      URLQueryItem(name: "fields", value: "files(id,name)"),
      URLQueryItem(name: "orderBy", value: "name"),
      URLQueryItem(name: "pageSize", value: "30"),
      URLQueryItem(name: "spaces", value: "drive"),
    ])
    var req = URLRequest(url: url)
    req.httpMethod = "GET"
    req.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
    let (data, code) = try await fetchBoundedData(for: req, session: session, maxBytes: maxFileBytes, secrets: [token])
    if code == 401 || code == 403 {
      throw AppError("Google Drive token is invalid or expired (HTTP \(code))")
    }
    guard (200...299).contains(code) else {
      throw AppError("Google Drive task listing failed (HTTP \(code))")
    }
    let obj = (try? JSONSerialization.jsonObject(with: data) as? [String: Any]) ?? [:]
    let files = (obj["files"] as? [[String: Any]]) ?? []
    return files.compactMap { item in
      guard let id = item["id"] as? String, isValidDriveId(id),
            let name = item["name"] as? String, isSafeVaultFileName(name) else { return nil }
      return (id: id, name: name)
    }.sorted { $0.name < $1.name }
  }

  // MARK: - Unified Storage Operations

  static func writeAccountDocuments(
    _ docs: AccountVaultDocuments,
    cfg: RelayVaultConfig,
    webdav: WebDavConfig
  ) async throws -> String {
    switch cfg.storageMode {
    case "webdav":
      let (base, subSegments, root) = try resolveWebDavBaseAndSubdir(webdav, subdir: cfg.webdavSubdir)
      let session = makeSession()
      defer { session.finishTasksAndInvalidate() }
      await webDavEnsureDirs(base: base, segments: subSegments + ["profiles", docs.slug], webdav: webdav, session: session)
      let dir = root.appendingPathComponent("profiles").appendingPathComponent(docs.slug)
      try await webDavPut(url: dir.appendingPathComponent("soul.md"), text: docs.soulMd, webdav: webdav, session: session)
      try await webDavPut(url: dir.appendingPathComponent("skills.md"), text: docs.skillsMd, webdav: webdav, session: session)
      try await webDavPut(url: dir.appendingPathComponent("agents.md"), text: docs.agentsMd, webdav: webdav, session: session)
      try await webDavPut(url: dir.appendingPathComponent("tasks.md"), text: docs.tasksMd, webdav: webdav, session: session)
      return "WebDAV/\(sanitizeVaultSubdir(cfg.webdavSubdir))/profiles/\(docs.slug)"

    case "google_drive":
      let token = try requireDriveToken(cfg)
      let session = makeSession()
      defer { session.finishTasksAndInvalidate() }
      do {
        guard let rootId = try await driveResolveRootId(cfg: cfg, token: token, session: session, createIfMissing: true) else {
          throw AppError("Could not resolve the Google Drive root folder")
        }
        let profilesId = try await driveEnsureFolder(name: "profiles", parentId: rootId, token: token, session: session)
        let slugId = try await driveEnsureFolder(name: docs.slug, parentId: profilesId, token: token, session: session)
        try await driveUpsertMarkdown(name: "soul.md", parentId: slugId, text: docs.soulMd, token: token, session: session)
        try await driveUpsertMarkdown(name: "skills.md", parentId: slugId, text: docs.skillsMd, token: token, session: session)
        try await driveUpsertMarkdown(name: "agents.md", parentId: slugId, text: docs.agentsMd, token: token, session: session)
        try await driveUpsertMarkdown(name: "tasks.md", parentId: slugId, text: docs.tasksMd, token: token, session: session)
        return "Google Drive/\(cfg.googleDriveFolderName)/profiles/\(docs.slug)"
      } catch {
        throw AppError(redactToken(error.localizedDescription, token: token))
      }

    default:
      let root = try resolveSafeLocalVaultRoot(cfg.localFolderPath, createIfMissing: true)
      for (name, content) in [("soul.md", docs.soulMd), ("skills.md", docs.skillsMd), ("agents.md", docs.agentsMd), ("tasks.md", docs.tasksMd)] {
        let dest = try ensureLocalChild(root, components: ["profiles", docs.slug, name], createParents: true)
        try writeAtomicNoFollow(content, to: dest)
      }
      return root.appendingPathComponent("profiles").appendingPathComponent(docs.slug).path
    }
  }

  static func readAccountDocuments(
    slug: String,
    cfg: RelayVaultConfig,
    webdav: WebDavConfig
  ) async throws -> (soul: String?, skills: String?, agents: String?, tasks: String?) {
    switch cfg.storageMode {
    case "webdav":
      let (_, _, root) = try resolveWebDavBaseAndSubdir(webdav, subdir: cfg.webdavSubdir)
      let session = makeSession()
      defer { session.finishTasksAndInvalidate() }
      let dir = root.appendingPathComponent("profiles").appendingPathComponent(slug)
      let soul = try await webDavGet(url: dir.appendingPathComponent("soul.md"), webdav: webdav, session: session)
      let skills = try await webDavGet(url: dir.appendingPathComponent("skills.md"), webdav: webdav, session: session)
      let agents = try await webDavGet(url: dir.appendingPathComponent("agents.md"), webdav: webdav, session: session)
      let tasks = try await webDavGet(url: dir.appendingPathComponent("tasks.md"), webdav: webdav, session: session)
      return (soul, skills, agents, tasks)

    case "google_drive":
      let token = try requireDriveToken(cfg)
      let session = makeSession()
      defer { session.finishTasksAndInvalidate() }
      do {
        guard let rootId = try await driveResolveRootId(cfg: cfg, token: token, session: session, createIfMissing: false),
              let profilesId = try await driveFindFolder(name: "profiles", parentId: rootId, token: token, session: session),
              let slugId = try await driveFindFolder(name: slug, parentId: profilesId, token: token, session: session) else {
          return (nil, nil, nil, nil)
        }
        let soul = try await driveReadMarkdown(name: "soul.md", parentId: slugId, token: token, session: session)
        let skills = try await driveReadMarkdown(name: "skills.md", parentId: slugId, token: token, session: session)
        let agents = try await driveReadMarkdown(name: "agents.md", parentId: slugId, token: token, session: session)
        let tasks = try await driveReadMarkdown(name: "tasks.md", parentId: slugId, token: token, session: session)
        return (soul, skills, agents, tasks)
      } catch {
        throw AppError(redactToken(error.localizedDescription, token: token))
      }

    default:
      let root = try resolveSafeLocalVaultRoot(cfg.localFolderPath, createIfMissing: false)
      guard FileManager.default.fileExists(atPath: root.path) else {
        return (nil, nil, nil, nil)
      }
      func load(_ name: String) throws -> String? {
        let p = try ensureLocalChild(root, components: ["profiles", slug, name], createParents: false)
        guard FileManager.default.fileExists(atPath: p.path) else { return nil }
        return try readLimitedFileNoFollow(p)
      }
      return (try load("soul.md"), try load("skills.md"), try load("agents.md"), try load("tasks.md"))
    }
  }

  static func writeEmergencyTask(
    fileName: String,
    markdown: String,
    cfg: RelayVaultConfig,
    webdav: WebDavConfig
  ) async throws {
    guard isSafeVaultFileName(fileName) else {
      throw AppError("Illegal handoff task file name")
    }
    switch cfg.storageMode {
    case "webdav":
      let (base, subSegments, root) = try resolveWebDavBaseAndSubdir(webdav, subdir: cfg.webdavSubdir)
      let session = makeSession()
      defer { session.finishTasksAndInvalidate() }
      await webDavEnsureDirs(base: base, segments: subSegments + ["emergency-handoff", "pending"], webdav: webdav, session: session)
      let dest = root.appendingPathComponent("emergency-handoff").appendingPathComponent("pending").appendingPathComponent(fileName)
      try await webDavPut(url: dest, text: markdown, webdav: webdav, session: session)

    case "google_drive":
      let token = try requireDriveToken(cfg)
      let session = makeSession()
      defer { session.finishTasksAndInvalidate() }
      do {
        guard let rootId = try await driveResolveRootId(cfg: cfg, token: token, session: session, createIfMissing: true) else {
          throw AppError("Could not resolve the Google Drive root folder")
        }
        let handoffId = try await driveEnsureFolder(name: "emergency-handoff", parentId: rootId, token: token, session: session)
        let pendingId = try await driveEnsureFolder(name: "pending", parentId: handoffId, token: token, session: session)
        try await driveUpsertMarkdown(name: fileName, parentId: pendingId, text: markdown, token: token, session: session)
      } catch {
        throw AppError(redactToken(error.localizedDescription, token: token))
      }

    default:
      let root = try resolveSafeLocalVaultRoot(cfg.localFolderPath, createIfMissing: true)
      let dest = try ensureLocalChild(root, components: ["emergency-handoff", "pending", fileName], createParents: true)
      try writeAtomicNoFollow(markdown, to: dest)
    }
  }

  static func listPendingEmergencyTasks(
    cfg: RelayVaultConfig,
    webdav: WebDavConfig
  ) async throws -> [EmergencyTaskWithContent] {
    switch cfg.storageMode {
    case "webdav":
      let (_, _, root) = try resolveWebDavBaseAndSubdir(webdav, subdir: cfg.webdavSubdir)
      let session = makeSession()
      defer { session.finishTasksAndInvalidate() }
      let pendingDir = root.appendingPathComponent("emergency-handoff").appendingPathComponent("pending")
      let names = try await webDavListPendingFiles(pendingDir: pendingDir, webdav: webdav, session: session)
      var out: [EmergencyTaskWithContent] = []
      for name in names.prefix(20) {
        if let raw = try await webDavGet(url: pendingDir.appendingPathComponent(name), webdav: webdav, session: session) {
          out.append(EmergencyTaskWithContent(meta: parseEmergencyTaskMarkdown(fileName: name, raw: raw, status: "pending"), rawMarkdown: raw))
        }
      }
      return out

    case "google_drive":
      let token = try requireDriveToken(cfg)
      let session = makeSession()
      defer { session.finishTasksAndInvalidate() }
      do {
        guard let rootId = try await driveResolveRootId(cfg: cfg, token: token, session: session, createIfMissing: false),
              let handoffId = try await driveFindFolder(name: "emergency-handoff", parentId: rootId, token: token, session: session),
              let pendingId = try await driveFindFolder(name: "pending", parentId: handoffId, token: token, session: session) else {
          return []
        }
        let items = try await driveListMarkdownFiles(parentId: pendingId, token: token, session: session)
        var out: [EmergencyTaskWithContent] = []
        for item in items.prefix(20) {
          let url = try makeDriveUrl(googleDriveApiBase, pathSuffix: "/\(item.id)", queryItems: [
            URLQueryItem(name: "alt", value: "media"),
          ])
          var req = URLRequest(url: url)
          req.httpMethod = "GET"
          req.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
          let (data, code) = try await fetchBoundedData(for: req, session: session, maxBytes: maxFileBytes, secrets: [token])
          if (200...299).contains(code) {
            let raw = String(decoding: data, as: UTF8.self)
            out.append(EmergencyTaskWithContent(meta: parseEmergencyTaskMarkdown(fileName: item.name, raw: raw, status: "pending"), rawMarkdown: raw))
          }
        }
        return out
      } catch {
        throw AppError(redactToken(error.localizedDescription, token: token))
      }

    default:
      let root = try resolveSafeLocalVaultRoot(cfg.localFolderPath, createIfMissing: false)
      guard FileManager.default.fileExists(atPath: root.path) else { return [] }
      let pendingDir = try ensureLocalChild(root, components: ["emergency-handoff", "pending"], createParents: false)
      guard FileManager.default.fileExists(atPath: pendingDir.path), !isPathSymlink(pendingDir.path) else {
        return []
      }
      let names = ((try? FileManager.default.contentsOfDirectory(atPath: pendingDir.path)) ?? [])
        .filter { isSafeVaultFileName($0) }
        .sorted()
      var out: [EmergencyTaskWithContent] = []
      for name in names.prefix(20) {
        if let safeUrl = try? ensureLocalChild(root, components: ["emergency-handoff", "pending", name], createParents: false),
           let raw = try? readLimitedFileNoFollow(safeUrl) {
          out.append(EmergencyTaskWithContent(meta: parseEmergencyTaskMarkdown(fileName: name, raw: raw, status: "pending"), rawMarkdown: raw))
        }
      }
      return out
    }
  }

  static func archiveEmergencyTask(
    fileName: String,
    markdown: String,
    cfg: RelayVaultConfig,
    webdav: WebDavConfig
  ) async throws {
    guard isSafeVaultFileName(fileName) else { return }
    switch cfg.storageMode {
    case "webdav":
      let (base, subSegments, root) = try resolveWebDavBaseAndSubdir(webdav, subdir: cfg.webdavSubdir)
      let session = makeSession()
      defer { session.finishTasksAndInvalidate() }
      await webDavEnsureDirs(base: base, segments: subSegments + ["emergency-handoff", "done"], webdav: webdav, session: session)
      let doneUrl = root.appendingPathComponent("emergency-handoff").appendingPathComponent("done").appendingPathComponent(fileName)
      let pendUrl = root.appendingPathComponent("emergency-handoff").appendingPathComponent("pending").appendingPathComponent(fileName)
      try await webDavPut(url: doneUrl, text: markdown, webdav: webdav, session: session)
      var del = URLRequest(url: pendUrl)
      del.httpMethod = "DELETE"
      if let auth = webDavAuthHeader(webdav) { del.setValue(auth, forHTTPHeaderField: "Authorization") }
      let (_, delCode) = try await fetchBoundedData(for: del, session: session, maxBytes: maxFileBytes, secrets: webDavSecrets(webdav))
      guard (200...299).contains(delCode) || delCode == 404 else {
        throw AppError("WebDAV pending-task cleanup failed (HTTP \(delCode))")
      }

    case "google_drive":
      let token = try requireDriveToken(cfg)
      let session = makeSession()
      defer { session.finishTasksAndInvalidate() }
      do {
        guard let rootId = try await driveResolveRootId(cfg: cfg, token: token, session: session, createIfMissing: true) else {
          throw AppError("Could not resolve the Google Drive root folder")
        }
        let handoffId = try await driveEnsureFolder(name: "emergency-handoff", parentId: rootId, token: token, session: session)
        let pendingId = try await driveEnsureFolder(name: "pending", parentId: handoffId, token: token, session: session)
        let doneId = try await driveEnsureFolder(name: "done", parentId: handoffId, token: token, session: session)
        let q = "name='\(escapeDriveQuery(fileName))' and '\(escapeDriveQuery(pendingId))' in parents and trashed=false"
        if let fileId = try await driveQueryFirstId(query: q, token: token, session: session) {
          let url = try makeDriveUrl(googleDriveApiBase, pathSuffix: "/\(fileId)", queryItems: [
            URLQueryItem(name: "addParents", value: doneId),
            URLQueryItem(name: "removeParents", value: pendingId),
          ])
          var req = URLRequest(url: url)
          req.httpMethod = "PATCH"
          req.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
          req.setValue("application/json; charset=utf-8", forHTTPHeaderField: "Content-Type")
          req.httpBody = Data("{}".utf8)
          let (_, code) = try await fetchBoundedData(for: req, session: session, maxBytes: maxFileBytes, secrets: [token])
          guard (200...299).contains(code) else {
            throw AppError("Google Drive handoff-task archiving failed (HTTP \(code))")
          }
        }
      } catch {
        throw AppError(redactToken(error.localizedDescription, token: token))
      }

    default:
      let root = try resolveSafeLocalVaultRoot(cfg.localFolderPath, createIfMissing: true)
      let src = try ensureLocalChild(root, components: ["emergency-handoff", "pending", fileName], createParents: false)
      let dst = try ensureLocalChild(root, components: ["emergency-handoff", "done", fileName], createParents: true)
      if isPathSymlink(src.path) || isPathSymlink(dst.path) {
        throw AppError("Symbolic link detected; archive operation denied")
      }
      if FileManager.default.fileExists(atPath: src.path) {
        if rename(src.path, dst.path) != 0 {
          try writeAtomicNoFollow(markdown, to: dst)
          try FileManager.default.removeItem(at: src)
        }
      } else {
        try writeAtomicNoFollow(markdown, to: dst)
      }
    }
  }
}
