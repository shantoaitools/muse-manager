import AppKit
import Carbon
import CryptoKit
import Foundation
import UniformTypeIdentifiers
import UserNotifications
import WebKit

private func deterministicDataStoreUUID(for accountId: String) -> UUID {
  if let u = UUID(uuidString: accountId) { return u }
  let digest = Array(SHA256.hash(data: Data("muse-account:\(accountId)".utf8)))
  var b = Array(digest.prefix(16))
  b[6] = (b[6] & 0x0f) | 0x50
  b[8] = (b[8] & 0x3f) | 0x80
  return UUID(uuid: (b[0], b[1], b[2], b[3], b[4], b[5], b[6], b[7], b[8], b[9], b[10], b[11], b[12], b[13], b[14], b[15]))
}

private func isSafeExternalHttpUrl(_ url: URL) -> Bool {
  guard let scheme = url.scheme?.lowercased(), scheme == "http" || scheme == "https" else { return false }
  return !(url.host ?? "").isEmpty
}

/// Home page for an account container, used only when no last-known
/// muse.ai URL has been remembered for the account yet.
let museHomeUrl = URL(string: "https://muse.ai/")!

/// Returns the URL only if it is a restorable muse.ai page (https on
/// muse.ai or a subdomain). Anything else (about:blank, the local recovery
/// card, external/auth-provider pages) is never remembered or reloaded.
func validatedMuseRestoreUrl(_ url: URL?) -> URL? {
  guard let url, url.scheme?.lowercased() == "https" else { return nil }
  let host = (url.host ?? "").lowercased()
  guard host == "muse.ai" || host.hasSuffix(".muse.ai") else { return nil }
  return url
}

private let SIDEBAR_WIDTH: CGFloat = 284
private let TOP_BAR_HEIGHT: CGFloat = 44
private let ACCOUNT_SUBBAR_HEIGHT: CGFloat = 78 // 44px main subbar + 34px quick-prompt bar
private let SPLIT_HEADER_HEIGHT: CGFloat = 32
private let SPLIT_DIVIDER_WIDTH: CGFloat = 6
private let MAX_WARM_VIEWS = 8

// Exact prompts for the chat Transfer feature (export in the current chat,
// import in a new chat in the target account). Keep in sync with Windows.
private let transferExportPrompt = """
[Muse Manager Transfer] Please create ONE complete export/backup file of ONLY this specific chat and attach it to your reply as a downloadable file.

Requirements:
- Cover this chat from the very beginning to now: the full transcript (every user and assistant message), all decisions, files/attachments shared or produced, current progress, pending items, blockers, and the exact next step. Do not include any other chat or account-wide data.
- Prefer a single .zip named muse-chat-transfer-<short-topic>.zip containing chat-export.md (progress summary, decisions, pending items, and the exact next step at the top, then the full transcript), manifest.md, and attachments/ with copies of every file/attachment you can include. If a .zip is not possible, attach one .md file using the same name pattern, containing everything and explicitly listing anything you could not include and why.
- Attach the file to this reply and add only a one-line confirmation naming the file. Do not ask follow-up questions.
"""
private let transferImportPrompt = "[Muse Manager Transfer] Import and read the attached complete chat export file. It contains the full previous chat, its files/attachments, decisions, progress, pending items, and the exact next step. Understand what was being worked on and how far it progressed, briefly confirm what you understood and the next step, then continue from exactly where the previous chat left off. Do not restart work that is already done."

@MainActor
final class ShellWebView: WKWebView {
  var lastMouseDownEvent: NSEvent?

  override func mouseDown(with event: NSEvent) {
    lastMouseDownEvent = event
    super.mouseDown(with: event)
  }
}

@MainActor
private final class WeakSpaceBridgeHandler: NSObject, WKScriptMessageHandler {
  weak var controller: AppController?
  init(controller: AppController) { self.controller = controller }
  func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
    guard message.name == "museSpaceBridge", let body = message.body as? [String: Any] else { return }
    controller?.handleChildSpaceBridgeMessage(body)
  }
}

@MainActor
final class WarmMuseView: NSObject, WKNavigationDelegate, WKUIDelegate, WKDownloadDelegate {
  let accountId: String
  let webView: WKWebView
  let dataStore: WKWebsiteDataStore
  var ready: Bool = false
  var hasPaintedOnce: Bool = false
  var isForeground: Bool = false
  var bgSuspended: Bool = false
  var suspendTask: Task<Void, Never>?
  var lastUsedMs: Int64 = nowMs()
  var failRetryCount: Int = 0
  /// Last validated muse.ai URL seen in this container, so a reload after
  /// idle eviction, a navigation failure, or a WebContent termination
  /// returns to the same chat instead of the home page.
  var lastKnownUrl: URL?
  /// When this view last left the foreground (0 while foreground/never
  /// backgrounded); drives the long-idle health check on switch-back.
  var backgroundedAtMs: Int64 = 0
  var restoreTask: Task<Void, Never>?
  var lastNavigationError: String?
  private var popupWindows: [NSWindow] = []
  private var pendingPopupWindows: Set<ObjectIdentifier> = []
  private var activeDownloads: [ObjectIdentifier: (id: String, url: URL)] = [:]
  weak var controller: AppController?

  init(accountId: String, account: MuseAccountRecord, frame: NSRect, controller: AppController) {
    self.accountId = accountId
    self.controller = controller
    let uuid = deterministicDataStoreUUID(for: accountId)
    let store = WKWebsiteDataStore(forIdentifier: uuid)
    if let proxyUrl = account.proxyUrl, let proxyCfg = makeProxyConfiguration(from: proxyUrl) {
      store.proxyConfigurations = [proxyCfg]
    } else {
      store.proxyConfigurations = []
    }
    self.dataStore = store

    let cfg = WKWebViewConfiguration()
    cfg.websiteDataStore = store
    cfg.preferences.javaScriptCanOpenWindowsAutomatically = true
    cfg.preferences.isElementFullscreenEnabled = true
    cfg.mediaTypesRequiringUserActionForPlayback = []
    let ucc = WKUserContentController()
    if let tz = account.timezone, !tz.isEmpty {
      ucc.addUserScript(WKUserScript(source: MuseScripts.timezoneOverrideJs(tz), injectionTime: .atDocumentStart, forMainFrameOnly: false))
    }
    ucc.addUserScript(WKUserScript(source: MuseScripts.backgroundRafInitJs, injectionTime: .atDocumentStart, forMainFrameOnly: false))
    ucc.addUserScript(WKUserScript(source: MuseScripts.backgroundSuspendInitJs, injectionTime: .atDocumentStart, forMainFrameOnly: true))
    ucc.addUserScript(WKUserScript(source: MuseScripts.netHookInitJs, injectionTime: .atDocumentStart, forMainFrameOnly: true))
    ucc.addUserScript(WKUserScript(source: MuseScripts.runtimeInitJs, injectionTime: .atDocumentStart, forMainFrameOnly: true))
    ucc.addUserScript(WKUserScript(source: MuseScripts.spaceChildFrameBridgeJs(accountId: accountId), injectionTime: .atDocumentEnd, forMainFrameOnly: false, in: .defaultClient))
    ucc.add(WeakSpaceBridgeHandler(controller: controller), contentWorld: .defaultClient, name: "museSpaceBridge")
    cfg.userContentController = ucc

    self.webView = WKWebView(frame: frame, configuration: cfg)
    super.init()
    self.webView.navigationDelegate = self
    self.webView.uiDelegate = self
    self.webView.customUserAgent = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15"
    self.webView.allowsBackForwardNavigationGestures = true
  }

  func webView(_ webView: WKWebView, didCommit navigation: WKNavigation!) {
    if webView === self.webView {
      controller?.rememberAccountUrl(accountId, webView.url)
    }
    // Reveal deferred popup window ONLY when it actually commits a real web page (never for download-only popups!)
    if webView !== self.webView,
       let win = popupWindows.first(where: { $0.contentView === webView }),
       pendingPopupWindows.remove(ObjectIdentifier(win)) != nil {
      win.makeKeyAndOrderFront(nil)
    }
  }

  func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
    if webView !== self.webView {
      if let win = popupWindows.first(where: { $0.contentView === webView }) {
        if pendingPopupWindows.remove(ObjectIdentifier(win)) != nil {
          win.makeKeyAndOrderFront(nil)
        }
        let title = (webView.title ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        if !title.isEmpty { win.title = "\(title) · Muse" }
      }
      return
    }
    let finishedUrl = (webView.url?.absoluteString ?? "").lowercased()
    if finishedUrl.isEmpty || finishedUrl == "about:blank" {
      return
    }
    ready = true
    failRetryCount = 0
    lastNavigationError = nil
    let accId = self.accountId
    controller?.noteAccountPageLoaded(accId, url: webView.url)
    controller?.emitSnapshot()
    Task { @MainActor [weak self] in
      guard let self, let ctrl = self.controller else { return }
      await ctrl.syncPluginsToView(self)
      await ctrl.probeAccountView(accId, forceQuota: false)
      // Give WebKit ~1.4s to paint its real first frame behind uiWebView, then mark hasPaintedOnce
      // so background views can safely hide (0% GPU burn in background, instant reveal on switch!)
      try? await Task.sleep(nanoseconds: 1_400_000_000)
      guard ctrl.isWarmViewCurrent(accId, view: self) else { return }
      self.hasPaintedOnce = true
      if !self.isForeground {
        ctrl.layoutWebViews()
      }
      if ctrl.accountMissingQuotaOrEmail(accId) || ctrl.isActiveAccount(accId) {
        await ctrl.probeAccountView(accId, forceQuota: ctrl.accountMissingQuotaOrEmail(accId))
      }
      if ctrl.isWarmViewCurrent(accId, view: self) && !self.isForeground {
        ctrl.scheduleBackgroundHibernate(for: self, delaySeconds: 1.5)
      }
    }
  }

  func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
    guard webView === self.webView else { return }
    handleNavigationError(error)
  }

  func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
    guard webView === self.webView else { return }
    handleNavigationError(error)
  }

  func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
    guard webView === self.webView else { return }
    ready = false
    hasPaintedOnce = false
    guard let ctrl = controller else { return }
    if isForeground || ctrl.isActiveAccount(accountId) {
      // Reload the last-known chat URL with the shared bounded retry
      // sequence; the recovery card appears only if that is exhausted.
      ctrl.scheduleAccountRestore(accountId, entry: self, reason: .processTermination, force: true)
    } else {
      ctrl.evictBrokenWarmView(accountId, view: self)
    }
  }

  /// Shown only after the bounded automatic retries are exhausted. The
  /// Reload button returns to the remembered chat URL, not the home page.
  func renderRecoveryCard(reason: String, reloadUrl: URL) {
    let escaped = reason
      .replacingOccurrences(of: "&", with: "&amp;")
      .replacingOccurrences(of: "<", with: "&lt;")
      .replacingOccurrences(of: ">", with: "&gt;")
    let target = (validatedMuseRestoreUrl(reloadUrl) ?? museHomeUrl).absoluteString
      .replacingOccurrences(of: "\\", with: "\\\\")
      .replacingOccurrences(of: "'", with: "\\'")
    let html = """
    <!doctype html><html><head><meta charset="utf-8"><style>
    body{margin:0;height:100vh;display:flex;align-items:center;justify-content:center;font-family:-apple-system,BlinkMacSystemFont,sans-serif;background:#f8fafc;color:#0f172a;}
    .card{max-width:420px;padding:24px 26px;border-radius:14px;background:#fff;border:1px solid #e2e8f0;box-shadow:0 8px 28px rgba(15,23,42,.08);text-align:center;}
    h3{margin:0 0 8px;font-size:16px;}p{margin:0 0 18px;font-size:13px;color:#475569;line-height:1.6;}
    button{background:#2563eb;color:#fff;border:0;border-radius:8px;padding:9px 18px;font-size:13px;font-weight:600;cursor:pointer;}
    button:hover{background:#1d4ed8;}
    </style></head><body><div class="card"><h3>Connection interrupted</h3><p>\(escaped)</p><button onclick="location.href='\(target)'">Reload</button></div></body></html>
    """
    webView.loadHTMLString(html, baseURL: nil)
  }

  private func handleNavigationError(_ error: Error) {
    let nsErr = error as NSError
    if nsErr.domain == NSURLErrorDomain && nsErr.code == NSURLErrorCancelled { return }
    ready = false
    hasPaintedOnce = false
    lastNavigationError = nsErr.localizedDescription
    guard let ctrl = controller else { return }
    // The failing URL is the page the user was headed to; remember it so
    // retries (and the recovery card) return there instead of home.
    if let failing = nsErr.userInfo[NSURLErrorFailingURLErrorKey] as? URL {
      ctrl.rememberAccountUrl(accountId, failing)
    }
    if isForeground || ctrl.isActiveAccount(accountId) {
      if ctrl.isAccountRestoreInProgress(accountId) {
        // The running restore sequence owns retries/backoff and will
        // re-check health; do not start a competing reload loop.
        return
      }
      ctrl.scheduleAccountRestore(
        accountId, entry: self, reason: .navigationFailure,
        initialError: nsErr.localizedDescription, force: true
      )
    } else {
      ctrl.evictBrokenWarmView(accountId, view: self)
    }
  }

  func webView(
    _ webView: WKWebView,
    requestMediaCapturePermissionFor origin: WKSecurityOrigin,
    initiatedByFrame frame: WKFrameInfo,
    type: WKMediaCaptureType,
    decisionHandler: @escaping @MainActor (WKPermissionDecision) -> Void
  ) {
    let host = origin.host.lowercased()
    if host == "muse.ai" || host.hasSuffix(".muse.ai") || host == "meta.com" || host.hasSuffix(".meta.com") {
      decisionHandler(.grant)
    } else {
      decisionHandler(.prompt)
    }
  }

  func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for navigationAction: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
    let url = navigationAction.request.url
    let urlStr = url?.absoluteString ?? ""
    let host = (url?.host ?? "").lowercased()
    let scheme = (url?.scheme ?? "").lowercased()
    let hasExplicitPopupFeatures = windowFeatures.width != nil || windowFeatures.height != nil
    let isOAuthFlowUrl = urlStr.range(
      of: #"(?i)(/oauth|/authorize|/auth/|/login|/signin|/connect|[?&](client_id|redirect_uri|response_type|oauth_token|scope)=)"#,
      options: .regularExpression
    ) != nil
    let matchesDomain: (String) -> Bool = { domain in
      host == domain || host.hasSuffix(".\(domain)")
    }
    let oauthDomains = [
      "muse.ai", "meta.com", "facebook.com",
      "google.com", "googleapis.com", "googleusercontent.com",
      "apple.com", "icloud.com",
      "microsoft.com", "microsoftonline.com", "live.com", "onedrive.com", "sharepoint.com",
      "dropbox.com", "box.com", "notion.so", "notion.com",
      "github.com", "gitlab.com", "slack.com", "atlassian.com",
      "linear.app", "figma.com", "zoom.us", "discord.com",
      "x.com", "twitter.com", "spotify.com", "airtable.com",
      "calendly.com", "hubspot.com", "salesforce.com", "stripe.com"
    ]
    let isSafePopupScheme = url == nil || urlStr == "about:blank" || scheme == "https" || scheme == "http"
    let isMuseOrAuth = isSafePopupScheme && (
      url == nil
      || urlStr == "about:blank"
      || hasExplicitPopupFeatures
      || isOAuthFlowUrl
      || oauthDomains.contains(where: matchesDomain)
    )

    if !isMuseOrAuth, let externalUrl = url {
      if isSafeExternalHttpUrl(externalUrl) {
        NSWorkspace.shared.open(externalUrl)
      }
      return nil
    }
    guard isSafePopupScheme else { return nil }

    // Open Muse cloud browser / OAuth / cloud-drive connector / sub-window in a real isolated popup window
    // sharing this account's WKWebsiteDataStore, proxy, and window.opener / postMessage channel.
    configuration.mediaTypesRequiringUserActionForPlayback = []
    configuration.preferences.isElementFullscreenEnabled = true
    configuration.preferences.javaScriptCanOpenWindowsAutomatically = true
    let w = max(520, CGFloat(windowFeatures.width?.doubleValue ?? 960))
    let h = max(480, CGFloat(windowFeatures.height?.doubleValue ?? 720))
    let popWin = NSWindow(
      contentRect: NSRect(x: 0, y: 0, width: w, height: h),
      styleMask: [.titled, .closable, .miniaturizable, .resizable],
      backing: .buffered,
      defer: false
    )
    popWin.title = "Muse · Authorization / Standalone Window"
    popWin.center()
    popWin.isReleasedWhenClosed = false
    let popWv = WKWebView(frame: popWin.contentView?.bounds ?? NSRect(x: 0, y: 0, width: w, height: h), configuration: configuration)
    popWv.autoresizingMask = [.width, .height]
    popWv.customUserAgent = webView.customUserAgent
    popWv.navigationDelegate = self
    popWv.uiDelegate = self
    popWin.contentView = popWv
    popupWindows.removeAll { !$0.isVisible && !pendingPopupWindows.contains(ObjectIdentifier($0)) }
    popupWindows.append(popWin)

    // Explicit JS popups (e.g. Google Drive / OneDrive / Dropbox OAuth window.open with width/height or OAuth URL)
    // reveal immediately so connectors never think popups are blocked or stall on about:blank redirect chains.
    // Plain target="_blank" links stay hidden until didCommit so file downloads never flash a blank white window.
    if hasExplicitPopupFeatures || isOAuthFlowUrl {
      popWin.makeKeyAndOrderFront(nil)
      NSApp.activate(ignoringOtherApps: true)
    } else {
      pendingPopupWindows.insert(ObjectIdentifier(popWin))
      if url == nil || urlStr == "about:blank" {
        Task { @MainActor [weak self, weak popWin, weak popWv] in
          try? await Task.sleep(nanoseconds: 450_000_000)
          guard let self, let popWin, let popWv else { return }
          if self.pendingPopupWindows.contains(ObjectIdentifier(popWin)) {
            let cur = popWv.url?.absoluteString ?? ""
            if !cur.isEmpty && cur != "about:blank" {
              self.pendingPopupWindows.remove(ObjectIdentifier(popWin))
              popWin.makeKeyAndOrderFront(nil)
            }
          }
        }
      }
    }
    return popWv
  }

  private func closeDownloadOnlyPopupIfNeeded(_ webView: WKWebView) {
    guard webView !== self.webView,
          let win = popupWindows.first(where: { $0.contentView === webView }) else { return }
    let key = ObjectIdentifier(win)
    if pendingPopupWindows.remove(key) != nil || (webView.url?.absoluteString ?? "").isEmpty || webView.url?.absoluteString == "about:blank" {
      win.orderOut(nil)
      win.close()
      popupWindows.removeAll { $0 === win }
    }
  }

  func webViewDidClose(_ webView: WKWebView) {
    if let win = popupWindows.first(where: { $0.contentView === webView }) {
      pendingPopupWindows.remove(ObjectIdentifier(win))
      win.close()
      popupWindows.removeAll { $0 === win }
    }
  }

  // MARK: - Native File Upload Picker (<input type="file">)

  func webView(
    _ webView: WKWebView,
    runOpenPanelWith parameters: WKOpenPanelParameters,
    initiatedByFrame frame: WKFrameInfo,
    completionHandler: @escaping @MainActor ([URL]?) -> Void
  ) {
    let panel = NSOpenPanel()
    panel.canChooseFiles = true
    panel.canChooseDirectories = parameters.allowsDirectories
    panel.allowsMultipleSelection = parameters.allowsMultipleSelection
    panel.resolvesAliases = true

    let finish: @MainActor (NSApplication.ModalResponse) -> Void = { [weak webView] resp in
      let urls = resp == .OK ? panel.urls : nil
      completionHandler(urls)
      guard let webView else { return }
      if let win = webView.window {
        win.makeKeyAndOrderFront(nil)
        win.makeFirstResponder(webView)
      }
      if urls != nil {
        Task { @MainActor [weak webView] in
          try? await Task.sleep(nanoseconds: 120_000_000)
          guard let webView else { return }
          webView.needsLayout = true
          webView.needsDisplay = true
          _ = try? await webView.evaluateJavaScript(MuseScripts.foregroundResumeReflowJs)
        }
      }
    }

    if let win = webView.window ?? controller?.mainWindow {
      panel.beginSheetModal(for: win) { resp in
        Task { @MainActor in finish(resp) }
      }
    } else {
      panel.begin { resp in
        Task { @MainActor in finish(resp) }
      }
    }
  }

  // MARK: - Native File / Media / Image Downloads (Saves to ~/Downloads)

  func webView(
    _ webView: WKWebView,
    decidePolicyFor navigationAction: WKNavigationAction,
    decisionHandler: @escaping @MainActor (WKNavigationActionPolicy) -> Void
  ) {
    if navigationAction.shouldPerformDownload {
      decisionHandler(.download)
      return
    }
    decisionHandler(.allow)
  }

  func webView(
    _ webView: WKWebView,
    decidePolicyFor navigationResponse: WKNavigationResponse,
    decisionHandler: @escaping @MainActor (WKNavigationResponsePolicy) -> Void
  ) {
    if let http = navigationResponse.response as? HTTPURLResponse,
       let cd = http.value(forHTTPHeaderField: "Content-Disposition")?.lowercased(),
       cd.contains("attachment") {
      decisionHandler(.download)
      return
    }
    if !navigationResponse.canShowMIMEType {
      decisionHandler(.download)
      return
    }
    decisionHandler(.allow)
  }

  func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) {
    download.delegate = self
    closeDownloadOnlyPopupIfNeeded(webView)
  }

  func webView(_ webView: WKWebView, navigationResponse: WKNavigationResponse, didBecome download: WKDownload) {
    download.delegate = self
    closeDownloadOnlyPopupIfNeeded(webView)
  }

  private func uniqueDownloadsDestination(suggestedFilename: String) -> URL {
    let downloadsDir = controller?.effectiveDownloadsDir()
      ?? FileManager.default.urls(for: .downloadsDirectory, in: .userDomainMask).first
      ?? FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Downloads", isDirectory: true)
    try? FileManager.default.createDirectory(at: downloadsDir, withIntermediateDirectories: true)

    let raw = URL(fileURLWithPath: suggestedFilename.trimmingCharacters(in: .whitespacesAndNewlines)).lastPathComponent
    var cleaned = raw
      .replacingOccurrences(of: "/", with: "_")
      .replacingOccurrences(of: "\\", with: "_")
      .replacingOccurrences(of: ":", with: "_")
      .replacingOccurrences(of: "\0", with: "")
    while cleaned.hasPrefix(".") { cleaned.removeFirst() }
    cleaned = cleaned.trimmingCharacters(in: .whitespacesAndNewlines)
    let safeName = (cleaned.isEmpty || cleaned == "." || cleaned == "..") ? "muse-file-\(nowMs())" : cleaned

    var candidate = downloadsDir.appendingPathComponent(safeName)
    if !FileManager.default.fileExists(atPath: candidate.path) {
      return candidate
    }
    let ext = candidate.pathExtension
    let base = ext.isEmpty ? safeName : String(safeName.dropLast(ext.count + 1))
    var n = 1
    while FileManager.default.fileExists(atPath: candidate.path) && n < 999 {
      let nextName = ext.isEmpty ? "\(base) (\(n))" : "\(base) (\(n)).\(ext)"
      candidate = downloadsDir.appendingPathComponent(nextName)
      n += 1
    }
    if FileManager.default.fileExists(atPath: candidate.path) {
      let tsName = ext.isEmpty ? "\(base)-\(nowMs())" : "\(base)-\(nowMs()).\(ext)"
      candidate = downloadsDir.appendingPathComponent(tsName)
    }
    return candidate
  }

  func download(
    _ download: WKDownload,
    decideDestinationUsing response: URLResponse,
    suggestedFilename: String,
    completionHandler: @escaping @MainActor (URL?) -> Void
  ) {
    let dest = uniqueDownloadsDestination(suggestedFilename: suggestedFilename)
    let dlId = UUID().uuidString.lowercased()
    activeDownloads[ObjectIdentifier(download)] = (id: dlId, url: dest)
    let expected = max(response.expectedContentLength, download.progress.totalUnitCount)
    controller?.registerDownload(
      id: dlId,
      download: download,
      filename: dest.lastPathComponent,
      path: dest.path,
      totalBytes: expected > 0 ? expected : 0
    )
    completionHandler(dest)
  }

  func downloadDidFinish(_ download: WKDownload) {
    let key = ObjectIdentifier(download)
    guard let info = activeDownloads.removeValue(forKey: key) else { return }
    controller?.completeDownload(id: info.id, url: info.url)
  }

  func download(_ download: WKDownload, didFailWithError error: Error, resumeData: Data?) {
    let key = ObjectIdentifier(download)
    guard let info = activeDownloads.removeValue(forKey: key) else {
      controller?.handleDownloadFailed(message: error.localizedDescription)
      return
    }
    controller?.failDownload(id: info.id, message: error.localizedDescription)
  }
}

@MainActor
private final class MobileMirrorView: NSObject, WKNavigationDelegate {
  let accountId: String
  let webView: WKWebView
  var ready: Bool = false
  var lastUsedMs: Int64 = nowMs()
  var openedSpacesOnce: Bool = false

  init(accountId: String, account: MuseAccountRecord, frame: NSRect) {
    self.accountId = accountId
    let uuid = deterministicDataStoreUUID(for: accountId)
    let store = WKWebsiteDataStore(forIdentifier: uuid)
    if let proxyUrl = account.proxyUrl, let proxyCfg = makeProxyConfiguration(from: proxyUrl) {
      store.proxyConfigurations = [proxyCfg]
    } else {
      store.proxyConfigurations = []
    }
    let cfg = WKWebViewConfiguration()
    cfg.websiteDataStore = store
    cfg.preferences.javaScriptCanOpenWindowsAutomatically = true
    cfg.mediaTypesRequiringUserActionForPlayback = []
    let ucc = WKUserContentController()
    if let tz = account.timezone, !tz.isEmpty {
      ucc.addUserScript(WKUserScript(source: MuseScripts.timezoneOverrideJs(tz), injectionTime: .atDocumentStart, forMainFrameOnly: false))
    }
    ucc.addUserScript(WKUserScript(source: MuseScripts.backgroundRafInitJs, injectionTime: .atDocumentStart, forMainFrameOnly: false))
    // Inject into isolated .defaultClient world so CSP/sandbox on Muse Space iframes NEVER blocks tap/scroll handlers!
    ucc.addUserScript(WKUserScript(source: MuseScripts.mobileMirrorChildFrameJs, injectionTime: .atDocumentStart, forMainFrameOnly: false, in: .defaultClient))
    cfg.userContentController = ucc

    self.webView = WKWebView(frame: frame, configuration: cfg)
    super.init()
    self.webView.navigationDelegate = self
    self.webView.customUserAgent = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.15.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1"
    self.webView.load(URLRequest(url: URL(string: "https://muse.ai/")!))
  }

  func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
    ready = true
  }
}

/// Snapshot of the latest chat Transfer job, reported to the mobile relay
/// via relay.transferStatus. Status is "running", "succeeded", or "failed";
/// the absence of a job is reported as "idle".
private struct TransferJobState {
  var id: String
  var status: String
  var message: String
  var sourceAccountId: String?
  var targetAccountId: String?
  var targetAlias: String?
  var exportPath: String?
  var exportFilename: String?
  var startedAtMs: Int64
  var updatedAtMs: Int64
  var finishedAtMs: Int64?
}

@MainActor
final class AppController: NSObject, NSApplicationDelegate, NSWindowDelegate, WKScriptMessageHandlerWithReply, WKNavigationDelegate, WKUIDelegate, UNUserNotificationCenterDelegate {
  /// Background/idle duration after which a warm view gets a wake +
  /// health check on return (matches the idle-eviction threshold).
  static let idleRestoreThresholdMs: Int64 = 4 * 60 * 1000
  /// Bounded reload attempts per restore sequence, with backoff before
  /// each attempt. A healthy page is never reloaded.
  static let restoreMaxReloads = 3
  static let restoreBackoffSeconds: [Double] = [2, 5, 12]
  static let restoreCooldownMs: Int64 = 30 * 1000
  /// Foreground watchdog grace: the exact error-boundary page must still
  /// be showing this long after first detection (the fast watchdog
  /// probes every 1s, so at least two sightings) before it reloads.
  /// Switch-back detection is immediate instead.
  static let errorBoundaryGraceMs: Int64 = 800
  /// How long a working / needs-auth flag may veto recovery of the exact
  /// error-boundary page. That page has no composer and no chat, so the
  /// flag is necessarily stale (leftover aria-busy shell, stop button,
  /// approval helper, or a stuck native bot-state) and must not block
  /// recovery forever. The probe already clears these flags on the exact
  /// page; this is the native backstop.
  static let errorBoundaryStuckWorkingMs: Int64 = 2_500
  /// Same backstop for native busy flags (Transfer / Skills / Network /
  /// group turn / sync).
  static let errorBoundaryStuckBusyMs: Int64 = 10_000
  /// Cooldown after an exhausted error-boundary sequence; the attempt
  /// budget resets when it expires (matches Windows/Android).
  static let errorBoundaryExhaustedCooldownMs: Int64 = 90_000
  /// Consecutive unanswered watchdog probes before bounded recovery.
  static let errorBoundaryProbeFailureLimit = 3

  private var window: NSWindow!
  var mainWindow: NSWindow? { window }
  private var containerView: NSView!
  private var uiWebView: ShellWebView!
  private var hudToast = NativeHudToastView(frame: .zero)
  private var statusItem: NSStatusItem?

  private let userDataDir: URL
  private let storeUrl: URL
  private let skillsDir: URL
  private var store: MuseStoreFile
  private let usageTracker: UsageTracker
  private let museCodeProxy = MuseCodeProxyServer()
  private let mcpGateway = McpGatewayServer()
  private var globalQuickSendHotKeyRef: EventHotKeyRef?
  private var globalHotKeyHandlerRef: EventHandlerRef?

  private var activeSection: String = "accounts"
  private var activeAccountId: String?
  private var activeGroupId: String?
  private var modalOpen: Bool = false
  private var sidebarCollapsed: Bool = false
  private var measuredSidebarWidth: CGFloat? = nil
  private var railHoverExpanded: Bool = false
  private var lastRailCollapsePingAt: TimeInterval = 0
  private var relayMediaDataUrlCache: [String: String] = [:]
  private var miniMode: Bool = false
  private var preMiniFrame: NSRect?
  private var splitSecondaryAccountId: String? = nil
  private var splitRatio: CGFloat = 0.5
  private var notice: String?
  private var updateState: UpdateState = UpdateState.initial(
    currentVersion: (Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String) ?? "1.1.0"
  )

  private var warmPool: [String: WarmMuseView] = [:]
  private var accountErrors: [String: String] = [:]
  /// In-memory last-known muse.ai URL per account. Survives idle eviction
  /// of the WKWebView within the session so a cold return reopens the same
  /// chat; deliberately not persisted (a fresh launch starts at home).
  private var lastKnownAccountUrls: [String: URL] = [:]
  private var restoreInProgressIds: Set<String> = []
  private var restoreGeneration: [String: Int] = [:]
  private var restoreCooldownUntilMs: [String: Int64] = [:]
  /// Foreground watchdog episode state for the exact error-boundary page:
  /// first sighting (grace clock) and exhausted-sequence cooldown.
  private var errorBoundaryFirstSeenMs: [String: Int64] = [:]
  private var errorBoundaryExhaustedUntilMs: [String: Int64] = [:]
  private var errorBoundaryProbeFailures: [String: Int] = [:]
  private var appBackgroundedAtMs: Int64 = 0
  private var accountBotStates: [String: String] = [:]
  private var syncingAccountIds: Set<String> = []
  private var typedEmailHints: [String: String] = [:]
  private var busyMembers: Set<String> = []
  private var inFlightGroupCounts: [String: Int] = [:]
  private var activeMemberTurns: Set<String> = []
  private var groupRunGen: [String: Int] = [:]
  private var activeGroupTasks: [String: [UUID: Task<Void, Never>]] = [:]
  private var cooldownUntilMs: [String: Int64] = [:]
  private var videoCooldownUntilMs: [String: Int64] = [:]
  private var messageTurnGen: [String: Int] = [:]
  private var accountAutoApproveCounts: [String: Int] = [:]
  private var accountVideoLimitHits: Set<String> = []
  private var lastAssignedMs: [String: Int64] = [:]
  private var stickyChannelAccount: [String: MemberKey] = [:]
  private var groupContextSynced: [String: String] = [:]

  private var probeTimer: Timer?
  private var errorWatchdogTimer: Timer?
  private var probeIdleTickCount: Int = 0
  private var silentSyncTimer: Timer?
  private var updateCheckTimer: Timer?
  private var relayVaultTimer: Timer?
  private var downloadProgressTimer: Timer?
  private var relayVaultStatus: RelayVaultStatus = RelayVaultStatus.empty()
  private var relayVaultCooldowns: [String: Int64] = [:]
  private var relayVaultLatchedAccounts: Set<String> = []
  private var dispatchedEmergencyFiles: [String] = []
  private var relayVaultInFlight: Bool = false
  private var transferInProgress: Bool = false
  private var skillAttachInProgress: Bool = false
  /// Latest Transfer job (desktop- or mobile-relay-initiated), kept after
  /// it finishes so relay.transferStatus can report the final result to a
  /// phone that reconnects or reloads mid-transfer. In-memory only.
  private var transferJob: TransferJobState? = nil
  /// Muse Network engine guards: one run loop and one planning job per
  /// project, plus the accounts a network dispatch is currently driving
  /// (Transfer/Skills attach refuse those accounts).
  private var networkRunningProjects: Set<String> = []
  private var networkPlanningProjects: Set<String> = []
  private var networkActiveAccounts: Set<String> = []
  private var relayVaultLastScanMs: Int64 = 0
  private var downloadItems: [DownloadItemRecord] = []
  private var liveDownloads: [String: WKDownload] = [:]
  private var relayService: RelayService?
  private var relayState: RelayState = RelayState.idle()
  private var relayActiveUntilMs: [String: Int64] = [:]
  private var relayCleanupTask: Task<Void, Never>?
  private var childSpaceFrames: [String: [String: [String: Any]]] = [:]
  private var lastOpenedSpaceKey: [String: String] = [:]
  private var mobileMirrorWindow: NSWindow?
  private var mobileMirrorContainer: NSView?
  private var mobileMirrorPool: [String: MobileMirrorView] = [:]
  private var activeMobileMirrorAccountId: String?
  private var metaEmailProbedAtMs: [String: Int64] = [:]
  private var metaEmailProbeInflight: Set<String> = []
  private var coldSyncInflight: Bool = false
  private var prewarmInflight: Bool = false
  private var warmupInflight: Bool = false
  private var mouseDownMonitor: Any?
  private var lastWindowMouseDown: NSEvent?
  private var isQuitting = false

  override init() {
    let appSupport = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first!
    self.userDataDir = appSupport.appendingPathComponent("MuseSwitcher", isDirectory: true)
    self.storeUrl = userDataDir.appendingPathComponent("muse-switcher-store.json")
    self.skillsDir = userDataDir.appendingPathComponent("skills", isDirectory: true)
    try? FileManager.default.createDirectory(at: skillsDir, withIntermediateDirectories: true)
    self.store = StorePersistence.load(from: storeUrl)
    self.usageTracker = UsageTracker(userDataDir: userDataDir)
    super.init()

    if let last = store.lastActiveAccountId, store.accounts.contains(where: { $0.id == last }) {
      self.activeAccountId = last
    } else {
      self.activeAccountId = store.accounts.first?.id
    }
    self.activeGroupId = store.groupChats.first?.id
    // Muse Network: a run cannot survive an app restart. Park interrupted
    // runs as paused and reset in-flight tasks to pending so Resume
    // re-dispatches them honestly instead of faking completion.
    var networkRecovered = false
    for i in store.networkProjects.indices where store.networkProjects[i].status == "running" {
      store.networkProjects[i].status = "paused"
      for j in store.networkProjects[i].tasks.indices
      where store.networkProjects[i].tasks[j].status == "running" {
        store.networkProjects[i].tasks[j].status = "pending"
        store.networkProjects[i].tasks[j].error = ""
      }
      store.networkProjects[i].activityLog.append(NetworkActivityEntry(
        atMs: nowMs(),
        message: "Run interrupted by an app restart; it is paused. Resume to continue — in-flight tasks were reset to pending."
      ))
      networkRecovered = true
    }
    if networkRecovered {
      StorePersistence.saveAtomic(store, to: storeUrl)
    }
  }

  func applicationDidFinishLaunching(_ notification: Notification) {
    setupMainMenu()
    setupTray()
    setupNotifications()
    setupMainWindow()
    startTimers()
    setupRelayService()
    setupMuseCodeProxy()

    if let accId = activeAccountId {
      Task { @MainActor in
        _ = try? await ensureAccountView(accId, foreground: true)
        layoutWebViews()
      }
    }

    // Startup: refresh cookie expiry immediately; give the foreground account 4s of full network/CPU priority
    // before gently prewarming eligible peers and syncing any remaining missing cold metadata.
    Task { @MainActor [weak self] in
      guard let self else { return }
      await self.refreshAllCookieExpiries()
      try? await Task.sleep(nanoseconds: 4_000_000_000)
      guard !self.isQuitting else { return }
      await self.prewarmEligibleColdAccounts()
      try? await Task.sleep(nanoseconds: 5_000_000_000)
      guard !self.isQuitting else { return }
      await self.syncMissingColdAccounts()
    }

    if store.settings.autoCheckUpdates {
      Task { @MainActor [weak self] in
        try? await Task.sleep(nanoseconds: 3_500_000_000)
        guard let self, !self.isQuitting else { return }
        await self.performUpdateCheck(silent: true)
      }
    }

    if store.settings.autoWarmupOnStart {
      Task { @MainActor [weak self] in
        try? await Task.sleep(nanoseconds: 4_500_000_000)
        guard let self, !self.isQuitting, self.store.settings.autoWarmupOnStart else { return }
        _ = await self.warmupAccountContainers(requestedIds: nil)
      }
    }
  }

  func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool {
    !store.settings.minimizeToTray
  }

  func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool) -> Bool {
    if !flag { window.makeKeyAndOrderFront(nil) }
    return true
  }

  func applicationWillResignActive(_ notification: Notification) {
    noteAppBackgrounded()
  }

  func applicationDidBecomeActive(_ notification: Notification) {
    checkAppForegroundRestore()
  }

  func windowDidMiniaturize(_ notification: Notification) {
    noteAppBackgrounded()
  }

  func windowDidDeminiaturize(_ notification: Notification) {
    checkAppForegroundRestore()
  }

  private func noteAppBackgrounded() {
    if appBackgroundedAtMs == 0 { appBackgroundedAtMs = nowMs() }
    if let id = activeAccountId, let entry = warmPool[id] {
      rememberAccountUrl(id, entry.webView.url)
    }
  }

  /// Returning to the app after a long absence can leave the foreground
  /// page on a dead connection even though it was never switched away;
  /// run the same wake + health check used for account switch-back.
  private func checkAppForegroundRestore() {
    let since = appBackgroundedAtMs
    appBackgroundedAtMs = 0
    guard since > 0,
          let id = activeAccountId, let entry = warmPool[id], entry.isForeground else { return }
    if nowMs() - since >= Self.idleRestoreThresholdMs {
      verifyForegroundHealth(id, entry: entry, wasSuspended: entry.bgSuspended, backgroundedAtMs: since, forceIdleCheck: true)
    } else {
      // Short absence: no full restore check, but the exact
      // error-boundary page is still recovered on return.
      verifyForegroundHealth(id, entry: entry, wasSuspended: entry.bgSuspended, backgroundedAtMs: since)
    }
  }

  func applicationWillTerminate(_ notification: Notification) {
    isQuitting = true
    probeTimer?.invalidate()
    errorWatchdogTimer?.invalidate()
    silentSyncTimer?.invalidate()
    updateCheckTimer?.invalidate()
    relayVaultTimer?.invalidate()
    downloadProgressTimer?.invalidate()
    relayService?.stop()
    museCodeProxy.stop()
    mcpGateway.stop()
    if let hk = globalQuickSendHotKeyRef {
      UnregisterEventHotKey(hk)
      globalQuickSendHotKeyRef = nil
    }
    if let hr = globalHotKeyHandlerRef {
      RemoveEventHandler(hr)
      globalHotKeyHandlerRef = nil
    }
    if let mon = mouseDownMonitor {
      NSEvent.removeMonitor(mon)
      mouseDownMonitor = nil
    }
  }

  func windowShouldClose(_ sender: NSWindow) -> Bool {
    if !isQuitting && store.settings.minimizeToTray {
      window.orderOut(nil)
      return false
    }
    return true
  }

  func windowDidResize(_ notification: Notification) {
    positionTrafficLights()
    layoutWebViews()
  }

  func windowDidEndLiveResize(_ notification: Notification) {
    positionTrafficLights()
  }

  // MARK: - WKUIDelegate (Native macOS confirm / alert dialogs for UI WebView)

  func webView(
    _ webView: WKWebView,
    runJavaScriptAlertPanelWithMessage message: String,
    initiatedByFrame frame: WKFrameInfo,
    completionHandler: @escaping @MainActor () -> Void
  ) {
    let alert = NSAlert()
    alert.messageText = "Muse Manager"
    alert.informativeText = message
    alert.alertStyle = .informational
    alert.addButton(withTitle: "OK")
    if let win = window {
      alert.beginSheetModal(for: win) { _ in completionHandler() }
    } else {
      alert.runModal()
      completionHandler()
    }
  }

  func webView(
    _ webView: WKWebView,
    runJavaScriptConfirmPanelWithMessage message: String,
    initiatedByFrame frame: WKFrameInfo,
    completionHandler: @escaping @MainActor (Bool) -> Void
  ) {
    let alert = NSAlert()
    alert.messageText = "Please confirm"
    alert.informativeText = message
    alert.alertStyle = .warning
    alert.addButton(withTitle: "OK")
    alert.addButton(withTitle: "Cancel")
    if let win = window {
      alert.beginSheetModal(for: win) { resp in
        completionHandler(resp == .alertFirstButtonReturn)
      }
    } else {
      let resp = alert.runModal()
      completionHandler(resp == .alertFirstButtonReturn)
    }
  }

  private func positionTrafficLights() {
    let buttons: [NSWindow.ButtonType] = [.closeButton, .miniaturizeButton, .zoomButton]
    let xs: [CGFloat] = [16, 36, 56]
    for (idx, kind) in buttons.enumerated() {
      guard let btn = window?.standardWindowButton(kind) else { continue }
      var f = btn.frame
      f.origin.x = xs[idx]
      f.origin.y = 1
      btn.setFrameOrigin(f.origin)
    }
  }

  // MARK: - Window, Menu & Tray

  private func setupMainMenu() {
    let mainMenu = NSMenu()

    let appMenuItem = NSMenuItem()
    let appMenu = NSMenu(title: "Muse Manager")
    appMenu.addItem(withTitle: "About Muse Manager", action: #selector(NSApplication.orderFrontStandardAboutPanel(_:)), keyEquivalent: "")
    let checkUpdItem = NSMenuItem(title: "Check for Updates…", action: #selector(handleMenuCheckUpdates), keyEquivalent: "")
    checkUpdItem.target = self
    appMenu.addItem(checkUpdItem)
    appMenu.addItem(.separator())
    appMenu.addItem(withTitle: "Hide Muse Manager", action: #selector(NSApplication.hide(_:)), keyEquivalent: "h")
    appMenu.addItem(.separator())
    let quitItem = NSMenuItem(title: "Quit Muse Manager", action: #selector(quitApp), keyEquivalent: "q")
    quitItem.target = self
    appMenu.addItem(quitItem)
    appMenuItem.submenu = appMenu
    mainMenu.addItem(appMenuItem)

    let editMenuItem = NSMenuItem()
    let editMenu = NSMenu(title: "Edit")
    editMenu.addItem(withTitle: "Undo", action: Selector(("undo:")), keyEquivalent: "z")
    editMenu.addItem(withTitle: "Redo", action: Selector(("redo:")), keyEquivalent: "Z")
    editMenu.addItem(.separator())
    editMenu.addItem(withTitle: "Cut", action: #selector(NSText.cut(_:)), keyEquivalent: "x")
    editMenu.addItem(withTitle: "Copy", action: #selector(NSText.copy(_:)), keyEquivalent: "c")
    editMenu.addItem(withTitle: "Paste", action: #selector(NSText.paste(_:)), keyEquivalent: "v")
    editMenu.addItem(withTitle: "Select All", action: #selector(NSText.selectAll(_:)), keyEquivalent: "a")
    editMenuItem.submenu = editMenu
    mainMenu.addItem(editMenuItem)

    let switchMenuItem = NSMenuItem()
    let switchMenu = NSMenu(title: "Accounts")
    for idx in 1...10 {
      let key = idx == 10 ? "0" : "\(idx)"
      let item = NSMenuItem(title: "Switch to Account \(idx)", action: #selector(handleShortcutSwitch(_:)), keyEquivalent: key)
      item.tag = idx
      item.target = self
      switchMenu.addItem(item)
    }
    for idx in 11...20 {
      let key = idx == 20 ? "0" : "\(idx - 10)"
      let item = NSMenuItem(title: "Switch to Account \(idx)", action: #selector(handleShortcutSwitch(_:)), keyEquivalent: key)
      item.keyEquivalentModifierMask = [.command, .option]
      item.tag = idx
      item.target = self
      switchMenu.addItem(item)
    }
    switchMenu.addItem(.separator())
    let prevItem = NSMenuItem(title: "Previous Account", action: #selector(handleShortcutPrev), keyEquivalent: "[")
    prevItem.target = self
    switchMenu.addItem(prevItem)
    let nextItem = NSMenuItem(title: "Next Account", action: #selector(handleShortcutNext), keyEquivalent: "]")
    nextItem.target = self
    switchMenu.addItem(nextItem)
    switchMenuItem.submenu = switchMenu
    mainMenu.addItem(switchMenuItem)

    NSApp.mainMenu = mainMenu
  }

  @objc private func quitApp() {
    isQuitting = true
    NSApp.terminate(nil)
  }

  @objc private func handleMenuCheckUpdates() {
    Task { @MainActor in
      await performUpdateCheck(silent: false)
    }
  }

  private func currentAppVersion() -> String {
    (Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String) ?? "1.1.0"
  }

  @discardableResult
  func performUpdateCheck(silent: Bool) async -> ManagerSnapshot {
    if updateState.status == "downloading" || updateState.status == "installing" {
      return makeSnapshot()
    }
    let ver = currentAppVersion()
    updateState.status = "checking"
    updateState.currentVersion = ver
    updateState.message = "Checking GitHub for the latest version…"
    emitSnapshot()

    let res = await fetchLatestGithubRelease(currentVersion: ver)
    updateState = res
    if !silent {
      if res.hasUpdate {
        notice = "New version v\(res.latestVersion ?? "") available; click “Update” at the top to install automatically"
      } else if res.status == "up_to_date" {
        notice = "Already on the latest version v\(ver)"
      } else if let msg = res.message {
        notice = msg
      }
    }
    let snap = makeSnapshot()
    emitSnapshot(snap)
    return snap
  }

  func performAutoInstallUpdate() async throws -> ManagerSnapshot {
    guard updateState.hasUpdate, let dlUrl = updateState.downloadUrl, !dlUrl.isEmpty else {
      throw AppError("No new version is available for automatic installation; check for updates first")
    }
    guard updateState.status != "downloading" && updateState.status != "installing" else {
      return makeSnapshot()
    }

    let ver = currentAppVersion()
    let expectedSize = updateState.assetSize
    let expectedSha = updateState.assetSha256
    updateState.status = "downloading"
    updateState.progress = 0.02
    updateState.message = "Preparing to download the update package…"
    emitSnapshot()

    do {
      let prepared = try await downloadAndPrepareAutoUpdate(
        downloadUrl: dlUrl,
        expectedSize: expectedSize,
        expectedSha256: expectedSha,
        currentVersion: ver
      ) { [weak self] status, progress, msg in
        Task { @MainActor [weak self] in
          guard let self else { return }
          self.updateState.status = status
          self.updateState.progress = progress
          self.updateState.message = msg
          self.emitSnapshot()
        }
      }

      updateState.status = "installing"
      updateState.progress = 1.0
      updateState.message = "Replacing with the new version and restarting automatically…"
      notice = "Updating to v\(updateState.latestVersion ?? ""); the app will restart automatically…"
      let snap = makeSnapshot()
      emitSnapshot(snap)

      try spawnSwapAndRelaunchHelper(scriptArgs: prepared.scriptArgs)
      DispatchQueue.main.asyncAfter(deadline: .now() + 0.45) { [weak self] in
        self?.quitApp()
      }
      return snap
    } catch {
      updateState.status = "error"
      updateState.progress = 0
      updateState.message = error.localizedDescription
      emitSnapshot()
      throw error
    }
  }

  @objc private func handleShortcutSwitch(_ sender: NSMenuItem) {
    let idx = sender.tag - 1
    guard idx >= 0 && idx < store.accounts.count else { return }
    let accId = store.accounts[idx].id
    Task { @MainActor in _ = try? await selectAccount(accId) }
  }

  @objc private func handleShortcutPrev() { switchByOffset(-1) }
  @objc private func handleShortcutNext() { switchByOffset(1) }

  private func switchByOffset(_ delta: Int) {
    guard !store.accounts.isEmpty else { return }
    let cur = store.accounts.firstIndex(where: { $0.id == activeAccountId }) ?? 0
    let next = (cur + delta + store.accounts.count) % store.accounts.count
    let accId = store.accounts[next].id
    Task { @MainActor in _ = try? await selectAccount(accId) }
  }

  private func makeVectorTrayIcon() -> NSImage {
    // Supplied Muse Manager logo mark, shipped as a template image
    // (icons/trayTemplate.png + @2x, copied into Resources by build-app.sh).
    if let img = NSImage(named: "trayTemplate") {
      img.isTemplate = true
      img.size = NSSize(width: 18, height: 18)
      return img
    }
    let size = NSSize(width: 18, height: 18)
    let img = NSImage(size: size, flipped: false) { rect in
      guard let ctx = NSGraphicsContext.current?.cgContext else { return false }
      ctx.setAllowsAntialiasing(true)
      ctx.setShouldAntialias(true)

      // Option A: Stacked multi-account card silhouette with the official Muse cursive 'm' cut out of the front card.
      // 1) Back card peeking out top-right (AppKit bottom-left origin: high x, high y)
      let backPath = CGMutablePath()
      backPath.move(to: CGPoint(x: 5.8, y: 15.8))
      backPath.addLine(to: CGPoint(x: 13.8, y: 15.8))
      backPath.addArc(
        tangent1End: CGPoint(x: 16.4, y: 15.8),
        tangent2End: CGPoint(x: 16.4, y: 13.2),
        radius: 2.5
      )
      backPath.addLine(to: CGPoint(x: 16.4, y: 5.8))
      ctx.addPath(backPath)
      ctx.setStrokeColor(NSColor.black.cgColor)
      ctx.setLineWidth(1.45)
      ctx.setLineCap(.round)
      ctx.setLineJoin(.round)
      ctx.strokePath()

      // 2) Solid rounded front card
      let cardRect = CGRect(x: 1.5, y: 1.7, width: 12.2, height: 11.8)
      let cardPath = CGPath(roundedRect: cardRect, cornerWidth: 2.8, cornerHeight: 2.8, transform: nil)
      ctx.addPath(cardPath)
      ctx.setFillColor(NSColor.black.cgColor)
      ctx.fillPath()

      // 3) Knock out the official Muse cursive 'm' inside the front card
      let box = CGRect(x: 2.85, y: 4.15, width: 9.5, height: 6.9)
      func pt(_ nx: CGFloat, _ ny: CGFloat) -> CGPoint {
        CGPoint(x: box.minX + nx * box.width, y: box.maxY - ny * box.height)
      }

      let mPath = CGMutablePath()
      mPath.move(to: pt(0.03, 0.42))
      mPath.addCurve(to: pt(0.22, 0.12), control1: pt(0.08, 0.25), control2: pt(0.16, 0.12))
      mPath.addCurve(to: pt(0.16, 0.86), control1: pt(0.26, 0.12), control2: pt(0.17, 0.62))
      mPath.addCurve(to: pt(0.51, 0.17), control1: pt(0.22, 0.66), control2: pt(0.41, 0.17))
      mPath.addCurve(to: pt(0.45, 0.86), control1: pt(0.56, 0.17), control2: pt(0.46, 0.64))
      mPath.addCurve(to: pt(0.79, 0.26), control1: pt(0.51, 0.66), control2: pt(0.70, 0.26))
      mPath.addCurve(to: pt(0.75, 0.84), control1: pt(0.84, 0.26), control2: pt(0.73, 0.68))
      mPath.addCurve(to: pt(0.97, 0.56), control1: pt(0.78, 0.90), control2: pt(0.90, 0.72))

      ctx.saveGState()
      ctx.setBlendMode(.clear)
      ctx.addPath(mPath)
      ctx.setLineWidth(1.38)
      ctx.setLineCap(.round)
      ctx.setLineJoin(.round)
      ctx.strokePath()
      ctx.restoreGState()
      return true
    }
    img.isTemplate = true
    return img
  }

  private func setupTray() {
    let item = NSStatusBar.system.statusItem(withLength: NSStatusItem.squareLength)
    item.button?.image = makeVectorTrayIcon()
    item.button?.imageScaling = .scaleProportionallyDown
    item.button?.toolTip = "Muse Manager"
    let menu = NSMenu()
    let toggleItem = NSMenuItem(title: "Show / Hide Muse Manager", action: #selector(toggleWindow), keyEquivalent: "")
    toggleItem.target = self
    menu.addItem(toggleItem)
    let updateItem = NSMenuItem(title: "Check for Updates…", action: #selector(handleMenuCheckUpdates), keyEquivalent: "")
    updateItem.target = self
    menu.addItem(updateItem)
    menu.addItem(.separator())
    let quitItem = NSMenuItem(title: "Quit Muse Manager", action: #selector(quitApp), keyEquivalent: "q")
    quitItem.target = self
    menu.addItem(quitItem)
    item.menu = menu
    self.statusItem = item
  }

  private func setupNotifications() {
    guard Bundle.main.bundleURL.pathExtension == "app", Bundle.main.bundleIdentifier != nil else { return }
    let center = UNUserNotificationCenter.current()
    center.delegate = self
    center.requestAuthorization(options: [.alert, .sound]) { _, _ in }
  }

  private func postDesktopNotification(title: String, body: String, accountId: String, force: Bool = false) {
    guard (force || store.settings.desktopNotifications),
          Bundle.main.bundleURL.pathExtension == "app",
          Bundle.main.bundleIdentifier != nil else { return }
    let content = UNMutableNotificationContent()
    content.title = title
    content.body = body
    content.sound = .default
    content.userInfo = ["accountId": accountId]
    let req = UNNotificationRequest(identifier: "muse-\(accountId)-\(nowMs())", content: content, trigger: nil)
    UNUserNotificationCenter.current().add(req, withCompletionHandler: nil)
  }

  nonisolated func userNotificationCenter(
    _ center: UNUserNotificationCenter,
    willPresent notification: UNNotification,
    withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void
  ) {
    completionHandler([.banner, .sound])
  }

  func defaultDownloadsDir() -> URL {
    FileManager.default.urls(for: .downloadsDirectory, in: .userDomainMask).first
      ?? FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Downloads", isDirectory: true)
  }

  func validateDownloadDir(_ raw: String) throws -> String {
    let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
    if trimmed.isEmpty { return "" }
    if trimmed.unicodeScalars.contains(where: { $0.value < 0x20 || $0.value == 0x7f }) {
      throw NSError(domain: "MuseManager", code: 400, userInfo: [NSLocalizedDescriptionKey: "Download directory path contains illegal control characters"])
    }
    let expanded = (trimmed as NSString).expandingTildeInPath
    guard expanded.hasPrefix("/") else {
      throw NSError(domain: "MuseManager", code: 400, userInfo: [NSLocalizedDescriptionKey: "Download directory must be an absolute path (for example /Users/name/Downloads)"])
    }
    let standardized = URL(fileURLWithPath: expanded).standardizedFileURL.path
    var isDir: ObjCBool = false
    if FileManager.default.fileExists(atPath: standardized, isDirectory: &isDir) {
      guard isDir.boolValue else {
        throw NSError(domain: "MuseManager", code: 400, userInfo: [NSLocalizedDescriptionKey: "That path is a file, not a folder"])
      }
    } else {
      do {
        try FileManager.default.createDirectory(atPath: standardized, withIntermediateDirectories: true)
      } catch {
        throw NSError(domain: "MuseManager", code: 400, userInfo: [NSLocalizedDescriptionKey: "Could not create or access the download directory: \(error.localizedDescription)"])
      }
    }
    return standardized
  }

  func effectiveDownloadsDir() -> URL {
    let custom = store.settings.downloadDir.trimmingCharacters(in: .whitespacesAndNewlines)
    if !custom.isEmpty, let validated = try? validateDownloadDir(custom), !validated.isEmpty {
      return URL(fileURLWithPath: validated, isDirectory: true)
    }
    return defaultDownloadsDir()
  }

  func registerDownload(id: String, download: WKDownload, filename: String, path: String, totalBytes: Int64) {
    liveDownloads[id] = download
    let item = DownloadItemRecord(
      id: id,
      filename: filename,
      path: path,
      receivedBytes: max(0, download.progress.completedUnitCount),
      totalBytes: max(0, totalBytes),
      status: "downloading",
      error: nil,
      updatedAtMs: nowMs()
    )
    downloadItems.insert(item, at: 0)
    if downloadItems.count > 12 {
      downloadItems = Array(downloadItems.prefix(12))
    }
    startDownloadProgressTimerIfNeeded()
    emitSnapshot()
    // When sidebar is visible, the Telegram-style bottom-left pill cleanly shows live progress without
    // overlapping Muse's composer; when sidebar is collapsed, show the floating HUD indicator instead.
    if sidebarCollapsed {
      handleDownloadStarted(filename: filename)
    }
  }

  func completeDownload(id: String, url: URL) {
    liveDownloads.removeValue(forKey: id)
    if liveDownloads.isEmpty {
      downloadProgressTimer?.invalidate()
      downloadProgressTimer = nil
    }
    let finalSize = (try? FileManager.default.attributesOfItem(atPath: url.path)[.size] as? NSNumber)?.int64Value ?? 0
    if let idx = downloadItems.firstIndex(where: { $0.id == id }) {
      let knownTotal = max(downloadItems[idx].totalBytes, finalSize)
      downloadItems[idx].receivedBytes = knownTotal > 0 ? knownTotal : downloadItems[idx].receivedBytes
      downloadItems[idx].totalBytes = knownTotal
      downloadItems[idx].status = "done"
      downloadItems[idx].error = nil
      downloadItems[idx].updatedAtMs = nowMs()
    }
    emitSnapshot()
    handleDownloadSaved(url: url)
  }

  func failDownload(id: String, message: String) {
    liveDownloads.removeValue(forKey: id)
    if liveDownloads.isEmpty {
      downloadProgressTimer?.invalidate()
      downloadProgressTimer = nil
    }
    if let idx = downloadItems.firstIndex(where: { $0.id == id }) {
      if downloadItems[idx].status != "canceled" {
        downloadItems[idx].status = "error"
        downloadItems[idx].error = message
        downloadItems[idx].updatedAtMs = nowMs()
      }
    }
    emitSnapshot()
    handleDownloadFailed(message: message)
  }

  private func startDownloadProgressTimerIfNeeded() {
    guard downloadProgressTimer == nil, !liveDownloads.isEmpty else { return }
    downloadProgressTimer = Timer.scheduledTimer(withTimeInterval: 0.16, repeats: true) { [weak self] _ in
      Task { @MainActor [weak self] in
        guard let self else { return }
        if self.liveDownloads.isEmpty {
          self.downloadProgressTimer?.invalidate()
          self.downloadProgressTimer = nil
          return
        }
        var changed = false
        for (id, dl) in self.liveDownloads {
          guard let idx = self.downloadItems.firstIndex(where: { $0.id == id }) else { continue }
          var rec = max(0, dl.progress.completedUnitCount)
          let tot = max(self.downloadItems[idx].totalBytes, max(0, dl.progress.totalUnitCount))
          if rec == 0, let attrs = try? FileManager.default.attributesOfItem(atPath: self.downloadItems[idx].path),
             let sz = (attrs[.size] as? NSNumber)?.int64Value, sz > 0 {
            rec = sz
          }
          if tot > 0 && rec > tot { rec = tot }
          if self.downloadItems[idx].receivedBytes != rec || self.downloadItems[idx].totalBytes != tot {
            self.downloadItems[idx].receivedBytes = rec
            self.downloadItems[idx].totalBytes = tot
            self.downloadItems[idx].updatedAtMs = nowMs()
            changed = true
          }
        }
        if changed {
          self.emitSnapshot()
        }
      }
    }
  }

  func handleDownloadStarted(filename: String) {
    guard let containerView else { return }
    hudToast.show(
      kind: .downloading,
      title: "Downloading file…",
      subtitle: filename,
      revealURL: nil,
      autoDismissSeconds: nil,
      in: containerView
    )
  }

  func handleDownloadSaved(url: URL) {
    let name = url.lastPathComponent
    if let containerView {
      hudToast.show(
        kind: .saved,
        title: "Saved to the Downloads folder",
        subtitle: name,
        revealURL: url,
        autoDismissSeconds: 6.5,
        in: containerView
      )
    }
    guard Bundle.main.bundleURL.pathExtension == "app",
          Bundle.main.bundleIdentifier != nil else { return }
    let content = UNMutableNotificationContent()
    content.title = "File saved"
    content.body = "Saved to Downloads: \(name) (click to show in Finder)"
    content.sound = .default
    content.userInfo = ["revealFile": url.path]
    let req = UNNotificationRequest(identifier: "muse-dl-\(nowMs())", content: content, trigger: nil)
    UNUserNotificationCenter.current().add(req, withCompletionHandler: nil)
  }

  func handleDownloadFailed(message: String) {
    if let containerView {
      hudToast.show(
        kind: .error,
        title: "Failed to save file",
        subtitle: message,
        revealURL: nil,
        autoDismissSeconds: 6.0,
        in: containerView
      )
    }
  }

  nonisolated func userNotificationCenter(
    _ center: UNUserNotificationCenter,
    didReceive response: UNNotificationResponse,
    withCompletionHandler completionHandler: @escaping () -> Void
  ) {
    let userInfo = response.notification.request.content.userInfo
    let revealPath = userInfo["revealFile"] as? String
    let accId = userInfo["accountId"] as? String
    Task { @MainActor [weak self] in
      if let revealPath, FileManager.default.fileExists(atPath: revealPath) {
        NSWorkspace.shared.activateFileViewerSelecting([URL(fileURLWithPath: revealPath)])
        return
      }
      guard let self else { return }
      NSApp.activate(ignoringOtherApps: true)
      self.window?.makeKeyAndOrderFront(nil)
      if let accId, self.store.accounts.contains(where: { $0.id == accId }) {
        _ = try? await self.selectAccount(accId)
      }
    }
    completionHandler()
  }

  @objc private func toggleWindow() {
    if window.isVisible && window.isKeyWindow {
      window.orderOut(nil)
    } else {
      NSApp.activate(ignoringOtherApps: true)
      window.acceptsMouseMovedEvents = true
      window.makeKeyAndOrderFront(nil)
    }
  }

  private func setupMainWindow() {
    let rect = NSRect(x: 0, y: 0, width: 1360, height: 880)
    window = NSWindow(
      contentRect: rect,
      styleMask: [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView],
      backing: .buffered,
      defer: false
    )
    window.title = "Muse Manager"
    window.titleVisibility = .hidden
    window.titlebarAppearsTransparent = true
    window.minSize = NSSize(width: 980, height: 640)
    if !window.setFrameUsingName("MuseManagerMainWindow") {
      window.center()
    }
    window.setFrameAutosaveName("MuseManagerMainWindow")
    window.delegate = self

    let initialContentRect = NSRect(
      origin: .zero,
      size: window.contentRect(forFrameRect: window.frame).size
    )
    containerView = NSView(frame: initialContentRect)
    containerView.wantsLayer = true
    containerView.autoresizingMask = [.width, .height]
    window.contentView = containerView

    let cfg = WKWebViewConfiguration()
    let ucc = WKUserContentController()
    ucc.addScriptMessageHandler(self, contentWorld: .page, name: "museBridge")
    cfg.userContentController = ucc
    cfg.preferences.setValue(true, forKey: "allowFileAccessFromFileURLs")

    uiWebView = ShellWebView(frame: containerView.bounds, configuration: cfg)
    uiWebView.autoresizingMask = [.width, .height]
    uiWebView.navigationDelegate = self
    uiWebView.uiDelegate = self
    containerView.addSubview(uiWebView)

    if let uiDir = Bundle.main.resourceURL?.appendingPathComponent("ui", isDirectory: true) {
      let indexUrl = uiDir.appendingPathComponent("index.html")
      uiWebView.loadFileURL(indexUrl, allowingReadAccessTo: uiDir)
    }

    window.acceptsMouseMovedEvents = true
    window.makeKeyAndOrderFront(nil)
    positionTrafficLights()
    NSApp.activate(ignoringOtherApps: true)

    mouseDownMonitor = NSEvent.addLocalMonitorForEvents(matching: [.leftMouseDown, .mouseMoved]) { [weak self] event in
      guard let self, event.window == self.window else { return event }
      if event.type == .leftMouseDown {
        self.lastWindowMouseDown = event
      }
      if self.railHoverExpanded,
         !self.sidebarCollapsed,
         !self.miniMode,
         !self.modalOpen,
         self.activeSection == "accounts",
         let w = self.measuredSidebarWidth,
         w > 120.0 {
        let loc = event.locationInWindow
        if loc.x > w + 4.0 {
          let now = ProcessInfo.processInfo.systemUptime
          if now - self.lastRailCollapsePingAt > 0.12 {
            self.lastRailCollapsePingAt = now
            self.uiWebView?.evaluateJavaScript(
              "window.__museCollapseRailIfHoverExpanded && window.__museCollapseRailIfHoverExpanded()",
              completionHandler: nil
            )
          }
        }
      }
      return event
    }
  }

  private func currentStageFrame() -> NSRect {
    guard let bounds = containerView?.bounds else {
      return NSRect(x: SIDEBAR_WIDTH, y: 0, width: 1000, height: 760)
    }
    let effectiveSidebarW = measuredSidebarWidth ?? SIDEBAR_WIDTH
    let leftW: CGFloat = (sidebarCollapsed || miniMode) ? 0 : effectiveSidebarW
    let topInset: CGFloat = miniMode ? TOP_BAR_HEIGHT : (TOP_BAR_HEIGHT + ACCOUNT_SUBBAR_HEIGHT)
    let w = max(200, bounds.width - leftW)
    let h = max(200, bounds.height - topInset)
    // AppKit origin is bottom-left: y = 0, height = bounds.height - topInset
    return NSRect(x: leftW, y: 0, width: w, height: h)
  }

  func setBackgroundSuspended(_ entry: WarmMuseView, _ suspended: Bool) {
    if !suspended {
      entry.suspendTask?.cancel()
      entry.suspendTask = nil
    }
    guard entry.bgSuspended != suspended else { return }
    entry.bgSuspended = suspended
    let js = "window.__museSetBgSuspended && window.__museSetBgSuspended(\(suspended ? "true" : "false"));"
    entry.webView.evaluateJavaScript(js, completionHandler: nil)
  }

  func evictBrokenWarmView(_ accountId: String, view: WarmMuseView) {
    guard warmPool[accountId] === view else { return }
    removeWarmEntry(accountId)
    emitSnapshot()
  }

  func scheduleBackgroundHibernate(for entry: WarmMuseView, delaySeconds: Double) {
    entry.suspendTask?.cancel()
    entry.suspendTask = nil
    guard store.settings.pauseBackgroundConnections else {
      setBackgroundSuspended(entry, false)
      return
    }
    let accId = entry.accountId
    let delayNs = UInt64(max(0.2, delaySeconds) * 1_000_000_000)
    entry.suspendTask = Task { @MainActor [weak self, weak entry] in
      try? await Task.sleep(nanoseconds: delayNs)
      guard let self, let entry, !Task.isCancelled, !self.isQuitting else { return }
      entry.suspendTask = nil
      guard self.store.settings.pauseBackgroundConnections,
            self.warmPool[accId] === entry,
            !entry.isForeground,
            !self.busyMembers.contains("muse:\(accId)"),
            (self.relayActiveUntilMs[accId] ?? 0) <= nowMs(),
            !self.syncingAccountIds.contains(accId),
            self.accountBotStates[accId] != "working" else { return }
      self.setBackgroundSuspended(entry, true)
    }
  }

  // MARK: - Idle-return restore (remembered URL + bounded reload)

  enum AccountRestoreReason {
    case idleReturn
    case blankPage
    case navigationFailure
    case processTermination
    /// The exact muse.ai error-boundary page ("Something went wrong" /
    /// "Application Error", no composer, no retry button).
    case errorPage
  }

  private struct RestoreHealth {
    var hasComposer = false
    var hasChatContent = false
    var hasAppChrome = false
    var hasDraft = false
    var connecting = false
    var pageError = false
    var errorBoundary = false
    var blank = false
    var recoveryCard = false
    var botWorking = false
    var needsAuth = false
    var isAuthPage = false
    var isSettingsPage = false
    var isBlockedPage = false
    var bodyTextLength = 0
    /// The probe JS itself could not run (dead WebContent / hung page).
    var probeFailed = false

    var isHealthy: Bool {
      !blank && !recoveryCard && !connecting && !pageError && !errorBoundary
        && (hasComposer || hasChatContent || hasAppChrome || (isSettingsPage && bodyTextLength > 0))
    }

    /// Never reload: working, waiting for approval/auth, holding a draft,
    /// or on an auth/blocked page a reload cannot fix.
    var isProtected: Bool {
      isAuthPage || isBlockedPage || needsAuth || botWorking || hasDraft
    }

    /// Hard protection on the exact error-boundary page; never expires:
    /// a draft, an auth/blocked page, or a composer/chat still alive (a
    /// real working chat merely containing the phrase).
    var isHardProtectedForErrorBoundary: Bool {
      hasDraft || isAuthPage || isBlockedPage || hasComposer || hasChatContent
    }

    /// Only soft flags (working / needs-auth) protect this exact error
    /// page, which has no composer or chat to work in: they are stale
    /// and age out instead of vetoing recovery forever.
    var isSoftProtectedOnly: Bool {
      errorBoundary && !isHardProtectedForErrorBoundary && (botWorking || needsAuth)
    }
  }

  /// Remembers a validated muse.ai URL for the account (no-op for
  /// about:blank, the recovery card, or external/auth pages).
  func rememberAccountUrl(_ accountId: String, _ url: URL?) {
    guard let valid = validatedMuseRestoreUrl(url) else { return }
    lastKnownAccountUrls[accountId] = valid
    warmPool[accountId]?.lastKnownUrl = valid
  }

  /// A page finished loading: remember where it landed and drop any stale
  /// account error. The caller emits the snapshot.
  func noteAccountPageLoaded(_ accountId: String, url: URL?) {
    rememberAccountUrl(accountId, url)
    accountErrors.removeValue(forKey: accountId)
  }

  private func restoreTargetUrl(_ accountId: String, entry: WarmMuseView?) -> URL {
    validatedMuseRestoreUrl(entry?.webView.url)
      ?? validatedMuseRestoreUrl(entry?.lastKnownUrl)
      ?? lastKnownAccountUrls[accountId]
      ?? museHomeUrl
  }

  func isAccountRestoreInProgress(_ accountId: String) -> Bool {
    restoreInProgressIds.contains(accountId)
  }

  /// Starts one bounded restore sequence for an account. Guarded against
  /// overlap and (unless forced by a navigation failure, termination, or
  /// manual select) a per-account cooldown, so reload loops cannot form.
  /// True while another flow is driving this account's page (group turn,
  /// Muse Network dispatch, sync, or a Transfer / Skills attach involving
  /// it). Restore/watchdog reloads must never interrupt those.
  private func accountBusyForRestore(_ accountId: String) -> Bool {
    if busyMembers.contains("muse:\(accountId)")
      || networkActiveAccounts.contains(accountId)
      || syncingAccountIds.contains(accountId) {
      return true
    }
    if skillAttachInProgress && activeAccountId == accountId { return true }
    if transferInProgress {
      if activeAccountId == accountId { return true }
      if let job = transferJob, job.status == "running",
         (job.sourceAccountId == accountId || job.targetAccountId == accountId) {
        return true
      }
    }
    return false
  }

  func scheduleAccountRestore(
    _ accountId: String,
    entry: WarmMuseView,
    reason: AccountRestoreReason,
    initialError: String? = nil,
    force: Bool = false,
    stuckBotBypass: Bool = false,
    stuckBusyBypass: Bool = false
  ) {
    guard !isQuitting, warmPool[accountId] === entry else { return }
    guard !restoreInProgressIds.contains(accountId) else { return }
    guard stuckBusyBypass || !accountBusyForRestore(accountId) else { return }
    // The exact error-boundary page bypasses the generic restore cooldown
    // (a healthy check moments ago must not leave it stuck), but a
    // just-exhausted error-boundary sequence still cools down.
    if reason == .errorPage {
      if (errorBoundaryExhaustedUntilMs[accountId] ?? 0) > nowMs() { return }
    } else if !force, (restoreCooldownUntilMs[accountId] ?? 0) > nowMs() { return }
    let bot = accountBotStates[accountId] ?? "idle"
    if !stuckBotBypass, bot == "working" || bot == "needs_auth" { return }
    restoreInProgressIds.insert(accountId)
    let generation = (restoreGeneration[accountId] ?? 0) + 1
    restoreGeneration[accountId] = generation
    entry.restoreTask?.cancel()
    entry.restoreTask = Task { @MainActor [weak self, weak entry] in
      guard let self, let entry else { return }
      await self.performAccountRestore(
        accountId, entry: entry, reason: reason,
        initialError: initialError, generation: generation,
        stuckBotBypass: stuckBotBypass, stuckBusyBypass: stuckBusyBypass
      )
    }
  }

  private func restoreStillValid(_ accountId: String, entry: WarmMuseView, generation: Int) -> Bool {
    !isQuitting
      && restoreGeneration[accountId] == generation
      && warmPool[accountId] === entry
      && (entry.isForeground || activeAccountId == accountId)
  }

  private func finishRestoreSuccess(_ accountId: String, entry: WarmMuseView) {
    entry.ready = true
    entry.failRetryCount = 0
    entry.lastNavigationError = nil
    // Recovered: clear the watchdog's episode state (stale error below).
    errorBoundaryFirstSeenMs.removeValue(forKey: accountId)
    errorBoundaryExhaustedUntilMs.removeValue(forKey: accountId)
    errorBoundaryProbeFailures.removeValue(forKey: accountId)
    rememberAccountUrl(accountId, entry.webView.url)
    if accountErrors.removeValue(forKey: accountId) != nil {
      emitSnapshot()
    }
  }

  private func finishRestoreExhausted(
    _ accountId: String,
    entry: WarmMuseView,
    health: RestoreHealth,
    initialError: String?
  ) {
    let detail = entry.lastNavigationError ?? initialError
    let message: String
    if health.errorBoundary {
      message = "This account's page showed \"Something went wrong\" and could not recover after several attempts. Check your network connection and try Reload."
      // Keep the episode clock: the budget resets when the cooldown
      // expires, and the watchdog then starts a fresh bounded sequence
      // (recovery card included) without re-earning grace/stuck age.
      errorBoundaryExhaustedUntilMs[accountId] = nowMs() + Self.errorBoundaryExhaustedCooldownMs
    } else if let detail, !detail.isEmpty {
      message = "Page failed to load after several attempts (\(detail)). Check your network connection and try Reload."
    } else {
      message = "The page could not reconnect after several attempts. Check your network connection and try Reload."
    }
    accountErrors[accountId] = message
    entry.ready = false
    // Only replace the page with the recovery card when there is no usable
    // page left to show; a chat that merely stayed "connecting" keeps its
    // content and surfaces the error in the account list instead.
    if health.blank || health.recoveryCard || health.errorBoundary
      || (!health.hasComposer && !health.hasChatContent && !health.hasAppChrome) {
      entry.renderRecoveryCard(reason: message, reloadUrl: restoreTargetUrl(accountId, entry: entry))
    }
    emitSnapshot()
  }

  private func waitForRestoreLoadSettle(_ entry: WarmMuseView, timeoutSeconds: Double) async {
    let deadline = nowMs() + Int64(timeoutSeconds * 1000)
    while entry.webView.isLoading && nowMs() < deadline && !isQuitting {
      try? await Task.sleep(nanoseconds: 400_000_000)
    }
  }

  private func evaluateRestoreHealth(_ entry: WarmMuseView) async -> RestoreHealth {
    var health = RestoreHealth()
    if let url = entry.webView.url {
      let host = (url.host ?? "").lowercased()
      health.isAuthPage = !(host == "muse.ai" || host.hasSuffix(".muse.ai"))
    } else {
      health.blank = true
    }
    guard let raw = (try? await entry.webView.evaluateJavaScript(MuseScripts.restoreHealthProbeJs)) as? String,
          let data = raw.data(using: .utf8),
          let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else {
      // JS unreachable (blank page, dead WebContent process, recovery card):
      // treat as unhealthy so the bounded reload path runs.
      health.blank = true
      health.probeFailed = true
      return health
    }
    let flag: (String) -> Bool = { key in
      (obj[key] as? Bool) ?? ((obj[key] as? NSNumber)?.boolValue ?? false)
    }
    health.hasComposer = flag("hasComposer")
    health.hasChatContent = flag("hasChatContent")
    health.hasAppChrome = flag("hasAppChrome")
    health.hasDraft = flag("hasDraft")
    health.connecting = flag("connecting")
    health.pageError = flag("pageError")
    health.errorBoundary = flag("errorBoundary")
    health.blank = flag("blank")
    health.recoveryCard = flag("recoveryCard")
    health.botWorking = flag("botWorking")
    health.needsAuth = flag("needsAuth")
    health.isAuthPage = flag("isAuthPage")
    health.isSettingsPage = flag("isSettingsPage")
    health.isBlockedPage = flag("isBlockedPage")
    health.bodyTextLength = (obj["bodyTextLength"] as? NSNumber)?.intValue ?? 0
    return health
  }

  /// Whether this health snapshot vetoes a restore reload. Hard
  /// protection (draft/auth/composer/chat) always does; soft
  /// working/needs-auth flags on the exact error page do not, and native
  /// busy/bot flags stop vetoing once the watchdog aged them out.
  private func restoreReloadVetoed(
    _ accountId: String,
    health: RestoreHealth,
    stuckBotBypass: Bool,
    stuckBusyBypass: Bool
  ) -> Bool {
    if health.errorBoundary && health.isHardProtectedForErrorBoundary { return true }
    if health.isProtected && !health.isSoftProtectedOnly { return true }
    if !stuckBusyBypass && accountBusyForRestore(accountId) { return true }
    let bot = accountBotStates[accountId] ?? "idle"
    if !stuckBotBypass && !health.isSoftProtectedOnly,
       bot == "working" || bot == "needs_auth" { return true }
    return false
  }

  /// Wake, health-check, and only if unhealthy reload the remembered URL
  /// with bounded retries/backoff, re-checking health between attempts.
  /// Never reloads a healthy page, and skips auth pages, working or
  /// auth-pending bots, and pages with a detectable composer draft.
  private func performAccountRestore(
    _ accountId: String,
    entry: WarmMuseView,
    reason: AccountRestoreReason,
    initialError: String?,
    generation: Int,
    stuckBotBypass: Bool = false,
    stuckBusyBypass: Bool = false
  ) async {
    defer {
      if restoreGeneration[accountId] == generation {
        restoreInProgressIds.remove(accountId)
        restoreCooldownUntilMs[accountId] = nowMs() + Self.restoreCooldownMs
        if warmPool[accountId] === entry {
          entry.restoreTask = nil
        }
      }
    }

    if accountErrors.removeValue(forKey: accountId) != nil {
      emitSnapshot()
    }
    rememberAccountUrl(accountId, entry.webView.url)
    setBackgroundSuspended(entry, false)
    _ = try? await entry.webView.evaluateJavaScript(MuseScripts.wakeRestoreJs)
    _ = try? await entry.webView.evaluateJavaScript(MuseScripts.foregroundResumeReflowJs)
    if reason == .idleReturn || reason == .blankPage || reason == .errorPage {
      try? await Task.sleep(nanoseconds: 1_500_000_000)
    }

    var reloads = 0
    var graceUsed = false
    var loadingWaits = 0
    while true {
      guard restoreStillValid(accountId, entry: entry, generation: generation) else { return }
      if entry.webView.isLoading && loadingWaits < 6 {
        loadingWaits += 1
        await waitForRestoreLoadSettle(entry, timeoutSeconds: 12)
        try? await Task.sleep(nanoseconds: 1_200_000_000)
        continue
      }
      let health = await evaluateRestoreHealth(entry)
      guard restoreStillValid(accountId, entry: entry, generation: generation) else { return }
      if restoreReloadVetoed(accountId, health: health, stuckBotBypass: stuckBotBypass, stuckBusyBypass: stuckBusyBypass) {
        // Hard protection ends the episode; a fresh busy/bot veto keeps
        // the episode clock so stuck flags still age out in the watchdog.
        if health.isHardProtectedForErrorBoundary {
          errorBoundaryFirstSeenMs.removeValue(forKey: accountId)
        }
        return
      }
      if health.isHealthy {
        finishRestoreSuccess(accountId, entry: entry)
        return
      }
      // A reconnecting or still-hydrating page gets one grace period to
      // recover on its own after the wake nudge before any reload.
      if !graceUsed && reloads == 0 && reason == .idleReturn
        && !health.blank && !health.recoveryCard && !health.pageError && !health.errorBoundary {
        graceUsed = true
        try? await Task.sleep(nanoseconds: 3_500_000_000)
        continue
      }
      if reloads >= Self.restoreMaxReloads {
        finishRestoreExhausted(accountId, entry: entry, health: health, initialError: initialError)
        return
      }
      let delay = Self.restoreBackoffSeconds[min(reloads, Self.restoreBackoffSeconds.count - 1)]
      reloads += 1
      entry.failRetryCount = reloads
      try? await Task.sleep(nanoseconds: UInt64(delay * 1_000_000_000))
      guard restoreStillValid(accountId, entry: entry, generation: generation) else { return }
      // Re-check immediately before reloading: the page may have recovered,
      // or the user may have started typing, during the backoff.
      if !entry.webView.isLoading {
        let pre = await evaluateRestoreHealth(entry)
        guard restoreStillValid(accountId, entry: entry, generation: generation) else { return }
        if pre.isHealthy {
          finishRestoreSuccess(accountId, entry: entry)
          return
        }
        if restoreReloadVetoed(accountId, health: pre, stuckBotBypass: stuckBotBypass, stuckBusyBypass: stuckBusyBypass) {
          if pre.isHardProtectedForErrorBoundary {
            errorBoundaryFirstSeenMs.removeValue(forKey: accountId)
          }
          return
        }
      }
      let target = restoreTargetUrl(accountId, entry: entry)
      rememberAccountUrl(accountId, target)
      entry.ready = false
      entry.hasPaintedOnce = false
      entry.webView.load(URLRequest(url: target))
      await waitForRestoreLoadSettle(entry, timeoutSeconds: 15)
      try? await Task.sleep(nanoseconds: 1_500_000_000)
      loadingWaits = 0
    }
  }

  /// On switch-back: after a long background/idle period, wake the view and
  /// run the bounded restore health check. After a short switch, keep the
  /// lightweight behavior of only acting on a genuinely blank/empty page
  /// (never interrupting active hydration or a healthy chat).
  private func verifyForegroundHealth(
    _ accountId: String,
    entry: WarmMuseView,
    wasSuspended: Bool,
    backgroundedAtMs: Int64,
    forceIdleCheck: Bool = false
  ) {
    let referenceMs = backgroundedAtMs > 0 ? backgroundedAtMs : entry.lastUsedMs
    let backgroundMs = max(0, nowMs() - referenceMs)
    let longIdle = forceIdleCheck || backgroundMs >= Self.idleRestoreThresholdMs
      || (wasSuspended && backgroundedAtMs > 0 && backgroundMs >= Self.idleRestoreThresholdMs)
    Task { @MainActor [weak self, weak entry] in
      guard let self, let entry else { return }
      if longIdle {
        self.setBackgroundSuspended(entry, false)
        _ = try? await entry.webView.evaluateJavaScript(MuseScripts.foregroundResumeReflowJs)
        _ = try? await entry.webView.evaluateJavaScript(MuseScripts.wakeRestoreJs)
        guard !self.isQuitting, self.warmPool[accountId] === entry, entry.isForeground else { return }
        self.scheduleAccountRestore(accountId, entry: entry, reason: .idleReturn)
        return
      }
      // Switch-back after any shorter absence: the exact error-boundary
      // page is recovered immediately (the restore sequence itself waits
      // and re-probes before reloading), regardless of background time.
      try? await Task.sleep(nanoseconds: 1_200_000_000)
      guard !self.isQuitting,
            self.warmPool[accountId] === entry,
            entry.isForeground else { return }
      if !entry.webView.isLoading {
        let health = await self.evaluateRestoreHealth(entry)
        guard !self.isQuitting, self.warmPool[accountId] === entry, entry.isForeground else { return }
        if health.errorBoundary && !health.isHealthy {
          if health.isHardProtectedForErrorBoundary {
            self.errorBoundaryFirstSeenMs.removeValue(forKey: accountId)
          } else {
            // Start/keep the episode clock even if a fresh busy flow
            // vetoes scheduling right now, so stuck flags age out in
            // the watchdog instead of resetting on every switch-back.
            if self.errorBoundaryFirstSeenMs[accountId] == nil {
              self.errorBoundaryFirstSeenMs[accountId] = nowMs()
            }
            self.scheduleAccountRestore(
              accountId, entry: entry, reason: .errorPage,
              stuckBotBypass: health.isSoftProtectedOnly
            )
            return
          }
        } else if health.isHealthy {
          self.errorBoundaryFirstSeenMs.removeValue(forKey: accountId)
        }
      }
      // Otherwise keep the lightweight blank-page behavior, waiting out
      // the rest of the hydration window before judging emptiness.
      try? await Task.sleep(nanoseconds: 3_300_000_000)
      guard !self.isQuitting,
            self.warmPool[accountId] === entry,
            entry.isForeground,
            !entry.webView.isLoading else { return }
      let urlStr = entry.webView.url?.absoluteString ?? ""
      if urlStr.isEmpty || urlStr == "about:blank" {
        self.scheduleAccountRestore(accountId, entry: entry, reason: .blankPage)
        return
      }
      let len = (try? await entry.webView.evaluateJavaScript("(document.body && document.body.innerText || '').trim().length")) as? Int ?? -1
      if len == 0 {
        self.scheduleAccountRestore(accountId, entry: entry, reason: .blankPage)
      }
    }
  }

  /// Foreground watchdog, run from the 5s probe timer for the shown
  /// account(s): an error-boundary page that appears while the account is
  /// already in the foreground (not only on switch-back) is recovered
  /// after a grace period of repeated sightings. Never reloads a healthy
  /// page, a draft, or an auth page; working/needs-auth/busy flags on the
  /// exact error page age out (they cannot describe real work in a page
  /// with no composer or chat) instead of blocking forever. Bounded by
  /// the restore sequence's attempts, backoff, and exhausted cooldown.
  private func checkForegroundErrorBoundaryWatchdog() async {
    var ids: [String] = []
    if let id = activeAccountId { ids.append(id) }
    if let sec = splitSecondaryAccountId, sec != activeAccountId { ids.append(sec) }
    for accountId in ids {
      // No entry.ready gate: a view whose load never finished (or which
      // an exhausted sequence left on the recovery card with ready=false)
      // must stay visible to the watchdog; the probe judges the page.
      guard !isQuitting, let entry = warmPool[accountId], entry.isForeground,
            !restoreInProgressIds.contains(accountId) else { continue }
      let health = await evaluateRestoreHealth(entry)
      guard !isQuitting, warmPool[accountId] === entry, entry.isForeground,
            !restoreInProgressIds.contains(accountId) else { continue }
      let now = nowMs()
      if health.probeFailed {
        // The page did not answer the probe at all. A few consecutive
        // failures on the shown account mean dead JS, not a healthy
        // page: start bounded recovery (never while a flow is busy).
        let failures = (errorBoundaryProbeFailures[accountId] ?? 0) + 1
        errorBoundaryProbeFailures[accountId] = failures
        if failures >= Self.errorBoundaryProbeFailureLimit,
           !accountBusyForRestore(accountId),
           (errorBoundaryExhaustedUntilMs[accountId] ?? 0) <= now {
          errorBoundaryProbeFailures[accountId] = 0
          scheduleAccountRestore(accountId, entry: entry, reason: .errorPage)
        }
        continue
      }
      errorBoundaryProbeFailures.removeValue(forKey: accountId)
      if health.isHealthy {
        errorBoundaryFirstSeenMs.removeValue(forKey: accountId)
        continue
      }
      if health.recoveryCard && !health.errorBoundary {
        // An exhausted sequence replaced the page with the recovery
        // card. After the cooldown the budget resets: retry a bounded
        // sequence instead of leaving the card up forever.
        if (errorBoundaryExhaustedUntilMs[accountId] ?? 0) <= now {
          let first = errorBoundaryFirstSeenMs[accountId] ?? now
          errorBoundaryFirstSeenMs[accountId] = first
          if now - first >= Self.errorBoundaryGraceMs {
            scheduleAccountRestore(accountId, entry: entry, reason: .errorPage)
          }
        }
        continue
      }
      guard health.errorBoundary else {
        // Other page: end the episode, unless it is merely still loading
        // (keep the clock so a stuck-loading error page ages out).
        if !entry.webView.isLoading {
          errorBoundaryFirstSeenMs.removeValue(forKey: accountId)
        }
        continue
      }
      if health.isHardProtectedForErrorBoundary {
        errorBoundaryFirstSeenMs.removeValue(forKey: accountId)
        continue
      }
      // Episode clock: kept across protected/cooldown sightings so stuck
      // soft flags age out and a page still crashed when a cooldown ends
      // reloads promptly with a fresh attempt budget.
      let first = errorBoundaryFirstSeenMs[accountId] ?? now
      errorBoundaryFirstSeenMs[accountId] = first
      let age = now - first
      let busy = accountBusyForRestore(accountId)
      let bot = accountBotStates[accountId] ?? "idle"
      let soft = health.botWorking || health.needsAuth
        || bot == "working" || bot == "needs_auth"
      if busy && age < Self.errorBoundaryStuckBusyMs { continue }
      if soft && !busy && age < Self.errorBoundaryStuckWorkingMs { continue }
      if (errorBoundaryExhaustedUntilMs[accountId] ?? 0) > now { continue }
      if age < Self.errorBoundaryGraceMs { continue }
      scheduleAccountRestore(
        accountId, entry: entry, reason: .errorPage,
        stuckBotBypass: soft, stuckBusyBypass: busy
      )
    }
  }

  private var isSplitActive: Bool {
    guard !miniMode,
          let secId = splitSecondaryAccountId,
          secId != activeAccountId,
          store.accounts.contains(where: { $0.id == secId }) else {
      return false
    }
    return true
  }

  func layoutWebViews(animated: Bool = false) {
    guard containerView != nil, uiWebView != nil else { return }
    let showStage = activeSection == "accounts" && !modalOpen && activeAccountId != nil
    let baseFrame = currentStageFrame()
    let splitActive = showStage && isSplitActive

    let leftFrame: NSRect
    let rightFrame: NSRect
    if splitActive {
      let paneH = max(160, baseFrame.height - SPLIT_HEADER_HEIGHT)
      let usableW = max(240, baseFrame.width - SPLIT_DIVIDER_WIDTH)
      let leftW = round(usableW * splitRatio)
      let rightW = max(120, usableW - leftW)
      leftFrame = NSRect(x: baseFrame.minX, y: 0, width: leftW, height: paneH)
      rightFrame = NSRect(x: baseFrame.minX + leftW + SPLIT_DIVIDER_WIDTH, y: 0, width: rightW, height: paneH)
    } else {
      leftFrame = baseFrame
      rightFrame = baseFrame
    }

    let frameUpdates: [(WKWebView, NSRect, Bool)] = warmPool.compactMap { (accId, entry) in
      let isPrimary = showStage && accId == activeAccountId
      let isSecondary = splitActive && accId == splitSecondaryAccountId
      let shouldShow = isPrimary || isSecondary
      let targetFrame = isSecondary ? rightFrame : leftFrame
      if (shouldShow || !entry.hasPaintedOnce) && entry.webView.frame != targetFrame {
        return (entry.webView, targetFrame, shouldShow && entry.isForeground)
      }
      return nil
    }
    let animatedUpdates = frameUpdates.filter { $0.2 }
    let immediateUpdates = frameUpdates.filter { !$0.2 }
    for (wv, frame, _) in immediateUpdates {
      wv.frame = frame
    }
    if animated && !animatedUpdates.isEmpty {
      NSAnimationContext.runAnimationGroup { ctx in
        ctx.duration = 0.22
        ctx.timingFunction = CAMediaTimingFunction(controlPoints: 0.22, 1.0, 0.36, 1.0)
        ctx.allowsImplicitAnimation = true
        for (wv, frame, _) in animatedUpdates {
          wv.animator().frame = frame
        }
      }
    } else if !animatedUpdates.isEmpty {
      NSAnimationContext.runAnimationGroup { ctx in
        ctx.duration = 0
        ctx.allowsImplicitAnimation = false
        for (wv, frame, _) in animatedUpdates {
          wv.animator().frame = frame
        }
      }
    }

    for (accId, entry) in warmPool {
      let isPrimary = showStage && accId == activeAccountId
      let isSecondary = splitActive && accId == splitSecondaryAccountId
      let shouldShow = isPrimary || isSecondary
      let becameForeground = shouldShow && !entry.isForeground
      if shouldShow {
        if entry.webView.isHidden {
          entry.webView.isHidden = false
        }
        if entry.webView.superview == nil || !entry.isForeground {
          containerView.addSubview(entry.webView, positioned: .above, relativeTo: uiWebView)
        }
        // Capture the pre-wake state before unsuspending so the health
        // check knows how long this view was backgrounded/suspended.
        let wasSuspended = entry.bgSuspended
        let backgroundedAt = entry.backgroundedAtMs
        entry.isForeground = true
        entry.backgroundedAtMs = 0
        setBackgroundSuspended(entry, false)
        if becameForeground {
          entry.webView.needsLayout = true
          entry.webView.needsDisplay = true
          if entry.ready {
            entry.webView.evaluateJavaScript(MuseScripts.foregroundResumeReflowJs, completionHandler: nil)
          }
          verifyForegroundHealth(accId, entry: entry, wasSuspended: wasSuspended, backgroundedAtMs: backgroundedAt)
        }
      } else {
        if entry.webView.superview == nil || entry.isForeground {
          containerView.addSubview(entry.webView, positioned: .below, relativeTo: uiWebView)
        }
        if entry.isForeground {
          // Leaving the foreground: remember the current chat and start
          // the idle clock from now (not from when it was selected), so
          // eviction and the switch-back health check measure real idle.
          rememberAccountUrl(accId, entry.webView.url)
          entry.backgroundedAtMs = nowMs()
          entry.lastUsedMs = nowMs()
        }
        entry.isForeground = false
        let isGroupWorking = busyMembers.contains("muse:\(accId)")
        let isRelayActive = (relayActiveUntilMs[accId] ?? 0) > nowMs()
        // Keep isHidden = false ONLY during initial off-screen paint OR while actively executing a group-chat/relay turn
        // behind uiWebView (so macOS WebKit does not throttle JS timers / React DOM / getBoundingClientRect()!).
        // Once idle & painted, hide it to drop background GPU/CPU usage to ~0% (instant reveal on switch!).
        let shouldHide = entry.hasPaintedOnce && !isGroupWorking && !isRelayActive
        if entry.webView.isHidden != shouldHide {
          entry.webView.isHidden = shouldHide
        }
        if isGroupWorking || isRelayActive {
          setBackgroundSuspended(entry, false)
        } else if entry.ready && !entry.bgSuspended && entry.suspendTask == nil && store.settings.pauseBackgroundConnections {
          scheduleBackgroundHibernate(for: entry, delaySeconds: 2.0)
        }
      }
    }
    hudToast.reposition(in: containerView)
  }

  // MARK: - Snapshot & Push to UI

  func makeSnapshot() -> ManagerSnapshot {
    let errs = accountErrors.map { AccountPageError(accountId: $0.key, message: $0.value) }
    let allBotAccIds = Set(accountBotStates.keys).union(accountAutoApproveCounts.keys).union(accountVideoLimitHits)
    let botStates = allBotAccIds.map { id in
      AccountBotState(
        accountId: id,
        status: accountBotStates[id] ?? "idle",
        autoApproveCount: accountAutoApproveCounts[id],
        videoLimitHit: accountVideoLimitHits.contains(id) ? true : nil
      )
    }
    let adapters = mergeSiteAdapters(store.siteAdapterOverrides)
    let ovJson: String
    if store.siteAdapterOverrides.isEmpty {
      ovJson = ""
    } else {
      let enc = JSONEncoder()
      enc.outputFormatting = [.prettyPrinted]
      ovJson = String(data: (try? enc.encode(store.siteAdapterOverrides)) ?? Data(), encoding: .utf8) ?? ""
    }
    let ver = currentAppVersion()
    return ManagerSnapshot(
      platform: "darwin",
      appVersion: ver,
      activeSection: activeSection,
      accounts: store.accounts,
      activeAccountId: activeAccountId,
      warmAccountIds: warmPool.filter { $0.value.ready || $0.key == activeAccountId }.map(\.key),
      accountErrors: errs,
      accountBotStates: botStates,
      syncingAccountIds: Array(syncingAccountIds),
      groupChats: store.groupChats,
      activeGroupId: activeGroupId,
      networkProjects: store.networkProjects,
      externalAgents: store.externalAgents,
      museCodeProviders: store.museCodeProviders,
      museCodeStatus: MuseCodeManager.readStatus(
        providers: store.museCodeProviders,
        savedActiveId: store.activeMuseCodeProviderId,
        proxyStatus: museCodeProxy.status()
      ),
      usageLedger: usageTracker.snapshot(),
      skills: store.skills,
      plugins: store.plugins,
      quickPrompts: store.quickPrompts,
      siteAdapters: SiteAdaptersSnapshot(adapters: adapters, hasOverrides: !store.siteAdapterOverrides.isEmpty, overrideJson: ovJson),
      settings: store.settings,
      globalShortcutActive: true,
      globalShortcutError: nil,
      notice: notice,
      userDataDir: userDataDir.path,
      skillsDir: skillsDir.path,
      updateState: updateState,
      downloads: downloadItems,
      relayState: relayState,
      relayVaultStatus: relayVaultStatus
    )
  }

  @discardableResult
  func persistAndEmit() -> ManagerSnapshot {
    StorePersistence.saveAtomic(store, to: storeUrl)
    let snap = makeSnapshot()
    emitSnapshot(snap)
    return snap
  }

  func emitSnapshot(_ snap: ManagerSnapshot? = nil) {
    let s = snap ?? makeSnapshot()
    guard let data = try? JSONEncoder().encode(s),
          let json = String(data: data, encoding: .utf8) else { return }
    let js = "window.__museOnSnapshot && window.__museOnSnapshot(\(json));"
    uiWebView?.evaluateJavaScript(js, completionHandler: nil)
  }

  // MARK: - WKWebView Isolation & Probing

  private func effectiveSameProxyWarmLimit() -> Int {
    if store.settings.isolateSameProxyKeepAlive { return 1 }
    return max(1, min(MAX_WARM_VIEWS, store.settings.sameProxyWarmLimit))
  }

  private func normalizedProxyKey(for account: MuseAccountRecord) -> String {
    (account.proxyUrl ?? "").trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
  }

  private func normalizedProxyKey(forAccountId accountId: String) -> String {
    guard let acc = store.accounts.first(where: { $0.id == accountId }) else { return "" }
    return normalizedProxyKey(for: acc)
  }

  private func removeWarmEntry(_ accountId: String) {
    if let entry = warmPool.removeValue(forKey: accountId) {
      // Remember the chat this container was on before evicting it, so the
      // next cold load returns there instead of the home page.
      rememberAccountUrl(accountId, entry.webView.url)
      if let known = validatedMuseRestoreUrl(entry.lastKnownUrl) {
        lastKnownAccountUrls[accountId] = known
      }
      entry.suspendTask?.cancel()
      entry.suspendTask = nil
      entry.restoreTask?.cancel()
      entry.restoreTask = nil
      restoreInProgressIds.remove(accountId)
      errorBoundaryFirstSeenMs.removeValue(forKey: accountId)
      errorBoundaryExhaustedUntilMs.removeValue(forKey: accountId)
      errorBoundaryProbeFailures.removeValue(forKey: accountId)
      restoreGeneration[accountId] = (restoreGeneration[accountId] ?? 0) + 1
      entry.webView.stopLoading()
      entry.webView.removeFromSuperview()
    }
  }

  /// Enforces the per-proxy-group warm cap using LRU eviction (always keeping target, active account, and busy group members).
  private func releaseSameProxyPeers(for target: MuseAccountRecord, reservingNewSlot: Bool = false) {
    let limit = effectiveSameProxyWarmLimit()
    let tp = normalizedProxyKey(for: target)
    let targetPresent = warmPool[target.id] != nil
    let extraSlot = (reservingNewSlot && !targetPresent) ? 1 : 0

    while true {
      let groupIds = warmPool.keys.filter { normalizedProxyKey(forAccountId: $0) == tp }
      if groupIds.count + extraSlot <= limit { break }
      let evictable = groupIds
        .filter { $0 != target.id && $0 != activeAccountId && !busyMembers.contains("muse:\($0)") }
        .compactMap { warmPool[$0] }
        .min(by: { $0.lastUsedMs < $1.lastUsedMs })
      guard let victim = evictable else { break }
      removeWarmEntry(victim.accountId)
    }
  }

  func ensureAccountView(
    _ accountId: String,
    foreground: Bool,
    initialCookies: [CookieSpec]? = nil,
    clearBeforeImport: Bool = false
  ) async throws -> WarmMuseView {
    guard let acc = store.accounts.first(where: { $0.id == accountId }) else { throw AppError("Account not found") }
    if let existing = warmPool[accountId], initialCookies == nil {
      rememberAccountUrl(accountId, existing.webView.url)
      if foreground && !existing.isForeground && existing.backgroundedAtMs == 0 {
        // Prewarmed/background container never stamped as backgrounded:
        // its idle time runs from when it was last used.
        existing.backgroundedAtMs = existing.lastUsedMs
      }
      existing.lastUsedMs = nowMs()
      if foreground { releaseSameProxyPeers(for: acc, reservingNewSlot: false) }
      return existing
    }
    removeWarmEntry(accountId)
    releaseSameProxyPeers(for: acc, reservingNewSlot: true)
    if warmPool.count >= MAX_WARM_VIEWS {
      if let oldest = warmPool.values
        .filter({ $0.accountId != accountId && $0.accountId != activeAccountId && $0.accountId != splitSecondaryAccountId && !busyMembers.contains("muse:\($0.accountId)") })
        .min(by: { $0.lastUsedMs < $1.lastUsedMs }) {
        removeWarmEntry(oldest.accountId)
      }
    }
    let entry = WarmMuseView(accountId: accountId, account: acc, frame: currentStageFrame(), controller: self)
    warmPool[accountId] = entry
    entry.webView.isHidden = false
    if foreground {
      entry.isForeground = true
      containerView.addSubview(entry.webView, positioned: .above, relativeTo: uiWebView)
    } else {
      entry.isForeground = false
      containerView.addSubview(entry.webView, positioned: .below, relativeTo: uiWebView)
    }

    if clearBeforeImport {
      await entry.dataStore.removeData(ofTypes: WKWebsiteDataStore.allWebsiteDataTypes(), modifiedSince: .distantPast)
    }
    if let cookies = initialCookies, !cookies.isEmpty {
      for spec in cookies {
        if let hc = makeHTTPCookie(from: spec) {
          await entry.dataStore.httpCookieStore.setCookie(hc)
        }
      }
    }

    // Cold load returns to the remembered chat for this account. A fresh
    // cookie import / session clear starts at home instead, since the
    // remembered chat may belong to the previous identity.
    let isFreshSession = clearBeforeImport || !(initialCookies ?? []).isEmpty
    if isFreshSession {
      lastKnownAccountUrls.removeValue(forKey: accountId)
    }
    let startUrl = isFreshSession ? museHomeUrl : (lastKnownAccountUrls[accountId] ?? museHomeUrl)
    entry.lastKnownUrl = validatedMuseRestoreUrl(startUrl)
    if foreground {
      accountErrors.removeValue(forKey: accountId)
      restoreCooldownUntilMs.removeValue(forKey: accountId)
    }
    entry.webView.load(URLRequest(url: startUrl))
    layoutWebViews()
    return entry
  }

  private func hasSameProxyWarmConflict(for account: MuseAccountRecord) -> Bool {
    let limit = effectiveSameProxyWarmLimit()
    let tp = normalizedProxyKey(for: account)
    var count = warmPool.keys.filter { $0 != account.id && normalizedProxyKey(forAccountId: $0) == tp }.count
    if let activeId = activeAccountId,
       activeId != account.id,
       warmPool[activeId] == nil,
       normalizedProxyKey(forAccountId: activeId) == tp {
      count += 1
    }
    return count >= limit
  }

  /// Gently prewarms authenticated cold accounts into `warmPool` only when background hibernation is disabled
  /// (when `pauseBackgroundConnections` is on, accounts load on-demand to keep RAM footprint low).
  private func prewarmEligibleColdAccounts() async {
    guard !prewarmInflight && !isQuitting else { return }
    guard !store.settings.pauseBackgroundConnections else { return }
    prewarmInflight = true
    defer { prewarmInflight = false }

    let candidates = store.accounts.filter { acc in
      acc.authState != "logged_out" && warmPool[acc.id] == nil
    }
    for acc in candidates {
      if isQuitting || warmPool.count >= MAX_WARM_VIEWS { break }
      if warmPool[acc.id] != nil { continue }
      if hasSameProxyWarmConflict(for: acc) { continue }
      _ = try? await ensureAccountView(acc.id, foreground: false)
      emitSnapshot()
      try? await Task.sleep(nanoseconds: 1_200_000_000)
    }
  }

  /// Evicts idle background WKWebViews to release OS WebContent RAM while keeping cookies/session persisted on disk.
  @discardableResult
  private func reclaimIdleBackgroundViews(forceAll: Bool = false) -> Int {
    if !forceAll && !store.settings.pauseBackgroundConnections { return 0 }
    let now = nowMs()
    let idleThresholdMs: Int64 = forceAll ? 0 : Self.idleRestoreThresholdMs
    var toEvict: [String] = []
    for (accId, entry) in warmPool {
      if accId == activeAccountId || accId == splitSecondaryAccountId { continue }
      if entry.isForeground { continue }
      if busyMembers.contains("muse:\(accId)") { continue }
      if (relayActiveUntilMs[accId] ?? 0) > now { continue }
      if syncingAccountIds.contains(accId) { continue }
      let bot = accountBotStates[accId] ?? "idle"
      if !forceAll && (bot == "working" || bot == "needs_auth") { continue }
      if forceAll || (now - entry.lastUsedMs >= idleThresholdMs) {
        toEvict.append(accId)
      }
    }
    for id in toEvict {
      removeWarmEntry(id)
    }
    if !toEvict.isEmpty {
      layoutWebViews()
      emitSnapshot()
    }
    return toEvict.count
  }

  func syncPluginsToView(_ entry: WarmMuseView) async {
    let autoPl = store.plugins.first(where: { $0.id == "builtin-auto-approve" })
    let autoEnabled = store.settings.autoApprove || (autoPl?.enabled ?? false)
    let preferSingleAllow = autoPl?.config["preferSingleAllow"]?.boolValue ?? true
    let allowAllPermissions = autoPl?.config["allowAllPermissions"]?.boolValue ?? false
    let cooldownMs = autoPl?.config["cooldownMs"]?.intValue ?? 4000
    let extraDanger = autoPl?.config["extraDangerKeywords"]?.stringValue ?? ""

    let slashPl = store.plugins.first(where: { $0.id == "builtin-quick-skill-palette" })
    let slashEnabled = slashPl?.enabled ?? true
    var slashItems: [PluginSlashCommand] = []
    if slashEnabled {
      for sk in store.skills where sk.enabled && sk.scope != "group_chat" {
        slashItems.append(PluginSlashCommand(command: sk.slug, title: sk.name, description: sk.description, template: sk.content))
      }
      for pl in store.plugins where pl.enabled {
        if let cmds = pl.slashCommands { slashItems.append(contentsOf: cmds) }
      }
    }

    let cssBlocks = store.plugins.filter { $0.enabled && !($0.customCss ?? "").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }.compactMap(\.customCss).joined(separator: "\n")

    let js = """
    (() => {
      window.__museAutoApprove = \(autoEnabled ? "true" : "false");
      window.__museAutoApprovePreferAlways = \(preferSingleAllow ? "false" : "true");
      window.__museAutoApproveAllPermissions = \(allowAllPermissions ? "true" : "false");
      window.__museAutoApproveCooldownMs = \(cooldownMs);
      window.__museAutoApproveExtraDanger = \(MuseScripts.jsonString(extraDanger));
      window.__museSlashEnabled = \(slashEnabled ? "true" : "false");
      window.__museSlashItems = \(MuseScripts.jsonString(slashItems));
      let st = document.getElementById('__muse_plugin_css__');
      if (!st) { st = document.createElement('style'); st.id = '__muse_plugin_css__'; (document.head || document.documentElement).appendChild(st); }
      st.textContent = \(MuseScripts.jsonString(cssBlocks));
    })();
    """
    _ = try? await entry.webView.evaluateJavaScript(js)
  }

  func syncPluginsToAllViews() async {
    for entry in warmPool.values { await syncPluginsToView(entry) }
  }

  private func writeCookies(_ cookies: [CookieSpec], toAccountId accountId: String) async -> Int {
    let uuid = deterministicDataStoreUUID(for: accountId)
    let dataStore = warmPool[accountId]?.dataStore ?? WKWebsiteDataStore(forIdentifier: uuid)
    var count = 0
    for spec in cookies where isMuseAllowedCookieDomain(spec.domain) {
      if let hc = makeHTTPCookie(from: spec) {
        await dataStore.httpCookieStore.setCookie(hc)
        count += 1
      }
    }
    return count
  }

  private func readCookies(fromAccountId accountId: String) async -> [CookieSpec] {
    let uuid = deterministicDataStoreUUID(for: accountId)
    let dataStore = warmPool[accountId]?.dataStore ?? WKWebsiteDataStore(forIdentifier: uuid)
    let all = await dataStore.httpCookieStore.allCookies()
    return all.filter { isMuseAllowedCookieDomain($0.domain) }.map(cookieSpec(from:))
  }

  func isWarmViewCurrent(_ accountId: String, view: WarmMuseView) -> Bool {
    warmPool[accountId] === view
  }

  func isActiveAccount(_ accountId: String) -> Bool {
    activeAccountId == accountId
  }

  func accountMissingQuotaOrEmail(_ accountId: String) -> Bool {
    guard let acc = store.accounts.first(where: { $0.id == accountId }) else { return false }
    return acc.authState != "logged_out" && (acc.quotaDetail == nil || acc.email == nil || acc.avatarUrl == nil)
  }

  private func refreshAllCookieExpiries() async {
    var changed = false
    for idx in store.accounts.indices {
      let accId = store.accounts[idx].id
      if store.accounts[idx].authState == "logged_out" { continue }
      let cookies = await readCookies(fromAccountId: accId)
      if store.accounts[idx].email == nil, let hint = extractEmailHintFromCookies(cookies) {
        store.accounts[idx].email = hint
        if store.accounts[idx].autoAlias || isAutoGeneratedAccountAlias(store.accounts[idx].alias) {
          store.accounts[idx].alias = hint
        }
        changed = true
      }
      let exp = summarizeCookieExpiry(cookies)
      let expChanged: Bool = {
        switch (store.accounts[idx].cookieExpiresAtMs, exp.expiresAtMs) {
        case (nil, nil): return false
        case let (a?, b?): return abs(a - b) >= 3_600_000
        default: return true
        }
      }()
      if expChanged || store.accounts[idx].cookieSessionOnly != exp.sessionOnly {
        store.accounts[idx].cookieExpiresAtMs = exp.expiresAtMs
        store.accounts[idx].cookieSessionOnly = exp.sessionOnly
        changed = true
      }
    }
    if changed { persistAndEmit() }
  }

  func probeAccountView(_ accountId: String, forceQuota: Bool, customWebView: WKWebView? = nil) async {
    guard let targetWv = customWebView ?? warmPool[accountId]?.webView,
          store.accounts.contains(where: { $0.id == accountId }) else { return }
    if customWebView == nil {
      // Opportunistically track SPA navigation to the current chat.
      rememberAccountUrl(accountId, targetWv.url)
    }

    let warmEntryForWake = (customWebView == nil && forceQuota) ? warmPool[accountId] : nil
    if let warmEntryForWake, warmEntryForWake.bgSuspended {
      setBackgroundSuspended(warmEntryForWake, false)
    }
    defer {
      if let warmEntryForWake, !warmEntryForWake.isForeground, store.settings.pauseBackgroundConnections {
        scheduleBackgroundHibernate(for: warmEntryForWake, delaySeconds: 2.0)
      }
    }

    if forceQuota {
      let triggerJs = """
      (() => {
        try {
          if (typeof window.__museVerifySession === 'function') window.__museVerifySession(true);
          if (typeof window.__museRefreshIdentity === 'function') window.__museRefreshIdentity();
          if (typeof window.__museRefreshBackendQuota === 'function') window.__museRefreshBackendQuota(true);
        } catch (_) {}
      })();
      """
      _ = try? await targetWv.evaluateJavaScript(triggerJs)
      // Wait up to ~3.6s until backend quota settles (handles proxy latency cleanly)
      for _ in 0..<5 {
        try? await Task.sleep(nanoseconds: 720_000_000)
        let ready = (try? await targetWv.evaluateJavaScript("Boolean(window.__museQuotaDetail && !window.__museQuotaInflight)")) as? Bool ?? false
        if ready { break }
      }
    }

    guard let raw = (try? await targetWv.evaluateJavaScript(MuseScripts.identityProbeJs)) as? String,
          let data = raw.data(using: .utf8),
          let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
          let idx = store.accounts.firstIndex(where: { $0.id == accountId }) else { return }

    var changed = false
    var transientChanged = false
    let pageErr = (obj["pageError"] as? String) ?? ""
    if !pageErr.isEmpty {
      // While a restore sequence is running, it owns error surfacing:
      // only show an error once its bounded retries are exhausted.
      if !restoreInProgressIds.contains(accountId), accountErrors[accountId] != pageErr {
        accountErrors[accountId] = pageErr
        transientChanged = true
      }
    } else if restoreInProgressIds.contains(accountId)
      || (errorBoundaryExhaustedUntilMs[accountId] ?? 0) > nowMs() {
      // A running restore sequence owns error surfacing, and an exhausted
      // error-boundary sequence's error stays surfaced through its
      // cooldown (the identity probe cannot see that page: it has no
      // retry button to corroborate an error).
    } else if accountErrors.removeValue(forKey: accountId) != nil {
      transientChanged = true
    }

    if let typed = obj["typed"] as? String, !typed.isEmpty {
      typedEmailHints[accountId] = typed
    }

    let nextBotStatus = (obj["botStatus"] as? String) ?? "idle"
    if updateBotStatus(accountId, nextStatus: nextBotStatus, allowNotify: customWebView == nil) {
      transientChanged = true
    }
    if let cnt = (obj["autoApproveCount"] as? NSNumber)?.intValue, cnt >= 0 {
      if accountAutoApproveCounts[accountId] != cnt {
        accountAutoApproveCounts[accountId] = cnt
        transientChanged = true
      }
    }
    if let vHit = obj["videoLimitHit"] as? Bool {
      let had = accountVideoLimitHits.contains(accountId)
      if vHit && !had { accountVideoLimitHits.insert(accountId); transientChanged = true }
      else if !vHit && had { accountVideoLimitHits.remove(accountId); transientChanged = true }
    }

    if (obj["loggedOut"] as? Bool) == true {
      if store.accounts[idx].authState != "logged_out" {
        store.accounts[idx].authState = "logged_out"
        store.accounts[idx].quotaText = nil
        store.accounts[idx].quotaPercent = nil
        store.accounts[idx].quotaDetail = nil
        store.accounts[idx].cookieExpiresAtMs = nil
        store.accounts[idx].cookieSessionOnly = false
        changed = true
      }
    } else if (obj["auth"] as? Bool) == true {
      if store.accounts[idx].authState != "authenticated" {
        store.accounts[idx].authState = "authenticated"
        changed = true
      }
      if isPendingLoginAlias(store.accounts[idx].alias) {
        let fallback = pendingLoginFallbackAlias(store.accounts[idx].alias)
        store.accounts[idx].alias = store.accounts[idx].email ?? typedEmailHints[accountId] ?? store.accounts[idx].displayName ?? fallback
        store.accounts[idx].autoAlias = true
        changed = true
      }
    }

    let emailAuthoritative = (obj["emailAuthoritative"] as? Bool) == true
    let typedEmail = ((obj["auth"] as? Bool) == true) ? typedEmailHints[accountId] : nil
    let detectedEmail = (obj["email"] as? String).flatMap { $0.isEmpty ? nil : $0 } ?? typedEmail
    let isAuthoritative = emailAuthoritative || (typedEmail != nil && detectedEmail == typedEmail)
    if let email = detectedEmail {
      // Never let a non-authoritative scrape from muse.ai overwrite an already-known account email!
      // Only fill when email is missing, OR when the source is truly authoritative (Meta Accounts Center / login form)
      // and the user has not manually locked a custom email in account settings.
      let canUpdate = (store.accounts[idx].email == nil) || (isAuthoritative && !store.accounts[idx].emailLocked)
      if canUpdate && store.accounts[idx].email != email {
        store.accounts[idx].email = email
        if store.accounts[idx].autoAlias || isAutoGeneratedAccountAlias(store.accounts[idx].alias) {
          store.accounts[idx].alias = email
          store.accounts[idx].autoAlias = true
        }
        changed = true
      }
    }
    if let dn = obj["displayName"] as? String, !dn.isEmpty, store.accounts[idx].displayName != dn {
      store.accounts[idx].displayName = dn
      if (store.accounts[idx].autoAlias || isPendingLoginAlias(store.accounts[idx].alias)) && store.accounts[idx].email == nil {
        store.accounts[idx].alias = dn
      }
      changed = true
    }
    if let av = obj["avatar"] as? String, !av.isEmpty, store.accounts[idx].avatarUrl != av {
      store.accounts[idx].avatarUrl = av
      changed = true
    }
    if let qdObj = obj["quotaDetail"], !(qdObj is NSNull),
       let qdData = try? JSONSerialization.data(withJSONObject: qdObj),
       let qd = try? JSONDecoder().decode(QuotaDetail.self, from: qdData) {
      if store.accounts[idx].quotaDetail != qd {
        store.accounts[idx].quotaDetail = qd
        store.accounts[idx].quotaText = (obj["quotaText"] as? String) ?? qd.planValue
        store.accounts[idx].quotaPercent = obj["quotaPct"] as? Int
        store.accounts[idx].lastSyncedAtMs = nowMs()
        if let usedPct = qd.planUsedPercent {
          _ = usageTracker.recordMuseQuota(accountId: accountId, alias: store.accounts[idx].alias, usedPercent: usedPct)
        }
        changed = true
        let updatedAcc = store.accounts[idx]
        Task { @MainActor [weak self] in
          await self?.maybeAutoRelayForAccount(updatedAcc)
        }
      }
    } else if let qt = obj["quotaText"] as? String, !qt.isEmpty, qt != "Syncing quota…", store.accounts[idx].quotaDetail == nil {
      if store.accounts[idx].quotaText != qt {
        store.accounts[idx].quotaText = qt
        store.accounts[idx].quotaPercent = obj["quotaPct"] as? Int
        changed = true
      }
    }

    let cookies = await readCookies(fromAccountId: accountId)
    if store.accounts[idx].email == nil, let hint = extractEmailHintFromCookies(cookies) {
      store.accounts[idx].email = hint
      if store.accounts[idx].autoAlias || isAutoGeneratedAccountAlias(store.accounts[idx].alias) {
        store.accounts[idx].alias = hint
      }
      changed = true
    }

    if store.accounts[idx].authState != "logged_out" {
      let exp = summarizeCookieExpiry(cookies)
      let expChanged: Bool = {
        switch (store.accounts[idx].cookieExpiresAtMs, exp.expiresAtMs) {
        case (nil, nil): return false
        case let (a?, b?): return abs(a - b) >= 3_600_000
        default: return true
        }
      }()
      if expChanged || store.accounts[idx].cookieSessionOnly != exp.sessionOnly {
        store.accounts[idx].cookieExpiresAtMs = exp.expiresAtMs
        store.accounts[idx].cookieSessionOnly = exp.sessionOnly
        changed = true
      }
    }
    if changed { persistAndEmit() }
    else if transientChanged { emitSnapshot() }

    if store.accounts[idx].authState == "authenticated" && store.accounts[idx].email == nil {
      scheduleSilentMetaEmailProbe(accountId: accountId, cookies: cookies)
    }
  }

  /// Syncs a cold (not in warmPool) Muse account via a short-lived off-screen hidden WKWebView
  /// sharing that account's isolated WKWebsiteDataStore + proxy, so ALL accounts show live quota/email/avatar!
  private func syncColdAccountInBackground(_ accountId: String) async {
    guard warmPool[accountId] == nil,
          let acc = store.accounts.first(where: { $0.id == accountId }),
          acc.authState != "logged_out" else { return }

    syncingAccountIds.insert(accountId)
    emitSnapshot()
    defer {
      syncingAccountIds.remove(accountId)
      emitSnapshot()
    }

    let uuid = deterministicDataStoreUUID(for: accountId)
    let ds = WKWebsiteDataStore(forIdentifier: uuid)
    if let proxyUrl = acc.proxyUrl, let proxyCfg = makeProxyConfiguration(from: proxyUrl) {
      ds.proxyConfigurations = [proxyCfg]
    } else {
      ds.proxyConfigurations = []
    }
    let cfg = WKWebViewConfiguration()
    cfg.websiteDataStore = ds
    let ucc = WKUserContentController()
    if let tz = acc.timezone, !tz.isEmpty {
      ucc.addUserScript(WKUserScript(source: MuseScripts.timezoneOverrideJs(tz), injectionTime: .atDocumentStart, forMainFrameOnly: false))
    }
    ucc.addUserScript(WKUserScript(source: MuseScripts.runtimeInitJs, injectionTime: .atDocumentStart, forMainFrameOnly: true))
    cfg.userContentController = ucc

    let tempWv = WKWebView(frame: NSRect(x: -2400, y: -2400, width: 1024, height: 768), configuration: cfg)
    tempWv.isHidden = true
    tempWv.customUserAgent = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15"
    containerView.addSubview(tempWv)
    defer {
      tempWv.stopLoading()
      tempWv.removeFromSuperview()
    }

    tempWv.load(URLRequest(url: URL(string: "https://muse.ai/")!))

    // Wait for page hydration & Turbopack quota fetch (up to ~14s max, exits immediately once quotaDetail arrives)
    for attempt in 0..<10 {
      try? await Task.sleep(nanoseconds: attempt == 0 ? 2_200_000_000 : 1_300_000_000)
      if isQuitting || warmPool[accountId] != nil { break }
      let shouldForce = (attempt == 1 || attempt == 4)
      await probeAccountView(accountId, forceQuota: shouldForce, customWebView: tempWv)
      guard let cur = store.accounts.first(where: { $0.id == accountId }) else { break }
      if cur.authState == "logged_out" { break }
      if cur.quotaDetail != nil && cur.avatarUrl != nil { break }
    }
  }

  private func syncMissingColdAccounts() async {
    guard !coldSyncInflight else { return }
    coldSyncInflight = true
    defer { coldSyncInflight = false }

    let targets = store.accounts
      .filter { $0.authState != "logged_out" && warmPool[$0.id] == nil && ($0.quotaDetail == nil || $0.avatarUrl == nil || $0.email == nil) }
      .map(\.id)
    for id in targets {
      if isQuitting { break }
      await syncColdAccountInBackground(id)
      try? await Task.sleep(nanoseconds: 800_000_000)
    }
  }

  private func refreshAllAccounts(includeCold: Bool) async {
    await refreshAllCookieExpiries()
    for id in Array(warmPool.keys) {
      if isQuitting { break }
      syncingAccountIds.insert(id)
      emitSnapshot()
      await probeAccountView(id, forceQuota: true)
      syncingAccountIds.remove(id)
      emitSnapshot()
      try? await Task.sleep(nanoseconds: 600_000_000)
    }
    if includeCold && !coldSyncInflight {
      coldSyncInflight = true
      defer { coldSyncInflight = false }
      let coldAccounts = store.accounts.filter { $0.authState != "logged_out" && warmPool[$0.id] == nil }
      for acc in coldAccounts {
        if isQuitting { break }
        if !hasSameProxyWarmConflict(for: acc) && warmPool.count < MAX_WARM_VIEWS {
          syncingAccountIds.insert(acc.id)
          emitSnapshot()
          _ = try? await ensureAccountView(acc.id, foreground: false)
          try? await Task.sleep(nanoseconds: 2_200_000_000)
          if !isQuitting {
            await probeAccountView(acc.id, forceQuota: true)
          }
          syncingAccountIds.remove(acc.id)
          emitSnapshot()
        } else {
          await syncColdAccountInBackground(acc.id)
        }
        try? await Task.sleep(nanoseconds: 600_000_000)
      }
    }
  }

  private func scheduleSilentMetaEmailProbe(accountId: String, cookies: [CookieSpec]) {
    guard !metaEmailProbeInflight.contains(accountId) else { return }
    let now = nowMs()
    if let prev = metaEmailProbedAtMs[accountId], now - prev < 180_000 { return }
    let hasMetaCookies = cookies.contains { hostMatchesDomain($0.domain, "meta.com") }
    guard hasMetaCookies else { return }
    guard let acc = store.accounts.first(where: { $0.id == accountId }) else { return }

    metaEmailProbeInflight.insert(accountId)
    metaEmailProbedAtMs[accountId] = now

    Task { @MainActor [weak self] in
      guard let self else { return }
      defer { self.metaEmailProbeInflight.remove(accountId) }

      let uuid = deterministicDataStoreUUID(for: accountId)
      let ds = self.warmPool[accountId]?.dataStore ?? WKWebsiteDataStore(forIdentifier: uuid)
      if let proxyUrl = acc.proxyUrl, let proxyCfg = makeProxyConfiguration(from: proxyUrl) {
        ds.proxyConfigurations = [proxyCfg]
      }
      let cfg = WKWebViewConfiguration()
      cfg.websiteDataStore = ds
      let tempWv = WKWebView(frame: NSRect(x: -2000, y: -2000, width: 800, height: 600), configuration: cfg)
      tempWv.isHidden = true
      tempWv.customUserAgent = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15"
      self.containerView.addSubview(tempWv)
      defer {
        tempWv.stopLoading()
        tempWv.removeFromSuperview()
      }

      tempWv.load(URLRequest(url: URL(string: "https://accountscenter.meta.com/")!))

      for attempt in 0..<15 {
        try? await Task.sleep(nanoseconds: attempt == 0 ? 1_000_000_000 : 700_000_000)
        guard let curIdx = self.store.accounts.firstIndex(where: { $0.id == accountId }),
              self.store.accounts[curIdx].email == nil else { break }
        guard let raw = (try? await tempWv.evaluateJavaScript(MuseScripts.identityProbeJs)) as? String,
              let data = raw.data(using: .utf8),
              let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { continue }
        if (obj["loggedOut"] as? Bool) == true { break }
        if let email = obj["email"] as? String, !email.isEmpty {
          self.store.accounts[curIdx].email = email
          if self.store.accounts[curIdx].autoAlias || isAutoGeneratedAccountAlias(self.store.accounts[curIdx].alias) {
            self.store.accounts[curIdx].alias = email
            self.store.accounts[curIdx].autoAlias = true
          }
          self.persistAndEmit()
          break
        }
      }
    }
  }

  private func updateBotStatus(_ accountId: String, nextStatus: String, allowNotify: Bool) -> Bool {
    let prev = accountBotStates[accountId] ?? "idle"
    guard prev != nextStatus else { return false }
    accountBotStates[accountId] = nextStatus
    updateTrayTooltip()
    if prev == "working" && nextStatus == "idle",
       !activeMemberTurns.contains("muse:\(accountId)"),
       let alias = store.accounts.first(where: { $0.id == accountId })?.alias,
       let entry = warmPool[accountId], entry.ready {
      Task { @MainActor [weak self] in
        guard let self else { return }
        if let raw = (try? await entry.webView.evaluateJavaScript(MuseScripts.relayReadChatJs)) as? String,
           let obj = try? JSONSerialization.jsonObject(with: Data(raw.utf8)) as? [String: Any],
           let msgs = obj["messages"] as? [[String: Any]] {
          let lastAssistant = (msgs.last(where: { ($0["role"] as? String) == "assistant" })?["content"] as? String) ?? ""
          let lastUser = (msgs.last(where: { ($0["role"] as? String) == "user" })?["content"] as? String) ?? ""
          if !lastAssistant.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            self.usageTracker.recordMuseTurn(accountId: accountId, alias: alias, inputText: lastUser, outputText: lastAssistant)
            self.emitSnapshot()
          }
        }
      }
    }
    if allowNotify {
      let isBackgroundOrHidden = (accountId != activeAccountId) || !NSApp.isActive || !(window?.isVisible ?? true)
      if isBackgroundOrHidden, let alias = store.accounts.first(where: { $0.id == accountId })?.alias {
        if prev == "working" && nextStatus == "idle" {
          postDesktopNotification(title: "Muse task completed", body: "“\(alias)” has finished replying; click to view", accountId: accountId)
        } else if nextStatus == "needs_auth" {
          postDesktopNotification(title: "Muse waiting for confirmation / approval", body: "“\(alias)” is waiting for execution approval; click to handle it", accountId: accountId)
        }
      }
    }
    return true
  }

  private func updateTrayTooltip() {
    let pendingCount = accountBotStates.values.filter { $0 == "needs_auth" }.count
    statusItem?.button?.toolTip = pendingCount > 0 ? "Muse Manager · \(pendingCount) account(s) waiting for confirmation" : "Muse Manager"
  }

  private func probeBackgroundBotStatus(_ accountId: String) async {
    guard let entry = warmPool[accountId], entry.ready else { return }
    guard let raw = (try? await entry.webView.evaluateJavaScript(MuseScripts.lightBotStatusProbeJs)) as? String else { return }
    let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
    var st = ""
    var cnt: Int? = nil
    if trimmed.hasPrefix("{"), let data = trimmed.data(using: .utf8), let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any] {
      if let s = obj["status"] as? String { st = s }
      if let n = (obj["autoApproveCount"] as? NSNumber)?.intValue, n >= 0 { cnt = n }
    } else {
      st = trimmed
    }
    let validStatuses: Set<String> = ["idle", "working", "needs_auth"]
    var changed = false
    if validStatuses.contains(st) {
      changed = updateBotStatus(accountId, nextStatus: st, allowNotify: true)
    }
    if let cnt, accountAutoApproveCounts[accountId] != cnt {
      accountAutoApproveCounts[accountId] = cnt
      changed = true
    }
    if changed {
      emitSnapshot()
    }
  }

  private func startTimers() {
    probeTimer?.invalidate()
    // 1s fast error-boundary watchdog (see errorBoundaryGraceMs): the
    // exact error page reloads within ~1-2s instead of waiting for the
    // 5s probe tick plus grace. Bounded recovery; healthy/draft/auth
    // pages are never reloaded.
    errorWatchdogTimer?.invalidate()
    errorWatchdogTimer = Timer.scheduledTimer(withTimeInterval: 1.0, repeats: true) { [weak self] _ in
      Task { @MainActor in
        await self?.checkForegroundErrorBoundaryWatchdog()
      }
    }
    probeIdleTickCount = 0
    probeTimer = Timer.scheduledTimer(withTimeInterval: 5.0, repeats: true) { [weak self] _ in
      Task { @MainActor in
        guard let self else { return }
        let windowHidden = (self.window == nil) || !self.window.isVisible || self.window.isMiniaturized
        let autoApproveActive = self.store.settings.autoApprove
          || self.store.plugins.contains(where: { $0.id == "builtin-auto-approve" && $0.enabled })
        let hasActiveWork = autoApproveActive
          || !self.activeGroupTasks.isEmpty
          || self.accountBotStates.values.contains(where: { $0 == "working" || $0 == "needs_auth" })
        if windowHidden && !hasActiveWork {
          self.probeIdleTickCount += 1
          if self.probeIdleTickCount % 4 != 0 {
            return
          }
        } else {
          self.probeIdleTickCount = 0
        }
        // Watchdog first, before the heavier identity probe, and also on
        // throttled hidden-window ticks (every ~20s) so an account left
        // active in a minimized window is already recovered on return.
        await self.checkForegroundErrorBoundaryWatchdog()
        if let id = self.activeAccountId, self.warmPool[id] != nil {
          await self.probeAccountView(id, forceQuota: false)
        }
        // Lightweight (<1ms, zero network) check on ALL ready background warm views so pending approvals are NEVER missed!
        for (bgId, entry) in self.warmPool where bgId != self.activeAccountId && entry.ready {
          await self.probeBackgroundBotStatus(bgId)
        }
        self.reclaimIdleBackgroundViews(forceAll: false)
      }
    }
    restartSilentSyncTimer()
    restartUpdateCheckTimer()
    restartRelayVaultTimer()
  }

  private func restartRelayVaultTimer() {
    relayVaultTimer?.invalidate()
    relayVaultTimer = nil
    relayVaultTimer = Timer.scheduledTimer(withTimeInterval: 60.0, repeats: true) { [weak self] _ in
      Task { @MainActor [weak self] in
        guard let self, !self.isQuitting else { return }
        await self.tickRelayVaultAutomation()
      }
    }
  }

  private func restartUpdateCheckTimer() {
    updateCheckTimer?.invalidate()
    updateCheckTimer = nil
    guard store.settings.autoCheckUpdates else { return }
    // Poll silently every 30 minutes so long-running sessions notice new releases within half an hour
    updateCheckTimer = Timer.scheduledTimer(withTimeInterval: 1800.0, repeats: true) { [weak self] _ in
      Task { @MainActor [weak self] in
        guard let self, !self.isQuitting, self.store.settings.autoCheckUpdates else { return }
        await self.performUpdateCheck(silent: true)
      }
    }
  }

  /// Picks the authenticated Muse account with the most remaining quota (base quota preferred, extra quota fallback).
  private func bestQuotaAccount(excluding excludedId: String?) -> MuseAccountRecord? {
    let candidates = store.accounts.filter { acc in
      acc.id != excludedId && acc.authState != "logged_out" && accountErrors[acc.id] == nil
    }
    guard !candidates.isEmpty else { return nil }
    func score(_ acc: MuseAccountRecord) -> (Int, Int, Int) {
      // Lower tuple is better: (tier: 0=base available, 1=extra fallback, 2=unknown/depleted, pct, extraPct)
      if let d = acc.quotaDetail {
        if d.planValue.lowercased().contains("unlimited") || d.planValue.contains("∞") { return (0, 0, 0) }
        if let p = d.planUsedPercent {
          if p < 100 { return (0, p, d.extraUsedPercent ?? 50) }
          if let e = d.extraUsedPercent, e < 100 { return (1, e, 100) }
          return (2, 100, 100)
        }
        return (0, 45, 50)
      }
      if let pct = acc.quotaPercent {
        // quotaPercent is remaining%
        let used = max(0, min(100, 100 - pct))
        return (used < 100 ? 0 : 2, used, 50)
      }
      return (1, 50, 50)
    }
    return candidates.min { a, b in score(a) < score(b) }
  }

  private func normalizeTags(_ raw: Any?) -> [String] {
    var list: [String] = []
    if let arr = raw as? [String] {
      list = arr
    } else if let str = raw as? String {
      list = str.components(separatedBy: CharacterSet(charactersIn: ",，、;；"))
    }
    var out: [String] = []
    var seen: Set<String> = []
    for item in list {
      let clean = String(item.trimmingCharacters(in: .whitespacesAndNewlines).prefix(16))
      if !clean.isEmpty && !seen.contains(clean.lowercased()) {
        seen.insert(clean.lowercased())
        out.append(clean)
        if out.count >= 6 { break }
      }
    }
    return out
  }

  private func restartSilentSyncTimer() {
    silentSyncTimer?.invalidate()
    silentSyncTimer = nil
    let mins = store.settings.silentSyncIntervalMins
    let keepPl = store.plugins.first(where: { $0.id == "builtin-quota-keepalive" })
    guard mins > 0 && (keepPl?.enabled ?? true) else { return }
    silentSyncTimer = Timer.scheduledTimer(withTimeInterval: TimeInterval(mins * 60), repeats: true) { [weak self] _ in
      Task { @MainActor in
        guard let self else { return }
        await self.refreshAllAccounts(includeCold: true)
      }
    }
  }

  // MARK: - Account Operations

  func selectAccount(_ accountId: String) async throws -> ManagerSnapshot {
    guard let acc = store.accounts.first(where: { $0.id == accountId }) else { throw AppError("Account not found") }
    let prevActive = activeAccountId
    if splitSecondaryAccountId == accountId {
      splitSecondaryAccountId = (prevActive != nil && prevActive != accountId) ? prevActive : nil
    }
    activeAccountId = accountId
    store.lastActiveAccountId = accountId
    activeSection = "accounts"
    notice = nil

    if let prevActive, prevActive != accountId, let prevEntry = warmPool[prevActive] {
      rememberAccountUrl(prevActive, prevEntry.webView.url)
    }
    // Manual select resets the retry budget and restore cooldown; layout
    // then wakes the view and, after a long idle, health-checks it.
    restoreCooldownUntilMs.removeValue(forKey: accountId)

    // Instant warm-hit path: flip visibility & resume media synchronously (<50ms, zero page reload!)
    if let existing = warmPool[accountId] {
      rememberAccountUrl(accountId, existing.webView.url)
      if !existing.isForeground && existing.backgroundedAtMs == 0 {
        existing.backgroundedAtMs = existing.lastUsedMs
      }
      existing.failRetryCount = 0
      existing.lastUsedMs = nowMs()
      releaseSameProxyPeers(for: acc)
      layoutWebViews()
      let snap = makeSnapshot()
      emitSnapshot(snap)
      StorePersistence.saveAtomic(store, to: storeUrl)
      Task { @MainActor [weak self] in
        guard let self, !self.isQuitting else { return }
        await self.probeAccountView(accountId, forceQuota: false)
      }
      return snap
    }

    // Cold miss path: spin up account view and immediately update UI, then gently prewarm peers in background
    _ = try await ensureAccountView(accountId, foreground: true)
    layoutWebViews()
    let snap = persistAndEmit()
    Task { @MainActor [weak self] in
      try? await Task.sleep(nanoseconds: 1_500_000_000)
      guard let self, !self.isQuitting else { return }
      await self.prewarmEligibleColdAccounts()
    }
    return snap
  }

  // MARK: - Chat Transfer (complete export to another account)

  /// Starts (or reuses) the Transfer job record reported to the mobile
  /// relay. The relay start handler creates the job before spawning the
  /// background task so relay.transferStatus is meaningful immediately;
  /// transferChatToAccount then reuses that same running job instead of
  /// minting a second id. A desktop-initiated transfer creates a fresh job.
  @discardableResult
  private func beginTransferJob(sourceId: String?, targetId: String, targetAlias: String?) -> TransferJobState {
    if var job = transferJob, job.status == "running", job.targetAccountId == targetId {
      if job.sourceAccountId == nil { job.sourceAccountId = sourceId }
      if job.targetAlias == nil { job.targetAlias = targetAlias }
      job.updatedAtMs = nowMs()
      transferJob = job
      return job
    }
    let job = TransferJobState(
      id: UUID().uuidString.lowercased(),
      status: "running",
      message: "Transfer: starting…",
      sourceAccountId: sourceId,
      targetAccountId: targetId,
      targetAlias: targetAlias,
      exportPath: nil,
      exportFilename: nil,
      startedAtMs: nowMs(),
      updatedAtMs: nowMs(),
      finishedAtMs: nil
    )
    transferJob = job
    return job
  }

  private func finishTransferJob(status: String, message: String) {
    guard var job = transferJob, job.status == "running" else { return }
    job.status = status
    job.message = message
    job.updatedAtMs = nowMs()
    job.finishedAtMs = nowMs()
    transferJob = job
  }

  private func noteTransferExport(path: String, filename: String) {
    guard var job = transferJob, job.status == "running" else { return }
    job.exportPath = path
    job.exportFilename = filename
    job.updatedAtMs = nowMs()
    transferJob = job
  }

  /// relay.transferStatus / relay.transferChat payload. Keys are always
  /// present (NSNull when unknown) so the phone sees a stable shape.
  private func transferJobPayload() -> [String: Any] {
    guard let job = transferJob else {
      return [
        "transferId": "",
        "status": "idle",
        "message": "",
        "sourceAccountId": NSNull(),
        "targetAccountId": NSNull(),
        "targetAlias": NSNull(),
        "exportPath": NSNull(),
        "exportFilename": NSNull(),
        "startedAtMs": NSNull(),
        "updatedAtMs": NSNull(),
        "finishedAtMs": NSNull(),
      ]
    }
    return [
      "transferId": job.id,
      "status": job.status,
      "message": job.message,
      "sourceAccountId": job.sourceAccountId.map { $0 as Any } ?? NSNull(),
      "targetAccountId": job.targetAccountId.map { $0 as Any } ?? NSNull(),
      "targetAlias": job.targetAlias.map { $0 as Any } ?? NSNull(),
      "exportPath": job.exportPath.map { $0 as Any } ?? NSNull(),
      "exportFilename": job.exportFilename.map { $0 as Any } ?? NSNull(),
      "startedAtMs": job.startedAtMs,
      "updatedAtMs": job.updatedAtMs,
      "finishedAtMs": job.finishedAtMs.map { $0 as Any } ?? NSNull(),
    ]
  }

  private func transferStage(_ message: String) {
    notice = message
    if var job = transferJob, job.status == "running" {
      job.message = message
      job.updatedAtMs = nowMs()
      transferJob = job
    }
    emitSnapshot()
  }

  private func transferFailure(_ message: String) -> AppError {
    notice = message
    finishTransferJob(status: "failed", message: message)
    emitSnapshot()
    return AppError(message)
  }

  private func transferJsonObject(_ raw: String) -> [String: Any] {
    (try? JSONSerialization.jsonObject(with: Data(raw.utf8)) as? [String: Any]) ?? [:]
  }

  private func transferChatState(_ entry: WarmMuseView) async -> [String: Any] {
    let raw = (try? await entry.webView.evaluateJavaScript(MuseScripts.relayReadChatJs)) as? String ?? "{}"
    return transferJsonObject(raw)
  }

  private func transferUserMessageStats(_ state: [String: Any]) -> (total: Int, transferPrompts: Int) {
    let messages = (state["messages"] as? [[String: Any]]) ?? []
    let markerCount = messages.filter {
      ($0["role"] as? String) == "user" &&
        (($0["content"] as? String) ?? "").contains("[Muse Manager Transfer]")
    }.count
    let total = (state["totalUserMessages"] as? Int)
      ?? messages.filter { ($0["role"] as? String) == "user" }.count
    return (total, markerCount)
  }

  /// Transfers the current chat to another account: asks Muse in the current
  /// chat to create one complete export file of only this chat, downloads
  /// that file, and only then switches to the target account, opens a new
  /// chat there, attaches the export, and auto-submits the import prompt.
  /// Any failure before the download is verified leaves the user on the
  /// current account; a failure after switching names the saved export path
  /// so the file can be attached manually.
  /// `preclaimed` is set by the mobile-relay start handler, which claims
  /// transferInProgress synchronously (before spawning its background task)
  /// so a desktop Transfer/Skills action cannot slip in during relay
  /// preparation. The defer below still releases the guard on every exit.
  func transferChatToAccount(_ targetAccountId: String, preclaimed: Bool = false) async throws -> ManagerSnapshot {
    guard preclaimed || !transferInProgress else {
      throw AppError("A chat transfer is already in progress; wait for it to finish before starting another")
    }
    guard !skillAttachInProgress else {
      throw AppError("Skills are being attached to the current chat; wait for that to finish before starting a transfer")
    }
    if let sourceId = activeAccountId, networkActiveAccounts.contains(sourceId) {
      throw AppError("A Muse Network task is running in the current account's project chat; wait for it to finish before starting a transfer")
    }
    if networkActiveAccounts.contains(targetAccountId.trimmingCharacters(in: .whitespacesAndNewlines)) {
      throw AppError("A Muse Network task is running in the target account's project chat; wait for it to finish before starting a transfer")
    }
    transferInProgress = true
    defer { transferInProgress = false }

    let targetId = targetAccountId.trimmingCharacters(in: .whitespacesAndNewlines)
    beginTransferJob(
      sourceId: activeAccountId,
      targetId: targetId,
      targetAlias: store.accounts.first(where: { $0.id == targetId })?.alias
    )
    guard let sourceId = activeAccountId, let sourceEntry = warmPool[sourceId] else {
      throw transferFailure("Transfer failed: open the Muse account you are chatting with first. Nothing was switched.")
    }
    guard let target = store.accounts.first(where: { $0.id == targetId }) else {
      throw transferFailure("Transfer failed: the target account was not found. Nothing was switched.")
    }
    guard target.id != sourceId else {
      throw transferFailure("Transfer failed: choose a different account to transfer this chat to. Nothing was switched.")
    }
    guard target.authState != "logged_out" else {
      throw transferFailure("Transfer failed: target account “\(target.alias)” is signed out. Sign in to it first; nothing was switched.")
    }

    // Keep the source container warm for the whole transfer, even if the
    // user switches accounts manually while Muse prepares the export.
    let busyKey = "muse:\(sourceId)"
    let markedBusy = !busyMembers.contains(busyKey)
    if markedBusy { busyMembers.insert(busyKey) }
    defer { if markedBusy { busyMembers.remove(busyKey) } }

    // Baselines, captured before the export prompt is sent, so the new
    // export attachment and its download can be told apart from anything
    // already on the page or in the downloads list.
    let baselineDownloadIds = Set(downloadItems.map { $0.id })
    var baselineAttachmentKeys: Set<String> = []
    let baselineRaw = (try? await sourceEntry.webView.evaluateJavaScript(
      MuseScripts.buildTransferAttachmentJs(baselineKeys: [], click: false))) as? String ?? "{}"
    for candidate in (transferJsonObject(baselineRaw)["candidates"] as? [[String: Any]]) ?? [] {
      if let key = candidate["key"] as? String, !key.isEmpty {
        baselineAttachmentKeys.insert(key)
      }
    }
    let baselineStats = transferUserMessageStats(await transferChatState(sourceEntry))

    // Ask Muse in the current chat to create the complete export file.
    transferStage("Transfer: asking Muse to create the complete export file for this chat…")
    let injectJs = MuseScripts.buildInjectComposerJs(text: transferExportPrompt, autoSubmit: true)
    var injected = false
    var lastInjectError = ""
    for attempt in 0..<5 {
      if attempt > 0 { try? await Task.sleep(nanoseconds: 600_000_000) }
      let raw = (try? await sourceEntry.webView.evaluateJavaScript(injectJs)) as? String ?? "{}"
      let obj = transferJsonObject(raw)
      if (obj["ok"] as? Bool) == true {
        injected = true
        break
      }
      if let err = obj["error"] as? String, !err.isEmpty { lastInjectError = err }
    }
    guard injected else {
      let detail = lastInjectError.isEmpty ? "" : " (\(lastInjectError))"
      throw transferFailure("Transfer failed: the export prompt could not be sent in the current chat\(detail). Nothing was switched.")
    }

    // Wait for Muse to finish generating the export (up to 10 minutes).
    // Require evidence the prompt was submitted (a new user message, the
    // generating state, or a pending approval), then require the generating
    // state to be gone on two consecutive polls. A pending approval keeps
    // the wait going instead of failing.
    transferStage("Transfer: waiting for Muse to create the export file…")
    let waitStartedMs = nowMs()
    let generationDeadlineMs = waitStartedMs + 10 * 60 * 1000
    var sawSubmitted = false
    var idlePolls = 0
    var approvalNoticeShown = false
    var submitNudgeSent = false
    var generationFinished = false
    while nowMs() < generationDeadlineMs {
      try? await Task.sleep(nanoseconds: 2_000_000_000)
      let state = await transferChatState(sourceEntry)
      let stats = transferUserMessageStats(state)
      let isGenerating = (state["isGenerating"] as? Bool) ?? false
      let hasPendingApproval = (state["hasPendingApproval"] as? Bool) ?? false
      if isGenerating || hasPendingApproval
        || stats.total > baselineStats.total
        || stats.transferPrompts > baselineStats.transferPrompts {
        sawSubmitted = true
      }
      if hasPendingApproval {
        idlePolls = 0
        if !approvalNoticeShown {
          approvalNoticeShown = true
          transferStage("Transfer: waiting for Muse to create the export file — an approval may be needed in the current chat…")
        }
        continue
      }
      if approvalNoticeShown {
        approvalNoticeShown = false
        transferStage("Transfer: waiting for Muse to create the export file…")
      }
      if isGenerating {
        idlePolls = 0
        continue
      }
      if sawSubmitted {
        idlePolls += 1
        if idlePolls >= 2 {
          generationFinished = true
          break
        }
        continue
      }
      // No evidence yet that the prompt was submitted; nudge the composer
      // submit button once in case the auto-submit click was missed.
      if !submitNudgeSent && nowMs() - waitStartedMs >= 20_000 {
        submitNudgeSent = true
        _ = try? await sourceEntry.webView.evaluateJavaScript(MuseScripts.buildSubmitComposerJs())
      }
    }
    guard generationFinished else {
      if sawSubmitted {
        throw transferFailure("Transfer timed out after 10 minutes waiting for Muse to finish the export file (an approval may still be pending in the current chat). Nothing was switched; check the chat and try Transfer again.")
      }
      throw transferFailure("Transfer timed out: the export prompt did not appear to be submitted in the current chat. Nothing was switched; check the chat and try Transfer again.")
    }

    // Find and click the new export attachment (up to 60 seconds; it can
    // render a moment after generation ends).
    transferStage("Transfer: downloading the export file…")
    let clickJs = MuseScripts.buildTransferAttachmentJs(
      baselineKeys: Array(baselineAttachmentKeys), click: true)
    var clickedName = ""
    var didClickAttachment = false
    let attachmentDeadlineMs = nowMs() + 60_000
    while nowMs() < attachmentDeadlineMs {
      let raw = (try? await sourceEntry.webView.evaluateJavaScript(clickJs)) as? String ?? "{}"
      let obj = transferJsonObject(raw)
      if (obj["clicked"] as? Bool) == true {
        didClickAttachment = true
        clickedName = (obj["clickedName"] as? String) ?? ""
        break
      }
      try? await Task.sleep(nanoseconds: 2_000_000_000)
    }
    guard didClickAttachment else {
      throw transferFailure("Transfer failed: Muse finished, but no new downloadable export file (muse-chat-transfer-*.zip or .md) was found in the chat. Nothing was switched; check the reply and try Transfer again.")
    }

    // Capture the download through the existing WKDownloadDelegate pipeline:
    // wait for a new download item to finish (up to 3 minutes).
    let downloadDeadlineMs = nowMs() + 3 * 60 * 1000
    var lastClickMs = nowMs()
    var reclicks = 0
    var downloaded: DownloadItemRecord?
    while nowMs() < downloadDeadlineMs {
      let matching = downloadItems.filter { item in
        guard !baselineDownloadIds.contains(item.id) else { return false }
        let name = item.filename.lowercased()
        return (!clickedName.isEmpty && name == clickedName.lowercased())
          || (name.hasPrefix("muse-chat-transfer-") && (name.hasSuffix(".zip") || name.hasSuffix(".md")))
          || name.hasSuffix(".zip") || name.hasSuffix(".md")
      }
      if let done = matching.first(where: { $0.status == "done" }) {
        downloaded = done
        break
      }
      if matching.allSatisfy({ $0.status != "downloading" }),
         let failed = matching.first(where: { $0.status == "error" || $0.status == "canceled" }) {
        let detail: String
        if let err = failed.error, !err.isEmpty {
          detail = " (\(err))"
        } else {
          detail = ""
        }
        throw transferFailure("Transfer failed: downloading the export file \(failed.filename) did not complete\(detail). Nothing was switched.")
      }
      // If the first click only opened a preview, click again a couple of
      // times; a later scan can then hit the preview's download button.
      if matching.isEmpty && reclicks < 2 && nowMs() - lastClickMs >= 30_000 {
        reclicks += 1
        lastClickMs = nowMs()
        _ = try? await sourceEntry.webView.evaluateJavaScript(clickJs)
      }
      try? await Task.sleep(nanoseconds: 500_000_000)
    }
    guard let downloaded else {
      throw transferFailure("Transfer failed: the export file download did not finish within 3 minutes. Nothing was switched; check Downloads and try Transfer again.")
    }
    // Record the saved export on the job now, so even a later failure
    // reports its exact path to the phone via relay.transferStatus.
    noteTransferExport(path: downloaded.path, filename: downloaded.filename)

    let exportUrl = URL(fileURLWithPath: downloaded.path)
    let fileSize = (try? FileManager.default.attributesOfItem(atPath: downloaded.path)[.size] as? NSNumber)?.int64Value ?? 0
    guard fileSize > 0 else {
      throw transferFailure("Transfer failed: the downloaded export file is missing or empty (\(downloaded.path)). Nothing was switched.")
    }
    let maxUploadBytes: Int64 = 20 * 1024 * 1024
    guard fileSize <= maxUploadBytes else {
      throw transferFailure("Transfer failed: the export file is larger than the 20 MB upload limit, so it cannot be attached automatically. It was saved at \(downloaded.path). Nothing was switched.")
    }

    // The export file is verified on disk; only now switch accounts, open a
    // new chat in the target account, and import the file there.
    do {
      _ = try await selectAccount(target.id)
    } catch {
      throw transferFailure("Transfer failed while switching to “\(target.alias)”: \(error.localizedDescription). The export file is saved at \(downloaded.path); attach it manually in a new chat there.")
    }
    transferStage("Transfer: switching to “\(target.alias)” and importing the export file into a new chat…")
    guard let targetEntry = warmPool[target.id] else {
      throw transferFailure("Transfer failed after switching: the target account view could not be opened. The export file is saved at \(downloaded.path); attach it manually in a new chat in “\(target.alias)”.")
    }
    let previousUrl = targetEntry.webView.url?.absoluteString ?? ""
    targetEntry.webView.load(URLRequest(url: URL(string: "https://muse.ai/")!))
    let readyDeadlineMs = nowMs() + 60_000
    var targetReady = false
    try? await Task.sleep(nanoseconds: 800_000_000)
    while nowMs() < readyDeadlineMs {
      let url = targetEntry.webView.url
      let host = url?.host?.lowercased() ?? ""
      let path = url?.path ?? ""
      let onMuse = host == "muse.ai" || host.hasSuffix(".muse.ai")
      let atHome = path.isEmpty || path == "/"
      let movedFromPrevious = (url?.absoluteString ?? "") != previousUrl
      if targetEntry.ready && !targetEntry.webView.isLoading && onMuse && (atHome || movedFromPrevious) {
        targetReady = true
        break
      }
      try? await Task.sleep(nanoseconds: 500_000_000)
    }
    guard targetReady else {
      throw transferFailure("Transfer failed after switching: the new chat page in “\(target.alias)” did not finish loading. The export file is saved at \(downloaded.path); attach it manually in a new chat there.")
    }

    let base64Data = await Task.detached(priority: .userInitiated) {
      (try? Data(contentsOf: exportUrl))?.base64EncodedString()
    }.value
    guard let base64Data, !base64Data.isEmpty else {
      throw transferFailure("Transfer failed after switching: the export file could not be read. It is saved at \(downloaded.path); attach it manually in a new chat in “\(target.alias)”.")
    }
    let uploadJs = MuseScripts.buildUploadLocalFileJs(
      fileName: downloaded.filename,
      mimeType: guessMimeType(for: exportUrl.pathExtension),
      base64Data: base64Data,
      prompt: transferImportPrompt,
      autoSubmit: true
    )
    var attached = false
    var lastUploadError = ""
    for attempt in 0..<10 {
      if attempt > 0 { try? await Task.sleep(nanoseconds: 1_000_000_000) }
      let raw = (try? await targetEntry.webView.evaluateJavaScript(uploadJs)) as? String ?? "{}"
      let obj = transferJsonObject(raw)
      if (obj["ok"] as? Bool) == true {
        attached = true
        break
      }
      if let err = obj["error"] as? String, !err.isEmpty { lastUploadError = err }
      if (obj["attachmentRejected"] as? Bool) == true { break }
    }
    guard attached else {
      let detail = lastUploadError.isEmpty ? "" : " (\(lastUploadError))"
      throw transferFailure("Transfer failed after switching: the export file could not be attached automatically\(detail). It is saved at \(downloaded.path); attach it manually in a new chat in “\(target.alias)” and ask Muse to import it.")
    }

    notice = "Transfer complete: imported \(downloaded.filename) into a new chat in “\(target.alias)”."
    finishTransferJob(status: "succeeded", message: notice ?? "Transfer complete.")
    return persistAndEmit()
  }

  // MARK: - Skills Attach (skill files into the active chat)

  private func skillAttachFailure(_ message: String) -> AppError {
    notice = message
    emitSnapshot()
    return AppError(message)
  }

  private func skillAttachJsonObject(_ raw: String) -> [String: Any] {
    (try? JSONSerialization.jsonObject(with: Data(raw.utf8)) as? [String: Any]) ?? [:]
  }

  /// Exact training prompt sent with the attached skill file(s).
  /// Keep in sync with Windows.
  private func skillTrainingPrompt(names: String) -> String {
    "[Muse Manager Skills] I have attached the following skill file(s): \(names). Read and learn each attached skill, then follow its instructions for my upcoming task and keep applying them until I tell you otherwise. Briefly confirm which skill(s) you understood and how you will apply them, then wait for my task (or continue the current task applying them)."
  }

  /// Content-fallback variant: same instructions, but the full skill
  /// content is inlined under a heading per skill because attaching the
  /// files was not available.
  private func skillContentPrompt(skills: [SkillRecord], names: String) -> String {
    var parts = [
      "[Muse Manager Skills] Learn the following skill(s): \(names). The full skill content is included below because file attachment was not available. Read and learn each attached skill, then follow its instructions for my upcoming task and keep applying them until I tell you otherwise. Briefly confirm which skill(s) you understood and how you will apply them, then wait for my task (or continue the current task applying them)."
    ]
    for sk in skills {
      parts.append("## Skill: \(sk.name)\n\n\(sk.content.trimmingCharacters(in: .whitespacesAndNewlines))")
    }
    return parts.joined(separator: "\n\n")
  }

  /// Attaches the selected library skills to the active account's current
  /// chat as "<slug>-SKILL.md" files (serialized with
  /// serializeSkillMarkdown, the same format export uses) and auto-submits
  /// the training prompt with the last file. If any file attach fails, it
  /// falls back to sending the training prompt plus the full skill content
  /// as a normal message. Returns { ok, method: "file"|"content",
  /// skillNames }. Skills themselves live in store.skills (app-level,
  /// persisted on import/upsert); this only reads them.
  func attachSkillsToActiveChat(_ rawIds: [String]) async throws -> [String: Any] {
    guard !skillAttachInProgress else {
      throw AppError("Skills are already being attached to the current chat; wait for that to finish first")
    }
    guard !transferInProgress else {
      throw AppError("A chat transfer is in progress; wait for it to finish before attaching skills")
    }
    if let accountId = activeAccountId, networkActiveAccounts.contains(accountId) {
      throw AppError("A Muse Network task is running in this account's project chat; wait for it to finish before attaching skills")
    }
    skillAttachInProgress = true
    defer { skillAttachInProgress = false }

    // Validate the active account and its warm webview first: skills go
    // into the chat that is currently open, never a background account.
    guard let accountId = activeAccountId,
          let account = store.accounts.first(where: { $0.id == accountId }) else {
      throw skillAttachFailure("Select and open a Muse account first, then attach skills to its current chat.")
    }
    guard account.authState != "logged_out" else {
      throw skillAttachFailure("Account “\(account.alias)” is signed out. Sign in to it first, then attach skills.")
    }
    guard let entry = warmPool[accountId] else {
      throw skillAttachFailure("Open the current chat for “\(account.alias)” first, then attach skills to it.")
    }

    // Dedupe (preserving selection order) before the cap, so re-selecting
    // the same skill never counts twice or attaches twice.
    var seen: Set<String> = []
    var ids: [String] = []
    for raw in rawIds {
      let id = raw.trimmingCharacters(in: .whitespacesAndNewlines)
      if !id.isEmpty && seen.insert(id).inserted { ids.append(id) }
    }
    guard !ids.isEmpty else {
      throw skillAttachFailure("Select at least one skill to attach.")
    }
    guard ids.count <= 8 else {
      throw skillAttachFailure("Attach at most 8 skills at a time (you selected \(ids.count)).")
    }
    var skills: [SkillRecord] = []
    var missing: [String] = []
    for id in ids {
      if let sk = store.skills.first(where: { $0.id == id }) { skills.append(sk) }
      else { missing.append(id) }
    }
    guard missing.isEmpty else {
      throw skillAttachFailure("Skill not found: \(missing.joined(separator: ", ")). Refresh the skill list and try again.")
    }
    let disabledNames = skills.filter { !$0.enabled }.map(\.name)
    guard disabledNames.isEmpty else {
      throw skillAttachFailure("Skill(s) \(disabledNames.joined(separator: ", ")) are disabled in the library. Enable them in Skills & Plugins first, then attach again.")
    }
    let names = skills.map { "\"\($0.name.replacingOccurrences(of: "\"", with: "'"))\"" }.joined(separator: ", ")

    // Keep the container warm (no idle eviction/hibernation) while files
    // are attached one by one.
    let busyKey = "muse:\(accountId)"
    let markedBusy = !busyMembers.contains(busyKey)
    if markedBusy { busyMembers.insert(busyKey) }
    defer { if markedBusy { busyMembers.remove(busyKey) } }

    // If the page is still loading, give the composer a brief chance to
    // mount before judging attachment unavailable.
    var loadWaitedMs = 0
    while entry.webView.isLoading && loadWaitedMs < 5_000 {
      try? await Task.sleep(nanoseconds: 250_000_000)
      loadWaitedMs += 250
    }

    // Write each skill to a temp "<slug>-SKILL.md" file. Slugs are
    // re-slugified for the filename so a stored slug can never escape the
    // temp directory; identical slugs get a numeric suffix instead of
    // overwriting each other. Temp files are always cleaned up.
    let tempDir = FileManager.default.temporaryDirectory
      .appendingPathComponent("muse-manager-skills-\(UUID().uuidString.lowercased())", isDirectory: true)
    defer { try? FileManager.default.removeItem(at: tempDir) }
    var prepared: [(fileName: String, base64Data: String)] = []
    var fileError = ""
    do {
      try FileManager.default.createDirectory(at: tempDir, withIntermediateDirectories: true)
      var usedNames: Set<String> = []
      for sk in skills {
        let slug = slugifySkillName(sk.slug.isEmpty ? sk.name : sk.slug)
        var fileName = "\(slug)-SKILL.md"
        var suffix = 2
        while usedNames.contains(fileName) {
          fileName = "\(slug)-\(suffix)-SKILL.md"
          suffix += 1
        }
        usedNames.insert(fileName)
        let fileUrl = tempDir.appendingPathComponent(fileName)
        try serializeSkillMarkdown(sk).write(to: fileUrl, atomically: true, encoding: .utf8)
        let data = try Data(contentsOf: fileUrl)
        guard !data.isEmpty else { throw AppError("the skill file for “\(sk.name)” was empty") }
        prepared.append((fileName: fileName, base64Data: data.base64EncodedString()))
      }
    } catch {
      fileError = "could not prepare the skill file(s): \(error.localizedDescription)"
      prepared = []
    }

    // Attach sequentially: earlier files carry no prompt and do not submit,
    // the last file carries the training prompt and auto-submits. A single
    // attempt per file (retrying could double-attach); any failure,
    // including an explicit attachment rejection, stops the file path and
    // falls through to the content fallback below.
    var attachedCount = 0
    if prepared.count == skills.count {
      for (index, item) in prepared.enumerated() {
        if index > 0 { try? await Task.sleep(nanoseconds: 450_000_000) }
        guard activeAccountId == accountId, warmPool[accountId] === entry else {
          let partial = attachedCount > 0
            ? " \(attachedCount) skill file(s) may already be attached in the previous chat's composer but were not sent."
            : ""
          throw skillAttachFailure("Attaching skills was stopped because the active account changed.\(partial)")
        }
        let isLast = index == prepared.count - 1
        let uploadJs = MuseScripts.buildUploadLocalFileJs(
          fileName: item.fileName,
          mimeType: guessMimeType(for: "md"),
          base64Data: item.base64Data,
          prompt: isLast ? skillTrainingPrompt(names: names) : "",
          autoSubmit: isLast
        )
        let raw = (try? await entry.webView.evaluateJavaScript(uploadJs)) as? String ?? "{}"
        let obj = skillAttachJsonObject(raw)
        if (obj["ok"] as? Bool) == true {
          attachedCount += 1
          continue
        }
        fileError = (obj["error"] as? String).flatMap { $0.isEmpty ? nil : $0 }
          ?? "the file could not be attached"
        break
      }
    }

    if attachedCount == skills.count {
      notice = "Attached skill file(s) to the current chat: \(names)"
      emitSnapshot()
      return ["ok": true, "method": "file", "skillNames": skills.map(\.name)]
    }

    // Content fallback. If some files attached before a later one failed,
    // those files ride along with this message and their content is also
    // inlined below; that duplication is harmless (same instructions) and
    // is preferable to sending nothing, and the prompt wording stays
    // accurate enough ("file attachment was not available" for the set).
    guard activeAccountId == accountId, warmPool[accountId] === entry else {
      let partial = attachedCount > 0
        ? " \(attachedCount) skill file(s) may already be attached in the previous chat's composer but were not sent."
        : ""
      throw skillAttachFailure("Attaching skills was stopped because the active account changed.\(partial)")
    }
    let injectJs = MuseScripts.buildInjectComposerJs(
      text: skillContentPrompt(skills: skills, names: names), autoSubmit: true)
    var injected = false
    var injectError = ""
    for attempt in 0..<3 {
      if attempt > 0 { try? await Task.sleep(nanoseconds: 500_000_000) }
      let raw = (try? await entry.webView.evaluateJavaScript(injectJs)) as? String ?? "{}"
      let obj = skillAttachJsonObject(raw)
      if (obj["ok"] as? Bool) == true {
        injected = true
        break
      }
      if let err = obj["error"] as? String, !err.isEmpty { injectError = err }
    }
    guard injected else {
      let partial = attachedCount > 0
        ? " \(attachedCount) skill file(s) may already be attached in the composer but were not sent; remove them or press Send manually."
        : ""
      let injectDetail = injectError.isEmpty ? "" : " (\(injectError))"
      throw skillAttachFailure("Could not attach skill(s) \(names) to the current chat: file attachment failed (\(fileError)) and sending the skill content as a message also failed\(injectDetail). Open the chat, check the composer, and try again.\(partial)")
    }
    notice = attachedCount > 0
      ? "Sent skill(s) as message content (file attachment was unavailable for the full set): \(names)"
      : "Sent skill(s) as message content (file attachment was unavailable): \(names)"
    emitSnapshot()
    return ["ok": true, "method": "content", "skillNames": skills.map(\.name)]
  }

  // MARK: - Muse Network (multi-account project teams)
  //
  // One engine serves both the desktop renderer bridge and the mobile
  // relay RPCs (relay.network*). It reuses the group-chat machinery:
  // busy-member retention + per-account turn serialization
  // (retainGroupMember / activeMemberTurns), the dedicated side-chat
  // thread probe/new/return scripts and GroupThreadHelper binding rules,
  // quota evaluation, the skill-file upload injection with content
  // fallback, and relayReadChatJs working detection + reply capture.
  // Prompt wording and validation mirror src/shared/network.ts; keep in
  // sync. Result capture is text only.

  private func networkProject(_ id: String) -> NetworkProject? {
    store.networkProjects.first(where: { $0.id == id })
  }

  private func networkLog(_ projectId: String, _ message: String) {
    guard let idx = store.networkProjects.firstIndex(where: { $0.id == projectId }) else { return }
    store.networkProjects[idx].activityLog.append(
      NetworkActivityEntry(atMs: nowMs(), message: String(message.prefix(1000)))
    )
    if store.networkProjects[idx].activityLog.count > 200 {
      store.networkProjects[idx].activityLog.removeFirst(
        store.networkProjects[idx].activityLog.count - 200
      )
    }
    store.networkProjects[idx].updatedAtMs = nowMs()
  }

  /// Sanitizes a project payload the same way normalizeNetworkProject in
  /// src/shared/network.ts does (caps, dedupe, dangling deps pruned).
  private func normalizeNetworkProject(_ raw: NetworkProject) -> NetworkProject {
    var p = raw
    p.id = p.id.trimmingCharacters(in: .whitespacesAndNewlines)
    if p.id.isEmpty { p.id = UUID().uuidString.lowercased() }
    p.name = String(p.name.trimmingCharacters(in: .whitespacesAndNewlines).prefix(200))
    if p.name.isEmpty { p.name = "Untitled project" }
    p.goal = String(p.goal.trimmingCharacters(in: .whitespacesAndNewlines).prefix(20000))
    var seenAccounts: Set<String> = []
    p.members = p.members.compactMap { member in
      var m = member
      m.accountId = m.accountId.trimmingCharacters(in: .whitespacesAndNewlines)
      guard !m.accountId.isEmpty, seenAccounts.insert(m.accountId).inserted else { return nil }
      m.alias = String(m.alias.trimmingCharacters(in: .whitespacesAndNewlines).prefix(120))
      if m.alias.isEmpty {
        m.alias = store.accounts.first(where: { $0.id == m.accountId })?.alias ?? m.accountId
      }
      m.responsibility = String(m.responsibility.trimmingCharacters(in: .whitespacesAndNewlines).prefix(2000))
      if !["worker", "integrator", "coordinator"].contains(m.role) { m.role = "worker" }
      m.skillIds = Array(NSOrderedSet(array: m.skillIds.filter { !$0.isEmpty }).array as? [String] ?? []).prefix(8).map { $0 }
      return m
    }
    if p.members.count > 12 { p.members = Array(p.members.prefix(12)) }
    let taskIds = Set(p.tasks.map(\.id))
    var seenTasks: Set<String> = []
    p.tasks = p.tasks.compactMap { task in
      var t = task
      t.id = t.id.trimmingCharacters(in: .whitespacesAndNewlines)
      if t.id.isEmpty { t.id = UUID().uuidString.lowercased() }
      guard seenTasks.insert(t.id).inserted else { return nil }
      t.title = String(t.title.trimmingCharacters(in: .whitespacesAndNewlines).prefix(300))
      t.instructions = String(t.instructions.trimmingCharacters(in: .whitespacesAndNewlines).prefix(20000))
      t.dependsOn = t.dependsOn.filter { $0 != t.id && taskIds.contains($0) }
      if !["pending", "running", "done", "failed", "blocked"].contains(t.status) { t.status = "pending" }
      t.skillIds = Array(NSOrderedSet(array: t.skillIds.filter { !$0.isEmpty }).array as? [String] ?? []).prefix(8).map { $0 }
      return t
    }
    if p.tasks.count > 60 { p.tasks = Array(p.tasks.prefix(60)) }
    if p.activityLog.count > 200 { p.activityLog = Array(p.activityLog.suffix(200)) }
    return p
  }

  private func networkDependencyCycle(_ tasks: [NetworkTask]) -> [String] {
    let byId = Dictionary(tasks.map { ($0.id, $0) }, uniquingKeysWith: { _, new in new })
    var state: [String: String] = [:]
    var stack: [String] = []
    func visit(_ id: String) -> [String] {
      if state[id] == "done" { return [] }
      if state[id] == "visiting" {
        if let start = stack.firstIndex(of: id) { return Array(stack[start...]) + [id] }
        return [id]
      }
      guard let task = byId[id] else { return [] }
      state[id] = "visiting"
      stack.append(id)
      for dep in task.dependsOn {
        let found = visit(dep)
        if !found.isEmpty { return found }
      }
      stack.removeLast()
      state[id] = "done"
      return []
    }
    for task in tasks {
      let found = visit(task.id)
      if !found.isEmpty { return found }
    }
    return []
  }

  /// Mirrors validateNetworkProject in src/shared/network.ts.
  private func validateNetworkProject(
    _ p: NetworkProject, forRun: Bool = false, forPlan: Bool = false
  ) -> [String] {
    var errors: [String] = []
    if p.name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
      errors.append("Give the project a name.")
    }
    if (forRun || forPlan) && p.goal.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
      errors.append("Describe the project goal/brief first.")
    }
    if (forRun || forPlan) && p.members.isEmpty {
      errors.append("Add at least one member account to the team.")
    }
    let integrators = p.members.filter { $0.role == "integrator" }
    let coordinators = p.members.filter { $0.role == "coordinator" }
    if integrators.count > 1 {
      errors.append("Choose exactly one integrator; the others should be workers or the coordinator.")
    }
    if coordinators.count > 1 { errors.append("Choose at most one coordinator.") }
    if forRun && integrators.count != 1 {
      errors.append("Choose one integrator member to combine everyone's work before running.")
    }
    if forPlan && coordinators.count != 1 {
      errors.append("Choose one coordinator member to propose the task breakdown first.")
    }
    for member in p.members where !store.accounts.contains(where: { $0.id == member.accountId }) {
      errors.append("Member account \(member.alias.isEmpty ? member.accountId : member.alias) no longer exists.")
    }
    let memberIds = Set(p.members.map(\.accountId))
    if forRun && p.tasks.isEmpty {
      errors.append("Add at least one task (or use Auto-plan) before running.")
    }
    for task in p.tasks {
      let label = task.title.isEmpty ? "Untitled task" : task.title
      if task.title.isEmpty { errors.append("Every task needs a title.") }
      if forRun && task.instructions.isEmpty {
        errors.append("Task \"\(label)\" needs instructions.")
      }
      if !memberIds.contains(task.assigneeAccountId) {
        errors.append("Task \"\(label)\" is not assigned to a team member.")
      }
    }
    let cycle = networkDependencyCycle(p.tasks)
    if !cycle.isEmpty {
      let titles = cycle.map { id in p.tasks.first(where: { $0.id == id })?.title ?? id }
      errors.append("Task dependencies form a cycle: \(titles.joined(separator: " -> ")). Remove one dependency.")
    }
    return errors
  }

  private func networkQuotaWarning(_ member: NetworkMember) -> (blocked: Bool, message: String)? {
    guard let acc = store.accounts.first(where: { $0.id == member.accountId }) else {
      return (true, "\(member.alias): account no longer exists.")
    }
    if acc.authState == "logged_out" {
      return (true, "\(member.alias) is signed out. Sign in to that account, then retry its tasks.")
    }
    let quota = evaluateAccountQuota(acc)
    if quota.depleted {
      return (true, "\(member.alias) is out of quota. Reassign its tasks or wait for quota to reset, then retry.")
    }
    if !quota.stickyOk || quota.effectiveUsedPercent >= 85 {
      return (false, "\(member.alias) is low on quota (\(quota.effectiveUsedPercent)% used); long tasks may not finish.")
    }
    return nil
  }

  /// Create/update a project. While a run is active (running/paused) the
  /// engine owns status/finalResult/activity and each existing task's
  /// status/result/error, so a stale editor save can never overwrite
  /// captured results; structural edits still apply to pending work.
  private func saveNetworkProject(_ raw: NetworkProject) throws -> NetworkProject {
    var p = normalizeNetworkProject(raw)
    let errors = validateNetworkProject(p)
    guard errors.isEmpty else { throw AppError(errors.joined(separator: " ")) }
    if let idx = store.networkProjects.firstIndex(where: { $0.id == p.id }) {
      let existing = store.networkProjects[idx]
      p.createdAtMs = existing.createdAtMs
      if existing.status == "running" || existing.status == "paused" {
        p.status = existing.status
        p.finalResult = existing.finalResult
        p.activityLog = existing.activityLog
        let existingById = Dictionary(existing.tasks.map { ($0.id, $0) }, uniquingKeysWith: { _, new in new })
        for i in p.tasks.indices {
          if let old = existingById[p.tasks[i].id] {
            p.tasks[i].status = old.status
            p.tasks[i].result = old.result
            p.tasks[i].error = old.error
          } else {
            p.tasks[i].status = "pending"
            p.tasks[i].result = ""
            p.tasks[i].error = ""
          }
        }
      }
      p.updatedAtMs = nowMs()
      store.networkProjects[idx] = p
    } else {
      if p.createdAtMs <= 0 { p.createdAtMs = nowMs() }
      p.updatedAtMs = nowMs()
      if p.activityLog.isEmpty {
        p.activityLog = [NetworkActivityEntry(atMs: nowMs(), message: "Project created.")]
      }
      store.networkProjects.append(p)
    }
    _ = persistAndEmit()
    return p
  }

  private func deleteNetworkProject(_ projectId: String) throws {
    guard let idx = store.networkProjects.firstIndex(where: { $0.id == projectId }) else {
      throw AppError("Project not found.")
    }
    guard !networkRunningProjects.contains(projectId),
          store.networkProjects[idx].status != "running" else {
      throw AppError("Cancel the run before deleting this project.")
    }
    store.networkProjects.remove(at: idx)
    store.networkThreadBindings.removeValue(forKey: projectId)
    store.networkIntegrationTaskIds.removeValue(forKey: projectId)
    _ = persistAndEmit()
  }

  /// Ensures the synthetic integration task exists, is assigned to the
  /// integrator, and depends on every other task. It is a real board task
  /// so retry/reassign work on it; its result becomes finalResult.
  private func ensureNetworkIntegrationTask(_ projectId: String) {
    guard let idx = store.networkProjects.firstIndex(where: { $0.id == projectId }),
          let integrator = store.networkProjects[idx].members.first(where: { $0.role == "integrator" })
    else { return }
    let workerIds = store.networkProjects[idx].tasks
      .filter { $0.id != store.networkIntegrationTaskIds[projectId] }
      .map(\.id)
    if let existingId = store.networkIntegrationTaskIds[projectId],
       let tIdx = store.networkProjects[idx].tasks.firstIndex(where: { $0.id == existingId }) {
      store.networkProjects[idx].tasks[tIdx].assigneeAccountId = integrator.accountId
      store.networkProjects[idx].tasks[tIdx].dependsOn = workerIds
      if store.networkProjects[idx].tasks[tIdx].status == "done",
         store.networkProjects[idx].finalResult.isEmpty {
        store.networkProjects[idx].finalResult = store.networkProjects[idx].tasks[tIdx].result
      }
      return
    }
    let taskId = UUID().uuidString.lowercased()
    store.networkProjects[idx].tasks.append(NetworkTask(
      id: taskId,
      title: "Integration: combine team outputs",
      instructions: "Integrate all team outputs into one final, complete result that fulfills the project goal.",
      assigneeAccountId: integrator.accountId,
      dependsOn: workerIds,
      status: "pending",
      result: "",
      error: "",
      skillIds: []
    ))
    store.networkIntegrationTaskIds[projectId] = taskId
  }

  private func startNetworkRun(_ projectId: String) throws -> NetworkProject {
    guard var p = networkProject(projectId) else { throw AppError("Project not found.") }
    let errors = validateNetworkProject(p, forRun: true)
    guard errors.isEmpty else { throw AppError(errors.joined(separator: " ")) }
    if networkRunningProjects.contains(projectId) {
      if p.status == "paused" {
        if let idx = store.networkProjects.firstIndex(where: { $0.id == projectId }) {
          store.networkProjects[idx].status = "running"
        }
        networkLog(projectId, "Run resumed.")
        _ = persistAndEmit()
      }
      return networkProject(projectId) ?? p
    }
    ensureNetworkIntegrationTask(projectId)
    guard let idx = store.networkProjects.firstIndex(where: { $0.id == projectId }) else {
      throw AppError("Project not found.")
    }
    p = store.networkProjects[idx]
    if p.tasks.allSatisfy({ $0.status == "done" }) && !p.finalResult.isEmpty {
      store.networkProjects[idx].status = "done"
      _ = persistAndEmit()
      return store.networkProjects[idx]
    }
    store.networkProjects[idx].status = "running"
    networkLog(projectId, "Run started. Ready tasks dispatch in parallel to each member's dedicated project chat; results are captured as text.")
    for member in p.members {
      if let warning = networkQuotaWarning(member) {
        networkLog(projectId, "Quota warning: \(warning.message)")
      }
    }
    _ = persistAndEmit()
    networkRunningProjects.insert(projectId)
    Task { @MainActor [weak self] in
      await self?.runNetworkEngine(projectId)
    }
    return networkProject(projectId) ?? p
  }

  private func runNetworkEngine(_ projectId: String) async {
    defer {
      networkRunningProjects.remove(projectId)
      _ = persistAndEmit()
    }
    var transferWaitLogged = false
    while true {
      guard let p = networkProject(projectId) else { return }
      if p.status == "paused" || p.status == "cancelled" { return }
      guard p.status == "running" else { return }

      // Mark pending tasks whose dependency failed/blocked as blocked
      // (transitively), with the reason, instead of leaving them pending.
      var changed = true
      var blockedAny = false
      while changed {
        changed = false
        guard let idx = store.networkProjects.firstIndex(where: { $0.id == projectId }) else { return }
        let byId = Dictionary(
          store.networkProjects[idx].tasks.map { ($0.id, $0) },
          uniquingKeysWith: { _, new in new }
        )
        for i in store.networkProjects[idx].tasks.indices
        where store.networkProjects[idx].tasks[i].status == "pending" {
          for depId in store.networkProjects[idx].tasks[i].dependsOn {
            guard let dep = byId[depId] else { continue }
            if dep.status == "failed" || dep.status == "blocked" {
              store.networkProjects[idx].tasks[i].status = "blocked"
              store.networkProjects[idx].tasks[i].error =
                "Waiting on \"\(dep.title.isEmpty ? "a dependency" : dep.title)\" which is \(dep.status). Retry or reassign that task, then retry this one."
              changed = true
              blockedAny = true
              break
            }
          }
        }
      }
      if blockedAny { _ = persistAndEmit() }

      guard let current = networkProject(projectId) else { return }
      let byId = Dictionary(current.tasks.map { ($0.id, $0) }, uniquingKeysWith: { _, new in new })
      let ready = current.tasks.filter { task in
        task.status == "pending" && task.dependsOn.allSatisfy { byId[$0]?.status == "done" }
      }
      if ready.isEmpty {
        settleNetworkProject(projectId)
        return
      }
      // Never dispatch into a webview a Transfer/Skills attach is driving.
      if transferInProgress || skillAttachInProgress {
        if !transferWaitLogged {
          transferWaitLogged = true
          networkLog(projectId, "Waiting: a chat Transfer or Skills attach is using an account chat; dispatch resumes when it finishes.")
          _ = persistAndEmit()
        }
        try? await Task.sleep(nanoseconds: 2_000_000_000)
        continue
      }
      transferWaitLogged = false

      // One wave: ready tasks in parallel (same-account tasks serialize
      // inside dispatchNetworkTask on the group turn lock).
      await withTaskGroup(of: Void.self) { tg in
        for task in ready {
          tg.addTask { @MainActor in
            await self.dispatchNetworkTask(projectId: projectId, taskId: task.id)
          }
        }
      }
    }
  }

  private func settleNetworkProject(_ projectId: String) {
    guard let idx = store.networkProjects.firstIndex(where: { $0.id == projectId }) else { return }
    let p = store.networkProjects[idx]
    if p.status == "paused" || p.status == "cancelled" { return }
    let integrationId = store.networkIntegrationTaskIds[projectId]
    if let integrationId,
       let integration = p.tasks.first(where: { $0.id == integrationId }),
       integration.status == "done", p.finalResult.isEmpty {
      store.networkProjects[idx].finalResult = integration.result
    }
    let settled = store.networkProjects[idx]
    if !settled.tasks.isEmpty && settled.tasks.allSatisfy({ $0.status == "done" }) {
      if settled.finalResult.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
        store.networkProjects[idx].status = "failed"
        networkLog(projectId, "All tasks finished but integration produced no final result. Retry the integration task.")
      } else {
        store.networkProjects[idx].status = "done"
        networkLog(projectId, "Project done. The integrator's reply is saved as the final result.")
      }
    } else if settled.tasks.contains(where: { $0.status == "failed" || $0.status == "blocked" }) {
      store.networkProjects[idx].status = "failed"
      networkLog(projectId, "Run stopped: some tasks failed or are blocked. Retry or reassign them, then run again.")
    } else {
      store.networkProjects[idx].status = settled.tasks.isEmpty ? "draft" : "ready"
    }
    _ = persistAndEmit()
  }

  private func networkTaskOutcome(
    projectId: String, taskId: String, status: String, result: String, error: String
  ) {
    guard let idx = store.networkProjects.firstIndex(where: { $0.id == projectId }),
          let tIdx = store.networkProjects[idx].tasks.firstIndex(where: { $0.id == taskId })
    else { return }
    // A cancel already marked running tasks blocked; do not overwrite.
    if store.networkProjects[idx].status == "cancelled" && status != "blocked" { return }
    store.networkProjects[idx].tasks[tIdx].status = status
    if status == "done" {
      store.networkProjects[idx].tasks[tIdx].result = result
      store.networkProjects[idx].tasks[tIdx].error = ""
      if store.networkIntegrationTaskIds[projectId] == taskId {
        store.networkProjects[idx].finalResult = result
      }
    } else {
      if !result.isEmpty { store.networkProjects[idx].tasks[tIdx].result = result }
      store.networkProjects[idx].tasks[tIdx].error = error
    }
    store.networkProjects[idx].updatedAtMs = nowMs()
    _ = persistAndEmit()
  }

  private func networkDepOutputs(
    project: NetworkProject, task: NetworkTask
  ) -> [(title: String, result: String)] {
    let isIntegration = store.networkIntegrationTaskIds[project.id] == task.id
    let source = isIntegration
      ? project.tasks.filter { $0.id != task.id && $0.status == "done" }
      : task.dependsOn.compactMap { depId in project.tasks.first(where: { $0.id == depId }) }
    return source.map { (title: $0.title, result: $0.result) }
  }

  private func networkDepText(_ outputs: [(title: String, result: String)]) -> String {
    outputs
      .map { "### Output of \"\($0.title.isEmpty ? "dependency" : $0.title)\"\n\n\($0.result.trimmingCharacters(in: .whitespacesAndNewlines))" }
      .joined(separator: "\n\n")
  }

  /// Prompt builders mirror buildNetworkTaskPrompt /
  /// buildNetworkIntegrationPrompt / buildNetworkPlanPrompt in
  /// src/shared/network.ts. Keep wording in sync.
  private func buildNetworkPrompt(
    project: NetworkProject,
    member: NetworkMember,
    task: NetworkTask,
    depOutputs: [(title: String, result: String)],
    depFileName: String?,
    attachedSkillNames: [String],
    inlineSkills: [(name: String, content: String)]
  ) -> String {
    let isIntegration = store.networkIntegrationTaskIds[project.id] == task.id
    var sections: [String] = []
    if isIntegration {
      sections.append("[Muse Network] You are \"\(member.alias)\", the integrator on the project team \"\(project.name)\". Every worker task is done; combine everyone's work into the final result. This chat is your dedicated project chat.")
    } else {
      sections.append("[Muse Network] You are \"\(member.alias)\", the \(member.role) on the project team \"\(project.name)\". This chat is your dedicated project chat; other members are working in their own chats in parallel.")
    }
    sections.append("[Project goal / brief]\n\(project.goal)")
    if !member.responsibility.isEmpty {
      sections.append("[Your responsibility]\n\(member.responsibility)")
    }
    if !attachedSkillNames.isEmpty {
      let names = attachedSkillNames.map { "\"\($0.replacingOccurrences(of: "\"", with: "'"))\"" }.joined(separator: ", ")
      sections.append("[Attached skills] The attached skill file(s) \(names) contain instructions for this work. Read and follow them.")
    }
    for skill in inlineSkills where !skill.content.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
      sections.append("[Skill: \"\(skill.name)\"]\n\(skill.content.trimmingCharacters(in: .whitespacesAndNewlines))")
    }
    if !depOutputs.isEmpty {
      if let depFileName {
        if isIntegration {
          sections.append("[Team outputs] Every member's task output is in the attached file \"\(depFileName)\". Read that file before integrating.")
        } else {
          sections.append("[Dependency outputs] The outputs of the tasks you depend on are in the attached file \"\(depFileName)\". Read that file before starting; build on those outputs instead of redoing them.")
        }
      } else if isIntegration {
        sections.append("[Team outputs]\n\n\(networkDepText(depOutputs))")
      } else {
        sections.append("[Dependency outputs] Build on these completed outputs instead of redoing them:\n\n\(networkDepText(depOutputs))")
      }
    }
    if isIntegration {
      sections.append("[Integration task]\nIntegrate all team outputs into one final, complete result that fulfills the project goal. Resolve disagreements and inconsistencies, fill gaps, remove duplication, and keep the concrete deliverables (text, code, plans, data) rather than summarizing them away. Reply with the final result as self-contained text; your reply is captured as the project's final result. Do not ask follow-up questions; state any assumption you had to make.")
    } else {
      sections.append("[Your task: \(task.title)]\n\(task.instructions)")
      sections.append("Reply with the complete result of this task as text. Your reply text is captured back to the project board and handed to the integrator and to tasks that depend on you, so make it self-contained: include the actual deliverable, key decisions, and anything the next member must know. Do not ask follow-up questions; if something is ambiguous, state your assumption and continue.")
    }
    return sections.joined(separator: "\n\n")
  }

  private func buildNetworkPlanPrompt(_ project: NetworkProject) -> String {
    let roster = project.members.map { m in
      "- accountId \"\(m.accountId)\" — \(m.alias) (\(m.role))\(m.responsibility.isEmpty ? "" : ": \(m.responsibility)")"
    }.joined(separator: "\n")
    return [
      "[Muse Network] You are the coordinator of the project team \"\(project.name)\". Break the project goal into a task board for the team below. Do not do the work yourself; only propose the breakdown. A human will review and edit your proposal before anything runs.",
      "[Project goal / brief]\n\(project.goal)",
      "[Team members]\n\(roster)",
      [
        "Reply with ONE fenced JSON code block and nothing else, in exactly this shape:",
        "```json",
        "{\"tasks\":[{\"key\":\"t1\",\"title\":\"Short task title\",\"instructions\":\"Complete, self-contained instructions for the assignee\",\"assigneeAccountId\":\"<accountId from the roster>\",\"dependsOnKeys\":[],\"skillIds\":[]}]}",
        "```",
        "Rules:",
        "- Assign each task to the member whose responsibility fits best. The integrator's own work is added automatically afterwards, so do not create an integration task; you may still assign the integrator or coordinator a normal task when they are the right owner.",
        "- Use dependsOnKeys only when a task truly needs another task's output; independent tasks run in parallel.",
        "- Keep the board small and executable (usually 3-10 tasks). Instructions must be self-contained because each member works in a separate chat and only receives the goal, their responsibility, their task, and their dependencies' outputs.",
        "- Leave skillIds empty unless you were given skill ids in the brief.",
      ].joined(separator: "\n"),
    ].joined(separator: "\n\n")
  }

  /// Parses a coordinator reply into draft tasks; mirrors
  /// parseNetworkPlanReply in src/shared/network.ts (JSON block first,
  /// "- Title | Assignee | instructions" lines as fallback).
  private func parseNetworkPlanReply(_ text: String, project: NetworkProject) -> (tasks: [NetworkTask], error: String) {
    let fallbackAssignee = project.members.first(where: { $0.role == "worker" })?.accountId
      ?? project.members.first(where: { $0.role == "integrator" })?.accountId
      ?? project.members.first?.accountId ?? ""
    func resolveAssignee(_ raw: String) -> String {
      let value = raw.trimmingCharacters(in: .whitespacesAndNewlines)
      if value.isEmpty { return fallbackAssignee }
      if let byId = project.members.first(where: { $0.accountId == value }) { return byId.accountId }
      if let byAlias = project.members.first(where: {
        $0.alias.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() == value.lowercased()
      }) { return byAlias.accountId }
      return fallbackAssignee
    }
    struct RawPlan { var key: String; var title: String; var instructions: String; var assignee: String; var dependsOnKeys: [String]; var skillIds: [String] }
    var rawTasks: [RawPlan] = []

    var jsonText: String? = nil
    if let fence = text.range(of: "```") {
      let rest = text[fence.upperBound...]
      if let end = rest.range(of: "```") {
        var block = String(rest[..<end.lowerBound])
        if block.lowercased().hasPrefix("json") { block = String(block.dropFirst(4)) }
        jsonText = block.trimmingCharacters(in: .whitespacesAndNewlines)
      }
    }
    if jsonText == nil, let start = text.firstIndex(where: { $0 == "{" || $0 == "[" }),
       let end = text.lastIndex(where: { $0 == "}" || $0 == "]" }), start < end {
      jsonText = String(text[start...end])
    }
    if let jsonText, let data = jsonText.data(using: .utf8),
       let parsed = try? JSONSerialization.jsonObject(with: data) {
      let list: [[String: Any]]
      if let arr = parsed as? [[String: Any]] { list = arr }
      else if let obj = parsed as? [String: Any], let arr = obj["tasks"] as? [[String: Any]] { list = arr }
      else { list = [] }
      for (idx, item) in list.enumerated() {
        let title = ((item["title"] as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let instructions = ((item["instructions"] as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        if title.isEmpty && instructions.isEmpty { continue }
        rawTasks.append(RawPlan(
          key: ((item["key"] as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            ? "t\(idx + 1)" : ((item["key"] as? String) ?? "t\(idx + 1)"),
          title: title.isEmpty ? String(instructions.prefix(80)) : title,
          instructions: instructions.isEmpty ? title : instructions,
          assignee: resolveAssignee((item["assigneeAccountId"] as? String) ?? (item["assignee"] as? String) ?? ""),
          dependsOnKeys: ((item["dependsOnKeys"] as? [Any]) ?? (item["dependsOn"] as? [Any]) ?? [])
            .compactMap { $0 as? String },
          skillIds: ((item["skillIds"] as? [Any]) ?? []).compactMap { $0 as? String }
        ))
      }
    }
    if rawTasks.isEmpty {
      for line in text.components(separatedBy: .newlines) {
        let trimmed = line.trimmingCharacters(in: .whitespaces)
        guard trimmed.hasPrefix("- ") || trimmed.hasPrefix("* ") else { continue }
        let body = String(trimmed.dropFirst(2))
        let parts = body.components(separatedBy: "|").map {
          $0.trimmingCharacters(in: .whitespacesAndNewlines)
        }
        guard parts.count >= 2, !parts[0].isEmpty else { continue }
        let second = parts[1]
        let assigneeKnown = project.members.contains {
          $0.accountId == second || $0.alias.lowercased() == second.lowercased()
        }
        let instructions = assigneeKnown
          ? parts.dropFirst(2).joined(separator: " | ")
          : parts.dropFirst().joined(separator: " | ")
        rawTasks.append(RawPlan(
          key: "t\(rawTasks.count + 1)",
          title: String(parts[0].prefix(300)),
          instructions: instructions.isEmpty ? parts[0] : instructions,
          assignee: assigneeKnown ? resolveAssignee(second) : fallbackAssignee,
          dependsOnKeys: [],
          skillIds: []
        ))
        if rawTasks.count >= 60 { break }
      }
    }
    guard !rawTasks.isEmpty else {
      return ([], "The coordinator reply did not contain a usable task breakdown (no JSON task block or task list was found). Nothing was added; try Auto-plan again or add tasks manually.")
    }
    var idByKey: [String: String] = [:]
    for raw in rawTasks.prefix(60) where idByKey[raw.key] == nil {
      idByKey[raw.key] = UUID().uuidString.lowercased()
    }
    var tasks: [NetworkTask] = rawTasks.prefix(60).map { raw in
      NetworkTask(
        id: idByKey[raw.key] ?? UUID().uuidString.lowercased(),
        title: raw.title,
        instructions: raw.instructions,
        assigneeAccountId: raw.assignee,
        dependsOn: raw.dependsOnKeys.compactMap { idByKey[$0] },
        status: "pending",
        result: "",
        error: "",
        skillIds: Array(raw.skillIds.prefix(8))
      )
    }
    for i in tasks.indices {
      tasks[i].dependsOn = tasks[i].dependsOn.filter { $0 != tasks[i].id }
    }
    var guardCount = 0
    while !networkDependencyCycle(tasks).isEmpty && guardCount < 120 {
      guardCount += 1
      let cycle = networkDependencyCycle(tasks)
      guard cycle.count >= 2,
            let lastIdx = tasks.firstIndex(where: { $0.id == cycle[cycle.count - 2] })
      else { break }
      tasks[lastIdx].dependsOn = tasks[lastIdx].dependsOn.filter { $0 != cycle[0] }
    }
    return (tasks, "")
  }

  /// Starts async coordinator planning; proposed tasks land as pending
  /// drafts for human review and are never auto-run.
  private func startNetworkPlan(_ projectId: String) throws -> NetworkProject {
    guard let p = networkProject(projectId) else { throw AppError("Project not found.") }
    let errors = validateNetworkProject(p, forPlan: true)
    guard errors.isEmpty else { throw AppError(errors.joined(separator: " ")) }
    guard !networkPlanningProjects.contains(projectId) else {
      throw AppError("Auto-plan is already running for this project; wait for the coordinator's proposal.")
    }
    guard !networkRunningProjects.contains(projectId) else {
      throw AppError("Wait for the current run to finish before auto-planning.")
    }
    networkPlanningProjects.insert(projectId)
    networkLog(projectId, "Auto-plan started: asking the coordinator for a task breakdown. Proposed tasks will land as drafts for your review; nothing runs automatically.")
    _ = persistAndEmit()
    Task { @MainActor [weak self] in
      await self?.runNetworkPlan(projectId)
    }
    return networkProject(projectId) ?? p
  }

  private func runNetworkPlan(_ projectId: String) async {
    defer { networkPlanningProjects.remove(projectId) }
    guard let p = networkProject(projectId),
          let coordinator = p.members.first(where: { $0.role == "coordinator" })
    else { return }
    // Planning is dispatched like a task but never lands on the board.
    let planTask = NetworkTask(
      id: "plan-\(UUID().uuidString.lowercased())",
      title: "Auto-plan",
      instructions: "",
      assigneeAccountId: coordinator.accountId,
      dependsOn: [],
      status: "running",
      result: "",
      error: "",
      skillIds: []
    )
    let outcome = await dispatchNetworkPrompt(
      project: p, member: coordinator, task: planTask,
      promptOverride: buildNetworkPlanPrompt(p)
    )
    guard let idx = store.networkProjects.firstIndex(where: { $0.id == projectId }) else { return }
    switch outcome {
    case .done(let reply):
      let parsed = parseNetworkPlanReply(reply, project: store.networkProjects[idx])
      if parsed.tasks.isEmpty {
        networkLog(projectId, "Auto-plan failed: \(parsed.error)")
        notice = "Auto-plan failed: \(parsed.error)"
      } else {
        let room = max(0, 60 - store.networkProjects[idx].tasks.count)
        let added = Array(parsed.tasks.prefix(room))
        store.networkProjects[idx].tasks.append(contentsOf: added)
        if store.networkProjects[idx].status != "running" {
          store.networkProjects[idx].status = "draft"
        }
        networkLog(projectId, "Auto-plan proposed \(added.count) draft task(s). Review, edit, and assign them, then press Run.")
        notice = "Auto-plan proposed \(added.count) draft task(s) for \"\(store.networkProjects[idx].name)\"; review them before running."
      }
    case .blocked(let reason), .failed(let reason, _):
      networkLog(projectId, "Auto-plan failed: \(reason)")
      notice = "Auto-plan failed: \(reason)"
    case .cancelled:
      networkLog(projectId, "Auto-plan cancelled.")
    }
    _ = persistAndEmit()
  }

  /// Pause/resume/cancel/retry/reassign; mirrors applyNetworkControl in
  /// src/shared/network.ts. Returns the updated project.
  private func controlNetworkProject(
    _ projectId: String, action: String, taskId: String, accountId: String
  ) throws -> NetworkProject {
    guard let idx = store.networkProjects.firstIndex(where: { $0.id == projectId }) else {
      throw AppError("Project not found.")
    }
    var shouldRun = false
    switch action {
    case "pause":
      guard store.networkProjects[idx].status == "running" else {
        throw AppError("Only a running project can be paused.")
      }
      store.networkProjects[idx].status = "paused"
      networkLog(projectId, "Run paused. Tasks already running will finish; no new tasks will start.")
    case "resume":
      guard store.networkProjects[idx].status == "paused" else {
        throw AppError("Only a paused project can be resumed.")
      }
      store.networkProjects[idx].status = "running"
      networkLog(projectId, "Run resumed.")
      shouldRun = true
    case "cancel":
      guard ["running", "paused"].contains(store.networkProjects[idx].status) else {
        throw AppError("Only a running or paused project can be cancelled.")
      }
      store.networkProjects[idx].status = "cancelled"
      for i in store.networkProjects[idx].tasks.indices
      where store.networkProjects[idx].tasks[i].status == "running" {
        store.networkProjects[idx].tasks[i].status = "blocked"
        store.networkProjects[idx].tasks[i].error =
          "Run cancelled by the user before this task finished. Retry to run it again."
      }
      networkLog(projectId, "Run cancelled. Unfinished tasks can be retried.")
      // Best effort: stop generation in the member chats we dispatched to.
      for accId in networkActiveAccounts {
        if let entry = warmPool[accId] {
          let host = entry.webView.url?.host ?? "muse.ai"
          let adapter = resolveAdapterForHost(store.siteAdapterOverrides, host: host)
          entry.webView.evaluateJavaScript(
            MuseScripts.buildStopGroupWebViewJs(adapter: adapter), completionHandler: nil
          )
        }
      }
    case "retryTask":
      guard let tIdx = store.networkProjects[idx].tasks.firstIndex(where: { $0.id == taskId }) else {
        throw AppError("Task not found.")
      }
      guard store.networkProjects[idx].tasks[tIdx].status != "running" else {
        throw AppError("That task is already running.")
      }
      if store.networkProjects[idx].tasks[tIdx].status == "done",
         store.networkProjects[idx].status == "running" {
        throw AppError("Wait for the current run to finish before retrying a completed task.")
      }
      let title = store.networkProjects[idx].tasks[tIdx].title
      store.networkProjects[idx].tasks[tIdx].status = "pending"
      store.networkProjects[idx].tasks[tIdx].result = ""
      store.networkProjects[idx].tasks[tIdx].error = ""
      for i in store.networkProjects[idx].tasks.indices
      where store.networkProjects[idx].tasks[i].status == "blocked"
        && store.networkProjects[idx].tasks[i].dependsOn.contains(taskId) {
        store.networkProjects[idx].tasks[i].status = "pending"
        store.networkProjects[idx].tasks[i].error = ""
      }
      // Retrying a worker after integration invalidates the final result;
      // the integration task re-runs when its dependencies are done again.
      if store.networkIntegrationTaskIds[projectId] != taskId,
         !store.networkProjects[idx].finalResult.isEmpty {
        store.networkProjects[idx].finalResult = ""
        if let integrationId = store.networkIntegrationTaskIds[projectId],
           let iIdx = store.networkProjects[idx].tasks.firstIndex(where: { $0.id == integrationId }),
           store.networkProjects[idx].tasks[iIdx].status == "done" {
          store.networkProjects[idx].tasks[iIdx].status = "pending"
          store.networkProjects[idx].tasks[iIdx].result = ""
          store.networkProjects[idx].tasks[iIdx].error = ""
        }
        networkLog(projectId, "Final result cleared because a task is being retried; integration will run again.")
      }
      store.networkProjects[idx].status = "running"
      networkLog(projectId, "Retrying task \"\(title.isEmpty ? "Untitled task" : title)\".")
      shouldRun = true
    case "reassignTask":
      guard let tIdx = store.networkProjects[idx].tasks.firstIndex(where: { $0.id == taskId }) else {
        throw AppError("Task not found.")
      }
      guard store.networkProjects[idx].tasks[tIdx].status != "running" else {
        throw AppError("That task is running; pause or cancel the run before reassigning it.")
      }
      guard let member = store.networkProjects[idx].members.first(where: { $0.accountId == accountId }) else {
        throw AppError("Choose a team member to reassign the task to.")
      }
      let title = store.networkProjects[idx].tasks[tIdx].title
      store.networkProjects[idx].tasks[tIdx].assigneeAccountId = member.accountId
      if ["failed", "blocked"].contains(store.networkProjects[idx].tasks[tIdx].status) {
        store.networkProjects[idx].tasks[tIdx].status = "pending"
        store.networkProjects[idx].tasks[tIdx].error = ""
      }
      networkLog(projectId, "Task \"\(title.isEmpty ? "Untitled task" : title)\" reassigned to \(member.alias).")
      shouldRun = store.networkProjects[idx].status == "running"
    default:
      throw AppError("Unknown control action: \(action)")
    }
    _ = persistAndEmit()
    if shouldRun {
      // Reuse the run starter for validation + integration-task upkeep;
      // it is a no-op spawn when the engine is already active.
      _ = try startNetworkRun(projectId)
    }
    return networkProject(projectId) ?? store.networkProjects[idx]
  }

  private enum NetworkDispatchOutcome {
    case done(String)
    case blocked(String)
    case failed(String, partial: String)
    case cancelled
  }

  private func dispatchNetworkTask(projectId: String, taskId: String) async {
    guard let p = networkProject(projectId),
          let task = p.tasks.first(where: { $0.id == taskId }),
          let member = p.members.first(where: { $0.accountId == task.assigneeAccountId })
    else {
      networkTaskOutcome(
        projectId: projectId, taskId: taskId, status: "blocked", result: "",
        error: "The assignee is no longer a team member. Reassign this task, then retry."
      )
      return
    }
    if let idx = store.networkProjects.firstIndex(where: { $0.id == projectId }),
       let tIdx = store.networkProjects[idx].tasks.firstIndex(where: { $0.id == taskId }) {
      store.networkProjects[idx].tasks[tIdx].status = "running"
      store.networkProjects[idx].tasks[tIdx].error = ""
    }
    networkLog(projectId, "Dispatching \"\(task.title)\" to \(member.alias) (\(member.role)).")
    _ = persistAndEmit()

    let outcome = await dispatchNetworkPrompt(project: p, member: member, task: task, promptOverride: nil)
    switch outcome {
    case .done(let reply):
      networkLog(projectId, "\"\(task.title)\" done (\(member.alias)); reply text captured to the board.")
      networkTaskOutcome(projectId: projectId, taskId: taskId, status: "done", result: reply, error: "")
    case .blocked(let reason):
      networkLog(projectId, "\"\(task.title)\" blocked: \(reason)")
      networkTaskOutcome(projectId: projectId, taskId: taskId, status: "blocked", result: "", error: reason)
    case .failed(let reason, let partial):
      networkLog(projectId, "\"\(task.title)\" failed: \(reason)")
      networkTaskOutcome(projectId: projectId, taskId: taskId, status: "failed", result: partial, error: reason)
    case .cancelled:
      networkTaskOutcome(
        projectId: projectId, taskId: taskId, status: "blocked", result: "",
        error: "Run cancelled by the user before this task finished. Retry to run it again."
      )
    }
  }

  /// Sends one prompt into the member's dedicated project chat and waits
  /// for the reply text. Shared by task dispatch and coordinator planning.
  private func dispatchNetworkPrompt(
    project: NetworkProject, member: NetworkMember, task: NetworkTask, promptOverride: String?
  ) async -> NetworkDispatchOutcome {
    let projectId = project.id
    func isCancelled() -> Bool {
      networkProject(projectId)?.status == "cancelled"
    }
    guard let account = store.accounts.first(where: { $0.id == member.accountId }) else {
      return .blocked("\(member.alias): account no longer exists. Reassign this task to another member.")
    }
    if account.authState == "logged_out" {
      return .blocked("\(member.alias) is signed out. Sign in to that account, then retry this task.")
    }
    if evaluateAccountQuota(account).depleted {
      return .blocked("\(member.alias) is out of quota. Reassign this task or wait for quota to reset, then retry.")
    }
    if transferInProgress || skillAttachInProgress {
      return .blocked("A chat Transfer or Skills attach is using an account chat. Retry this task when it finishes.")
    }

    // Serialize with group-chat turns on the same account so two prompts
    // never collide in one webview (same lock group dispatch uses).
    let busyKey = "muse:\(member.accountId)"
    retainGroupMember(busyKey)
    layoutWebViews()
    defer { releaseGroupMember(busyKey) }
    let lockDeadline = nowMs() + 20 * 60 * 1000
    while activeMemberTurns.contains(busyKey) {
      if isCancelled() { return .cancelled }
      if nowMs() > lockDeadline {
        return .blocked("\(member.alias) stayed busy with another chat turn for 20 minutes. Retry this task.")
      }
      try? await Task.sleep(nanoseconds: 250_000_000)
    }
    if isCancelled() { return .cancelled }
    activeMemberTurns.insert(busyKey)
    networkActiveAccounts.insert(member.accountId)
    defer {
      activeMemberTurns.remove(busyKey)
      networkActiveAccounts.remove(member.accountId)
    }

    let entry: WarmMuseView
    do {
      entry = try await ensureAccountView(member.accountId, foreground: false)
    } catch {
      return .blocked("Could not open \(member.alias)'s account view: \(error.localizedDescription). Retry this task.")
    }
    setBackgroundSuspended(entry, false)
    layoutWebViews()
    defer {
      entry.lastUsedMs = nowMs()
      if !entry.isForeground && store.settings.pauseBackgroundConnections {
        scheduleBackgroundHibernate(for: entry, delaySeconds: 2.5)
      }
    }
    for _ in 0..<60 where !entry.ready {
      if isCancelled() { return .cancelled }
      try? await Task.sleep(nanoseconds: 350_000_000)
    }
    await wakeAndSettleGroupWebView(entry)
    if isCancelled() { return .cancelled }

    let host = entry.webView.url?.host ?? "muse.ai"
    let adapter = resolveAdapterForHost(store.siteAdapterOverrides, host: host)

    // Dedicated project chat for this member (group side-chat machinery).
    let threadError = await ensureNetworkThread(
      entry: entry, adapter: adapter, projectId: projectId, accountId: member.accountId
    )
    if isCancelled() { return .cancelled }
    if let threadError {
      return .blocked(threadError)
    }

    // Resolve skills (member + task, or coordinator member skills for
    // planning). Missing/disabled skills are reported, never faked.
    var skillIds: [String] = []
    for sid in member.skillIds + task.skillIds where !skillIds.contains(sid) {
      skillIds.append(sid)
      if skillIds.count >= 8 { break }
    }
    var skills: [SkillRecord] = []
    for sid in skillIds {
      if let sk = store.skills.first(where: { $0.id == sid }), sk.enabled {
        skills.append(sk)
      } else {
        networkLog(projectId, "Skill \(sid) attached to \"\(task.title)\" is missing or disabled in the library; dispatching without it.")
      }
    }

    let depOutputs = promptOverride == nil ? networkDepOutputs(project: project, task: task) : []
    let depText = networkDepText(depOutputs)
    let attachDepFile = depText.count > 12000
    var depFileName: String? = nil
    if attachDepFile {
      let slug = "\(project.name)-\(task.title)".lowercased()
        .replacingOccurrences(of: "[^a-z0-9]+", with: "-", options: .regularExpression)
        .trimmingCharacters(in: CharacterSet(charactersIn: "-"))
      depFileName = "muse-network-inputs-\(slug.isEmpty ? "task" : String(slug.prefix(60))).md"
    }

    func makePrompt(attachedSkillNames: [String], inlineSkills: [(name: String, content: String)], useDepFile: Bool) -> String {
      if let promptOverride {
        if inlineSkills.isEmpty && attachedSkillNames.isEmpty { return promptOverride }
        var head = promptOverride
        if !attachedSkillNames.isEmpty {
          let names = attachedSkillNames.map { "\"\($0.replacingOccurrences(of: "\"", with: "'"))\"" }.joined(separator: ", ")
          head += "\n\n[Attached skills] The attached skill file(s) \(names) contain instructions for this work. Read and follow them."
        }
        for skill in inlineSkills {
          head += "\n\n[Skill: \"\(skill.name)\"]\n\(skill.content)"
        }
        return head
      }
      return buildNetworkPrompt(
        project: project, member: member, task: task, depOutputs: depOutputs,
        depFileName: useDepFile ? depFileName : nil,
        attachedSkillNames: attachedSkillNames, inlineSkills: inlineSkills
      )
    }

    // Baseline chat state, captured before anything is submitted, so the
    // new reply can be told apart from earlier project-chat turns.
    let baseline = await transferChatState(entry)
    let baselineUserTotal = (baseline["totalUserMessages"] as? Int) ?? 0
    let baselineMessages = (baseline["messages"] as? [[String: Any]]) ?? []
    let baselineAssistantCount = baselineMessages.filter { ($0["role"] as? String) == "assistant" }.count
    let baselineLastAssistant = baselineMessages.last(where: { ($0["role"] as? String) == "assistant" })
      .flatMap { ($0["content"] as? String) ?? ($0["text"] as? String) } ?? ""

    // Attach skill files (+ dependency file when large) with the prompt on
    // the last file, exactly like Skills attach; fall back to inlining
    // skill contents and dependency outputs in the message.
    var files: [(fileName: String, base64Data: String)] = []
    var usedNames: Set<String> = []
    for sk in skills {
      let slug = slugifySkillName(sk.slug.isEmpty ? sk.name : sk.slug)
      var fileName = "\(slug)-SKILL.md"
      var suffix = 2
      while usedNames.contains(fileName) {
        fileName = "\(slug)-\(suffix)-SKILL.md"
        suffix += 1
      }
      usedNames.insert(fileName)
      files.append((fileName, Data(serializeSkillMarkdown(sk).utf8).base64EncodedString()))
    }
    if attachDepFile, let depFileName {
      let content = "# Muse Network inputs for \"\(task.title)\"\n\nProject: \(project.name)\n\nThese are the completed outputs of the tasks this task depends on. Read them before starting.\n\n\(depText)\n"
      files.append((depFileName, Data(content.utf8).base64EncodedString()))
    }

    var submitted = false
    var fileError = ""
    if !files.isEmpty {
      let prompt = makePrompt(
        attachedSkillNames: skills.map(\.name), inlineSkills: [], useDepFile: attachDepFile
      )
      for (index, file) in files.enumerated() {
        if index > 0 { try? await Task.sleep(nanoseconds: 450_000_000) }
        if isCancelled() { return .cancelled }
        let isLast = index == files.count - 1
        let uploadJs = MuseScripts.buildUploadLocalFileJs(
          fileName: file.fileName,
          mimeType: guessMimeType(for: "md"),
          base64Data: file.base64Data,
          prompt: isLast ? prompt : "",
          autoSubmit: isLast
        )
        let raw = (try? await entry.webView.evaluateJavaScript(uploadJs)) as? String ?? "{}"
        let obj = transferJsonObject(raw)
        if (obj["ok"] as? Bool) == true {
          if isLast { submitted = true }
          continue
        }
        fileError = (obj["error"] as? String).flatMap { $0.isEmpty ? nil : $0 }
          ?? "the file could not be attached"
        break
      }
    }
    if !submitted {
      if !fileError.isEmpty {
        networkLog(projectId, "File attachment failed for \"\(task.title)\" (\(fileError)); sending skill/dependency content inline instead.")
        _ = persistAndEmit()
      }
      // Inline fallback caps dependency text so one huge output cannot
      // blow up the composer; truncation is stated in the prompt itself.
      var inlineDeps = depOutputs
      if depText.count > 60000 {
        inlineDeps = [(title: "Dependency outputs (truncated)", result: String(depText.prefix(60000)) + "\n\n[Truncated: dependency outputs exceeded 60000 characters and file attachment was unavailable.]")]
      }
      let prompt = makePrompt(
        attachedSkillNames: [],
        inlineSkills: skills.map { (name: $0.name, content: serializeSkillMarkdown($0)) },
        useDepFile: false
      )
      let finalPrompt: String
      if promptOverride == nil && depText.count > 60000 {
        finalPrompt = buildNetworkPrompt(
          project: project, member: member, task: task, depOutputs: inlineDeps,
          depFileName: nil, attachedSkillNames: [],
          inlineSkills: skills.map { (name: $0.name, content: serializeSkillMarkdown($0)) }
        )
      } else {
        finalPrompt = prompt
      }
      let injectJs = MuseScripts.buildInjectComposerJs(text: finalPrompt, autoSubmit: true)
      var lastError = ""
      for attempt in 0..<5 {
        if attempt > 0 { try? await Task.sleep(nanoseconds: 600_000_000) }
        if isCancelled() { return .cancelled }
        let raw = (try? await entry.webView.evaluateJavaScript(injectJs)) as? String ?? "{}"
        let obj = transferJsonObject(raw)
        if (obj["ok"] as? Bool) == true {
          submitted = true
          break
        }
        if let err = obj["error"] as? String, !err.isEmpty { lastError = err }
      }
      guard submitted else {
        let detail = lastError.isEmpty ? "" : " (\(lastError))"
        return .failed("The task prompt could not be sent in \(member.alias)'s project chat\(detail). Check that chat, then retry.", partial: "")
      }
    }

    // Wait for the reply: require submission evidence, then a settled
    // (not generating) chat with a new assistant message. A pending
    // approval keeps the wait going and is surfaced in the activity log.
    let deadline = nowMs() + 15 * 60 * 1000
    let waitStarted = nowMs()
    var sawSubmitted = false
    var idlePolls = 0
    var approvalLogged = false
    var nudgeSent = false
    var latestAssistant = ""
    while nowMs() < deadline {
      try? await Task.sleep(nanoseconds: 2_000_000_000)
      if isCancelled() { return .cancelled }
      let state = await transferChatState(entry)
      // Capture the dedicated chat URL once the thread exists so later
      // tasks return to this same chat.
      if let url = state["url"] as? String,
         let captured = GroupThreadHelper.normalizeGroupThreadUrl(url, patterns: adapter.threadUrlPatterns) {
        saveNetworkThreadBinding(projectId: projectId, accountId: member.accountId, url: captured)
      }
      let messages = (state["messages"] as? [[String: Any]]) ?? []
      let assistantMessages = messages.filter { ($0["role"] as? String) == "assistant" }
      if let last = assistantMessages.last,
         let text = (last["content"] as? String) ?? (last["text"] as? String),
         assistantMessages.count > baselineAssistantCount || text != baselineLastAssistant {
        latestAssistant = text.trimmingCharacters(in: .whitespacesAndNewlines)
      }
      let userTotal = (state["totalUserMessages"] as? Int) ?? 0
      let isGenerating = (state["isGenerating"] as? Bool) ?? false
      let hasPendingApproval = (state["hasPendingApproval"] as? Bool) ?? false
      if isGenerating || hasPendingApproval || userTotal > baselineUserTotal {
        sawSubmitted = true
      }
      if hasPendingApproval {
        idlePolls = 0
        if !approvalLogged {
          approvalLogged = true
          networkLog(projectId, "\"\(task.title)\" is waiting on an approval in \(member.alias)'s project chat.")
          _ = persistAndEmit()
        }
        continue
      }
      if isGenerating {
        idlePolls = 0
        continue
      }
      if sawSubmitted {
        idlePolls += 1
        if idlePolls >= 2 {
          if latestAssistant.isEmpty {
            return .failed("\(member.alias) finished without a readable text reply in the project chat. Open that chat to see what happened, then retry.", partial: "")
          }
          return .done(latestAssistant)
        }
        continue
      }
      if !nudgeSent && nowMs() - waitStarted >= 20_000 {
        nudgeSent = true
        _ = try? await entry.webView.evaluateJavaScript(MuseScripts.buildSubmitComposerJs())
      }
    }
    if sawSubmitted {
      return .failed("Timed out after 15 minutes waiting for \(member.alias) to finish \"\(task.title)\" (an approval may still be pending in the project chat). Any partial reply text is kept on the task; retry to run it again.", partial: latestAssistant)
    }
    return .failed("The task prompt did not appear to be submitted in \(member.alias)'s project chat. Check that chat, then retry.", partial: "")
  }

  private func saveNetworkThreadBinding(projectId: String, accountId: String, url: String) {
    if store.networkThreadBindings[projectId]?[accountId] == url { return }
    var byAccount = store.networkThreadBindings[projectId] ?? [:]
    byAccount[accountId] = url
    store.networkThreadBindings[projectId] = byAccount
    StorePersistence.saveAtomic(store, to: storeUrl)
  }

  /// Opens (or returns to) the member's dedicated project chat, reusing
  /// the group side-chat probe/new/return scripts. Returns an error
  /// reason when isolation cannot be confirmed; sending is then blocked
  /// rather than polluting the member's main chat.
  private func ensureNetworkThread(
    entry: WarmMuseView, adapter: SiteAdapterConfig, projectId: String, accountId: String
  ) async -> String? {
    func evalJsonObj(_ js: String) async -> [String: Any] {
      guard let raw = (try? await entry.webView.evaluateJavaScript(js)) as? String,
            let parsed = try? JSONSerialization.jsonObject(with: Data(raw.utf8)) as? [String: Any]
      else { return [:] }
      return parsed
    }
    let host = entry.webView.url?.host ?? "muse.ai"
    guard GroupThreadHelper.isMuseHost(host) else { return nil }
    let probeJs = MuseScripts.buildGroupThreadProbeJs(adapter: adapter)
    let bound = store.networkThreadBindings[projectId]?[accountId]
      .flatMap { GroupThreadHelper.normalizeGroupThreadUrl($0, patterns: adapter.threadUrlPatterns) }

    func currentUrl(_ probe: [String: Any]) -> String {
      GroupThreadHelper.captureThreadUrl(
        wvUrl: entry.webView.url?.absoluteString ?? "",
        jsLocationHref: probe["url"] as? String,
        anchored: true,
        patterns: adapter.threadUrlPatterns
      ) ?? GroupThreadHelper.probeThreadUrl(probe: probe, patterns: adapter.threadUrlPatterns)
        ?? (probe["url"] as? String)
        ?? entry.webView.url?.absoluteString ?? ""
    }

    if let bound {
      var probe = await evalJsonObj(probeJs)
      if (probe["loggedOut"] as? Bool) == true {
        return "This account's login session has expired. Sign in again in the workspace, then retry this task."
      }
      if !GroupThreadHelper.boundThreadUrlMismatch(currentUrl: currentUrl(probe), boundThreadUrl: bound) {
        return nil
      }
      let returnJs = MuseScripts.buildGroupReturnToThreadJs(boundThreadUrl: bound)
      for _ in 0..<2 {
        _ = await evalJsonObj(returnJs)
        try? await Task.sleep(nanoseconds: 650_000_000)
        probe = await evalJsonObj(probeJs)
        if !GroupThreadHelper.boundThreadUrlMismatch(currentUrl: currentUrl(probe), boundThreadUrl: bound) {
          return nil
        }
      }
      if let targetUrl = URL(string: bound) {
        entry.ready = false
        entry.webView.load(URLRequest(url: targetUrl))
        for _ in 0..<35 where !entry.ready {
          try? await Task.sleep(nanoseconds: 350_000_000)
        }
        try? await Task.sleep(nanoseconds: 400_000_000)
        probe = await evalJsonObj(probeJs)
        if !GroupThreadHelper.boundThreadUrlMismatch(currentUrl: currentUrl(probe), boundThreadUrl: bound) {
          return nil
        }
      }
      return "Could not switch back to the member's dedicated project chat; sending was blocked to avoid polluting the main chat. Open the account, then retry this task."
    }

    // No binding yet: wait for hydration, adopt an empty thread when the
    // account is parked on one, otherwise click "New chat" (side chat).
    var probe: [String: Any] = [:]
    for _ in 0..<20 {
      probe = await evalJsonObj(probeJs)
      if (probe["loggedOut"] as? Bool) == true {
        return "This account's login session has expired. Sign in again in the workspace, then retry this task."
      }
      if (probe["hasComposer"] as? Bool) == true { break }
      try? await Task.sleep(nanoseconds: 500_000_000)
    }
    if let adopted = GroupThreadHelper.canAdoptCurrentEmptyThread(probe: probe, patterns: adapter.threadUrlPatterns) {
      saveNetworkThreadBinding(projectId: projectId, accountId: accountId, url: adopted)
      return nil
    }
    let before = GroupThreadHelper.probeThreadUrl(probe: probe, patterns: adapter.threadUrlPatterns)
    let newClickJs = MuseScripts.buildGroupNewThreadClickJs(adapter: adapter)
    for attempt in 0..<4 {
      if attempt > 0 {
        _ = await evalJsonObj(MuseScripts.relayOpenSideChatsJs)
        try? await Task.sleep(nanoseconds: 650_000_000)
      }
      var clickRes = await evalJsonObj(newClickJs)
      if (clickRes["clicked"] as? Bool) != true {
        _ = await evalJsonObj(MuseScripts.relayOpenSideChatsJs)
        try? await Task.sleep(nanoseconds: 550_000_000)
        clickRes = await evalJsonObj(newClickJs)
      }
      if (clickRes["clicked"] as? Bool) == true {
        for _ in 0..<10 {
          try? await Task.sleep(nanoseconds: 350_000_000)
          let p2 = await evalJsonObj(probeJs)
          if let newUrl = GroupThreadHelper.probeThreadUrl(probe: p2, patterns: adapter.threadUrlPatterns),
             newUrl != before {
            saveNetworkThreadBinding(projectId: projectId, accountId: accountId, url: newUrl)
            return nil
          }
          let path = ((p2["pathname"] as? String) ?? "").lowercased()
          if ((p2["hasComposer"] as? Bool) ?? false) && (path.contains("/new") || path.contains("/draft")) {
            return nil
          }
        }
      }
      try? await Task.sleep(nanoseconds: 700_000_000)
    }
    return "Dedicated project chat creation was not confirmed (the page may not have finished loading); sending was blocked to avoid polluting the main chat. Warm up the account, then retry this task."
  }

  // MARK: Muse Network relay RPC payloads

  private func networkSummaryPayload(_ p: NetworkProject) -> [String: Any] {
    var counts: [String: Int] = ["pending": 0, "running": 0, "done": 0, "failed": 0, "blocked": 0]
    for task in p.tasks { counts[task.status, default: 0] += 1 }
    return [
      "id": p.id,
      "name": p.name,
      "goal": p.goal,
      "status": p.status,
      "memberCount": p.members.count,
      "taskCounts": counts,
      "updatedAtMs": p.updatedAtMs,
    ]
  }

  // MARK: - Shell WebView Navigation & Bridge Origin Guard

  private func isBundledUiUrl(_ url: URL?) -> Bool {
    guard let url, url.isFileURL,
          let uiDir = Bundle.main.resourceURL?.appendingPathComponent("ui", isDirectory: true).standardizedFileURL.resolvingSymlinksInPath() else {
      return false
    }
    let targetPath = url.standardizedFileURL.resolvingSymlinksInPath().path
    let basePath = uiDir.path.hasSuffix("/") ? uiDir.path : uiDir.path + "/"
    return targetPath.hasPrefix(basePath)
  }

  func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction, decisionHandler: @escaping @MainActor (WKNavigationActionPolicy) -> Void) {
    if webView === uiWebView {
      if isBundledUiUrl(navigationAction.request.url) {
        decisionHandler(.allow)
      } else {
        if let u = navigationAction.request.url, isSafeExternalHttpUrl(u) {
          NSWorkspace.shared.open(u)
        }
        decisionHandler(.cancel)
      }
      return
    }
    decisionHandler(.allow)
  }

  // MARK: - Bridge Router (WKScriptMessageHandlerWithReply)

  func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) async -> (Any?, String?) {
    guard message.webView === uiWebView,
          message.frameInfo.isMainFrame,
          isBundledUiUrl(message.frameInfo.request.url) else {
      return (nil, "Bridge call from an untrusted source rejected")
    }
    guard let body = message.body as? [String: Any],
          let method = body["method"] as? String else {
      return (nil, "Invalid bridge request")
    }
    let args = (body["args"] as? [Any]) ?? []
    do {
      let result = try await dispatch(method: method, args: args)
      return (result, nil)
    } catch {
      return (nil, error.localizedDescription)
    }
  }

  private func toJsonObj<T: Encodable>(_ value: T) throws -> Any {
    let data = try JSONEncoder().encode(value)
    return try JSONSerialization.jsonObject(with: data)
  }

  private func decodeArg<T: Decodable>(_ raw: Any?, as type: T.Type) throws -> T {
    guard let raw, !(raw is NSNull) else { throw AppError("Missing required parameter") }
    let data = try JSONSerialization.data(withJSONObject: raw)
    return try JSONDecoder().decode(type, from: data)
  }

  private func dispatch(method: String, args: [Any]) async throws -> Any {
    switch method {
    case "getSnapshot":
      return try toJsonObj(makeSnapshot())

    case "setSection":
      activeSection = (args.first as? String) ?? "accounts"
      notice = nil
      layoutWebViews()
      let snap = makeSnapshot()
      emitSnapshot(snap)
      return try toJsonObj(snap)

    case "setModalOpen":
      modalOpen = (args.first as? Bool) ?? false
      layoutWebViews()
      return true

    case "setSidebarCollapsed":
      sidebarCollapsed = (args.first as? Bool) ?? false
      layoutWebViews()
      return true

    case "reportStageLayout":
      if let dict = args.first as? [String: Any] {
        if let expanded = dict["railHoverExpanded"] as? Bool {
          railHoverExpanded = expanded
        }
        let rawW = (dict["sidebarWidth"] as? Double) ?? (dict["sidebarWidth"] as? NSNumber)?.doubleValue
        let nextW: CGFloat? = rawW.map { CGFloat(min(max($0, 56.0), 420.0)) }
        let changed: Bool = {
          switch (measuredSidebarWidth, nextW) {
          case (nil, nil): return false
          case let (a?, b?): return abs(a - b) >= 1.0
          default: return true
          }
        }()
        if changed {
          measuredSidebarWidth = nextW
          layoutWebViews(animated: true)
        }
      }
      return true

    case "startWindowDrag":
      let ev = lastWindowMouseDown ?? uiWebView.lastMouseDownEvent ?? NSApp.currentEvent
      if let ev, (NSEvent.pressedMouseButtons & 1) != 0 {
        DispatchQueue.main.async { [weak self] in
          guard let self, (NSEvent.pressedMouseButtons & 1) != 0 else { return }
          self.window.performDrag(with: ev)
        }
      }
      return true

    case "toggleWindowZoom":
      window.performZoom(nil)
      return true

    case "setMiniMode":
      let next = (args.first as? Bool) ?? !miniMode
      if next != miniMode {
        miniMode = next
        if miniMode {
          window.saveFrame(usingName: "MuseManagerMainWindow")
          window.setFrameAutosaveName("")
          preMiniFrame = window.frame
          window.minSize = NSSize(width: 360, height: 500)
          window.level = .floating
          let screenFrame = window.screen?.visibleFrame ?? NSScreen.main?.visibleFrame ?? NSRect(x: 0, y: 0, width: 1440, height: 900)
          let w: CGFloat = 420
          let h: CGFloat = min(680, screenFrame.height - 40)
          let x = screenFrame.maxX - w - 20
          let y = screenFrame.maxY - h - 20
          window.setFrame(NSRect(x: x, y: y, width: w, height: h), display: true, animate: true)
        } else {
          window.level = .normal
          window.minSize = NSSize(width: 980, height: 640)
          if let saved = preMiniFrame {
            window.setFrame(saved, display: true, animate: true)
          }
          window.setFrameAutosaveName("MuseManagerMainWindow")
        }
        positionTrafficLights()
        layoutWebViews()
      }
      return ["mini": miniMode]

    case "setSplitView":
      let rawId = ((args.first as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
      let rawRatio = (args.count > 1 ? (args[1] as? NSNumber)?.doubleValue : nil) ?? -1
      if rawRatio > 0 {
        splitRatio = CGFloat(max(0.28, min(0.72, rawRatio)))
      }
      if rawId.isEmpty {
        splitSecondaryAccountId = nil
      } else if store.accounts.contains(where: { $0.id == rawId }), rawId != activeAccountId {
        splitSecondaryAccountId = rawId
        _ = try? await ensureAccountView(rawId, foreground: true)
      }
      layoutWebViews()
      return [
        "secondaryAccountId": splitSecondaryAccountId as Any,
        "ratio": Double(splitRatio),
      ]

    case "setActiveMuseZoom":
      let delta = (args.first as? NSNumber)?.doubleValue ?? 0
      guard let id = activeAccountId, let entry = warmPool[id] else {
        return ["zoomPercent": 100]
      }
      let nextZoom: CGFloat = delta == 0 ? 1.0 : max(0.6, min(1.8, entry.webView.pageZoom + CGFloat(delta)))
      entry.webView.pageZoom = nextZoom
      return ["zoomPercent": Int(round(nextZoom * 100))]

    case "freeBackgroundMemory":
      let freed = reclaimIdleBackgroundViews(forceAll: true)
      return ["freed": freed, "warmCount": warmPool.count]

    case "sendTestNotification":
      guard Bundle.main.bundleURL.pathExtension == "app", Bundle.main.bundleIdentifier != nil else {
        return ["ok": false, "error": "macOS system notifications are only supported when running as an installed .app"]
      }
      postDesktopNotification(
        title: "Muse Manager test notification",
        body: "System desktop notifications are working. You will be notified here when background tasks finish or wait for authorization.",
        accountId: activeAccountId ?? "test",
        force: true
      )
      return ["ok": true]

    case "scanScheduledTasks":
      var results: [[String: Any]] = []
      var retryAccounts: [(MuseAccountRecord, WKWebView)] = []
      var seenAccounts: Set<String> = []
      for acc in store.accounts {
        guard let entry = warmPool[acc.id], (entry.ready || acc.id == activeAccountId) else { continue }
        let raw = (try? await entry.webView.evaluateJavaScript(MuseScripts.scanScheduledTasksJs)) as? String ?? "{}"
        let obj = (try? JSONSerialization.jsonObject(with: Data(raw.utf8))) as? [String: Any]
        let list = (obj?["tasks"] as? [[String: Any]]) ?? []
        let hasRefreshable = (obj?["hasRefreshableActions"] as? Bool) ?? false
        if list.isEmpty && hasRefreshable {
          retryAccounts.append((acc, entry.webView))
          continue
        }
        seenAccounts.insert(acc.id)
        for (idx, item) in list.enumerated() {
          results.append([
            "id": "\(acc.id)_\(idx)",
            "accountId": acc.id,
            "accountAlias": acc.alias,
            "title": (item["title"] as? String) ?? "",
            "schedule": (item["schedule"] as? String) ?? "",
            "status": (item["status"] as? String) ?? "",
            "nextRun": (item["nextRun"] as? String) ?? "",
            "source": (item["source"] as? String) ?? "dom",
          ])
        }
      }
      if !retryAccounts.isEmpty {
        try? await Task.sleep(nanoseconds: 650_000_000)
        for (acc, webView) in retryAccounts where !seenAccounts.contains(acc.id) {
          let raw = (try? await webView.evaluateJavaScript(MuseScripts.scanScheduledTasksRetryJs)) as? String ?? "{}"
          guard let obj = try? JSONSerialization.jsonObject(with: Data(raw.utf8)) as? [String: Any],
                let list = obj["tasks"] as? [[String: Any]] else { continue }
          for (idx, item) in list.enumerated() {
            results.append([
              "id": "\(acc.id)_\(idx)",
              "accountId": acc.id,
              "accountAlias": acc.alias,
              "title": (item["title"] as? String) ?? "",
              "schedule": (item["schedule"] as? String) ?? "",
              "status": (item["status"] as? String) ?? "",
              "nextRun": (item["nextRun"] as? String) ?? "",
              "source": (item["source"] as? String) ?? "action",
            ])
          }
        }
      }
      return results

    case "createAccount":
      let p = (args.first as? [String: Any]) ?? [:]
      let proxy = try normalizeAccountProxy(p["proxyUrl"] as? String)
      let tz = ((p["timezone"] as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
      let cookieText = ((p["cookieText"] as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
      let cookies = cookieText.isEmpty ? [] : try parseCookieInput(cookieText)
      let emailHint = cookies.isEmpty ? nil : extractEmailHintFromCookies(cookies)
      let id = UUID().uuidString.lowercased()
      let rawAlias = ((p["alias"] as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
      let autoAlias = rawAlias.isEmpty
      let alias = !rawAlias.isEmpty ? rawAlias : (emailHint ?? (cookies.isEmpty ? "\(pendingLoginAliasPrefix) \(store.accounts.count + 1)" : "\(museAccountAliasPrefix) \(store.accounts.count + 1)"))
      let exp = cookies.isEmpty ? CookieExpirySummary(expiresAtMs: nil, sessionOnly: false) : summarizeCookieExpiry(cookies)
      let tags = normalizeTags(p["tags"])
      let pinned = (p["pinned"] as? Bool) ?? false
      let rec = MuseAccountRecord(
        id: id, alias: alias, email: emailHint, displayName: nil,
        note: String(((p["note"] as? String) ?? "").prefix(120)),
        createdAtMs: nowMs(), autoAlias: autoAlias, proxyUrl: proxy,
        timezone: tz.isEmpty ? nil : tz, avatarUrl: nil, quotaText: nil, quotaPercent: nil, quotaDetail: nil,
        authState: cookies.isEmpty ? "unknown" : "authenticated",
        cookieExpiresAtMs: exp.expiresAtMs, cookieSessionOnly: exp.sessionOnly, lastSyncedAtMs: nil,
        pinned: pinned, tags: tags
      )
      store.accounts.append(rec)
      activeAccountId = id
      store.lastActiveAccountId = id
      activeSection = "accounts"
      notice = cookies.isEmpty ? "Created “\(alias)”; complete sign-in on the right" : "Created “\(alias)” and imported \(cookies.count) cookies"
      let snap = persistAndEmit()
      _ = try await ensureAccountView(id, foreground: true, initialCookies: cookies.isEmpty ? nil : cookies, clearBeforeImport: false)
      if !cookies.isEmpty && emailHint == nil {
        scheduleSilentMetaEmailProbe(accountId: id, cookies: cookies)
      }
      layoutWebViews()
      return try toJsonObj(snap)

    case "selectAccount":
      guard let id = args.first as? String else { throw AppError("Missing account ID") }
      return try toJsonObj(try await selectAccount(id))

    case "updateAccount":
      let p = (args.first as? [String: Any]) ?? [:]
      guard let id = p["accountId"] as? String,
            let idx = store.accounts.firstIndex(where: { $0.id == id }) else { throw AppError("Account not found") }
      var needsRecreate = false
      if let a = (p["alias"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines), !a.isEmpty {
        let nextAlias = String(a.prefix(48))
        if nextAlias != store.accounts[idx].alias && !isPendingLoginAlias(nextAlias) {
          store.accounts[idx].alias = nextAlias
          store.accounts[idx].autoAlias = false
        }
      }
      if let n = p["note"] as? String { store.accounts[idx].note = String(n.prefix(120)) }
      if p.keys.contains("email") {
        let rawEmail = ((p["email"] as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        if rawEmail.isEmpty {
          store.accounts[idx].email = nil
          store.accounts[idx].emailLocked = false
          metaEmailProbedAtMs.removeValue(forKey: id)
        } else if rawEmail != store.accounts[idx].email {
          store.accounts[idx].email = String(rawEmail.prefix(120))
          store.accounts[idx].emailLocked = true
        }
      }
      if p.keys.contains("tags") { store.accounts[idx].tags = normalizeTags(p["tags"]) }
      if let pin = p["pinned"] as? Bool { store.accounts[idx].pinned = pin }
      if p.keys.contains("proxyUrl") {
        let np = try normalizeAccountProxy(p["proxyUrl"] as? String)
        if store.accounts[idx].proxyUrl != np { store.accounts[idx].proxyUrl = np; needsRecreate = true }
      }
      if p.keys.contains("timezone") {
        let ntz = ((p["timezone"] as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let cleanTz = ntz.isEmpty ? nil : ntz
        if store.accounts[idx].timezone != cleanTz { store.accounts[idx].timezone = cleanTz; needsRecreate = true }
      }
      var importedCookies: [CookieSpec]? = nil
      if let ck = (p["cookieText"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines), !ck.isEmpty {
        let parsed = try parseCookieInput(ck)
        importedCookies = parsed
        let eh = extractEmailHintFromCookies(parsed)
        store.accounts[idx].email = eh
        store.accounts[idx].displayName = nil
        store.accounts[idx].avatarUrl = nil
        store.accounts[idx].quotaText = nil
        store.accounts[idx].quotaPercent = nil
        store.accounts[idx].quotaDetail = nil
        if store.accounts[idx].autoAlias || isPendingLoginAlias(store.accounts[idx].alias) {
          let fallback = pendingLoginFallbackAlias(store.accounts[idx].alias)
          store.accounts[idx].alias = eh ?? fallback
          store.accounts[idx].autoAlias = true
        }
        let exp = summarizeCookieExpiry(parsed)
        store.accounts[idx].cookieExpiresAtMs = exp.expiresAtMs
        store.accounts[idx].cookieSessionOnly = exp.sessionOnly
        store.accounts[idx].authState = "authenticated"
        accountErrors.removeValue(forKey: id)
        notice = "Cleared the old session and imported \(parsed.count) cookies for “\(store.accounts[idx].alias)”"
        needsRecreate = true
      }
      if let importedCookies {
        metaEmailProbedAtMs.removeValue(forKey: id)
        _ = try await ensureAccountView(id, foreground: activeAccountId == id, initialCookies: importedCookies, clearBeforeImport: true)
        if store.accounts[idx].email == nil {
          scheduleSilentMetaEmailProbe(accountId: id, cookies: importedCookies)
        }
      } else if needsRecreate, let old = warmPool.removeValue(forKey: id) {
        old.webView.removeFromSuperview()
        if activeAccountId == id || splitSecondaryAccountId == id {
          _ = try await ensureAccountView(id, foreground: true)
        }
      }
      return try toJsonObj(persistAndEmit())

    case "deleteAccount":
      guard let id = args.first as? String,
            let idx = store.accounts.firstIndex(where: { $0.id == id }) else { throw AppError("Account not found") }
      let removed = store.accounts.remove(at: idx)
      if let entry = warmPool.removeValue(forKey: id) { entry.webView.removeFromSuperview() }
      if let mv = mobileMirrorPool.removeValue(forKey: id) { mv.webView.stopLoading(); mv.webView.removeFromSuperview() }
      accountBotStates.removeValue(forKey: id)
      accountAutoApproveCounts.removeValue(forKey: id)
      videoCooldownUntilMs.removeValue(forKey: id)
      let uuid = deterministicDataStoreUUID(for: id)
      try? await WKWebsiteDataStore.remove(forIdentifier: uuid)
      accountErrors.removeValue(forKey: id)
      lastKnownAccountUrls.removeValue(forKey: id)
      let key = MemberKey(kind: "muse", id: id)
      for i in store.groupChats.indices {
        store.groupChats[i].members.removeAll { $0 == key }
        store.groupChats[i].memberRoles.removeAll { $0.member == key }
        store.groupChats[i].threadBindings.removeAll { $0.member == key }
      }
      store.settings.relayVault.relayChainAccountIds.removeAll { $0 == id }
      store.settings.relayVault.peerRules.removeAll { $0.readerAccountId == id || $0.sourceAccountId == id }
      store.settings.relayVault.accountProfiles.removeAll { $0.accountId == id }
      relayVaultCooldowns.removeValue(forKey: id)
      relayVaultLatchedAccounts.remove(id)
      if splitSecondaryAccountId == id {
        splitSecondaryAccountId = nil
      }
      if activeAccountId == id {
        activeAccountId = store.accounts.first?.id
        store.lastActiveAccountId = activeAccountId
        if let nextId = activeAccountId { _ = try? await ensureAccountView(nextId, foreground: true) }
      }
      notice = "Deleted account “\(removed.alias)”"
      layoutWebViews()
      return try toJsonObj(persistAndEmit())

    case "clearAccountSession":
      guard let id = args.first as? String,
            let idx = store.accounts.firstIndex(where: { $0.id == id }) else { throw AppError("Account not found") }
      let uuid = deterministicDataStoreUUID(for: id)
      let ds = warmPool[id]?.dataStore ?? WKWebsiteDataStore(forIdentifier: uuid)
      await ds.removeData(ofTypes: WKWebsiteDataStore.allWebsiteDataTypes(), modifiedSince: .distantPast)
      accountAutoApproveCounts.removeValue(forKey: id)
      store.accounts[idx].authState = "logged_out"
      store.accounts[idx].email = nil
      store.accounts[idx].emailLocked = false
      store.accounts[idx].displayName = nil
      store.accounts[idx].avatarUrl = nil
      store.accounts[idx].quotaText = nil
      store.accounts[idx].quotaPercent = nil
      store.accounts[idx].quotaDetail = nil
      store.accounts[idx].cookieExpiresAtMs = nil
      store.accounts[idx].cookieSessionOnly = false
      accountErrors.removeValue(forKey: id)
      lastKnownAccountUrls.removeValue(forKey: id)
      warmPool[id]?.webView.load(URLRequest(url: URL(string: "https://muse.ai/")!))
      if let mv = mobileMirrorPool.removeValue(forKey: id) { mv.webView.stopLoading(); mv.webView.removeFromSuperview() }
      notice = "Cleared session data for “\(store.accounts[idx].alias)”; please sign in again"
      return try toJsonObj(persistAndEmit())

    case "reorderAccounts":
      let orderedIds = (args.first as? [String]) ?? []
      guard !orderedIds.isEmpty else { return try toJsonObj(makeSnapshot()) }
      var byId: [String: MuseAccountRecord] = [:]
      for acc in store.accounts { byId[acc.id] = acc }
      var next: [MuseAccountRecord] = []
      var seen: Set<String> = []
      for id in orderedIds {
        if let acc = byId[id], !seen.contains(id) {
          next.append(acc)
          seen.insert(id)
        }
      }
      for acc in store.accounts where !seen.contains(acc.id) {
        next.append(acc)
      }
      store.accounts = next
      return try toJsonObj(persistAndEmit())

    case "refreshAccountQuota":
      if let id = args.first as? String, !id.isEmpty {
        syncingAccountIds.insert(id)
        emitSnapshot()
        _ = try await ensureAccountView(id, foreground: id == activeAccountId)
        await probeAccountView(id, forceQuota: true)
        syncingAccountIds.remove(id)
        notice = "Synced the current account quota, avatar, and status"
        return try toJsonObj(persistAndEmit())
      } else {
        notice = "Syncing quota, email, and status for all accounts one by one…"
        let snap = makeSnapshot()
        emitSnapshot(snap)
        Task { @MainActor [weak self] in
          guard let self else { return }
          await self.refreshAllAccounts(includeCold: true)
          self.notice = "Finished syncing quota and status for all \(self.store.accounts.count) accounts"
          self.persistAndEmit()
        }
        return try toJsonObj(snap)
      }

    case "copyAccountCookies":
      guard let id = args.first as? String else { throw AppError("Missing account ID") }
      let fmt = (args.count > 1 ? args[1] as? String : nil) ?? "netscape"
      let cookies = await readCookies(fromAccountId: id)
      guard !cookies.isEmpty else { throw AppError("No Muse/Meta cookies in this account’s isolated container yet") }
      let text: String
      if fmt == "json" {
        let enc = JSONEncoder(); enc.outputFormatting = [.prettyPrinted]
        text = String(data: try enc.encode(cookies), encoding: .utf8) ?? "[]"
      } else if fmt == "header" {
        text = formatCookiesAsHeader(cookies)
      } else {
        text = formatCookiesAsNetscape(cookies)
      }
      NSPasteboard.general.clearContents()
      NSPasteboard.general.setString(text, forType: .string)
      notice = "Copied \(cookies.count) cookies (\(fmt.uppercased()))"
      emitSnapshot()
      return ["count": cookies.count, "format": fmt]

    case "testProxy":
      let res = try await testAccountProxy(args.first as? String)
      return try toJsonObj(res)

    case "togglePinAccount":
      guard let id = args.first as? String,
            let idx = store.accounts.firstIndex(where: { $0.id == id }) else { throw AppError("Account not found") }
      store.accounts[idx].pinned.toggle()
      notice = store.accounts[idx].pinned ? "Pinned account “\(store.accounts[idx].alias)”" : "Unpinned “\(store.accounts[idx].alias)”"
      return try toJsonObj(persistAndEmit())

    case "reloadActiveMuse":
      if let id = activeAccountId { warmPool[id]?.webView.reloadFromOrigin() }
      return true

    case "navigateActiveMuse":
      let action = (args.first as? String) ?? "home"
      guard let id = activeAccountId, let wv = warmPool[id]?.webView else { return false }
      if action == "back" {
        if wv.canGoBack { wv.goBack() }
      } else if action == "forward" {
        if wv.canGoForward { wv.goForward() }
      } else {
        wv.load(URLRequest(url: URL(string: "https://muse.ai/")!))
      }
      return true

    case "copyActiveMuseUrl":
      guard let id = activeAccountId, let wv = warmPool[id]?.webView else { throw AppError("Select a Muse account first") }
      let url = wv.url?.absoluteString ?? "https://muse.ai/"
      let writeClipboard = (args.first as? Bool) ?? true
      if writeClipboard {
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(url, forType: .string)
        notice = "Copied the current Muse page link"
        emitSnapshot()
      }
      return ["url": url]

    case "switchToBestQuotaAccount":
      guard let best = bestQuotaAccount(excluding: activeAccountId) else {
        throw AppError("No other signed-in account is available")
      }
      _ = try await selectAccount(best.id)
      notice = "Switched to “\(best.alias)”, which has the most quota available"
      return try toJsonObj(persistAndEmit())

    case "continueConversationOnBestAccount":
      guard let curId = activeAccountId, let curEntry = warmPool[curId] else {
        throw AppError("Open the Muse account you are chatting with first")
      }
      guard let best = bestQuotaAccount(excluding: curId) else {
        throw AppError("No other signed-in account is available to continue the conversation")
      }
      var raw = (try? await curEntry.webView.evaluateJavaScript(MuseScripts.relayReadChatJs)) as? String ?? "{}"
      var obj = (try? JSONSerialization.jsonObject(with: Data(raw.utf8)) as? [String: Any]) ?? [:]
      var msgs = (obj["messages"] as? [[String: Any]]) ?? []
      if msgs.isEmpty {
        raw = (try? await curEntry.webView.evaluateJavaScript(MuseScripts.exportConversationJs)) as? String ?? "{}"
        obj = (try? JSONSerialization.jsonObject(with: Data(raw.utf8)) as? [String: Any]) ?? [:]
        msgs = (obj["messages"] as? [[String: Any]]) ?? []
      }
      guard !msgs.isEmpty else {
        throw AppError("No conversation history could be extracted from the current page; use Continue on a conversation page first")
      }
      let recent = msgs.suffix(8)
      var chunks: [String] = []
      for m in recent {
        let role = ((m["role"] as? String) ?? "message").uppercased()
        let content = ((m["content"] as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        if content.isEmpty { continue }
        chunks.append("[\(role)]: \(String(content.prefix(900)))")
      }
      let joined = String(chunks.joined(separator: "\n\n").prefix(3600))
      let handoff = """
      Below is the context from my previous conversation. Please pick it up directly and continue helping (no need to re-summarize the background):

      \(joined)

      ---
      Please confirm you understand the background above; I will continue with my questions:
      """
      NSPasteboard.general.clearContents()
      NSPasteboard.general.setString(handoff, forType: .string)

      _ = try await selectAccount(best.id)
      if let targetEntry = warmPool[best.id] {
        for _ in 0..<24 where !targetEntry.ready {
          try? await Task.sleep(nanoseconds: 250_000_000)
        }
        try? await Task.sleep(nanoseconds: 350_000_000)
        let injectJs = MuseScripts.buildInjectComposerJs(text: handoff, autoSubmit: false)
        for _ in 0..<8 {
          if let resRaw = (try? await targetEntry.webView.evaluateJavaScript(injectJs)) as? String,
             let resObj = (try? JSONSerialization.jsonObject(with: Data(resRaw.utf8)) as? [String: Any]),
             (resObj["ok"] as? Bool) == true {
            break
          }
          try? await Task.sleep(nanoseconds: 350_000_000)
        }
      }
      notice = "Switched to “\(best.alias)” and filled the recent conversation context into the composer (also backed up to the clipboard)"
      return try toJsonObj(persistAndEmit())

    case "transferChatToAccount":
      guard let id = args.first as? String else { throw AppError("Missing target account ID") }
      return try toJsonObj(try await transferChatToAccount(id))

    case "upsertQuickPrompt":
      let p = (args.first as? [String: Any]) ?? [:]
      let label = ((p["label"] as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
      let content = ((p["content"] as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
      guard !label.isEmpty, !content.isEmpty else { throw AppError("Command name and content must not be empty") }
      if let eid = p["id"] as? String, !eid.isEmpty, let idx = store.quickPrompts.firstIndex(where: { $0.id == eid }) {
        store.quickPrompts[idx].label = String(label.prefix(20))
        store.quickPrompts[idx].content = String(content.prefix(2000))
      } else {
        store.quickPrompts.append(QuickPromptRecord(id: "qp-\(UUID().uuidString.prefix(8).lowercased())", label: String(label.prefix(20)), content: String(content.prefix(2000))))
      }
      notice = "Saved quick command “\(label)”"
      return try toJsonObj(persistAndEmit())

    case "deleteQuickPrompt":
      guard let id = args.first as? String else { throw AppError("Missing command ID") }
      store.quickPrompts.removeAll { $0.id == id }
      notice = "Deleted quick command"
      return try toJsonObj(persistAndEmit())

    case "openMetaAccountCenter":
      guard let id = args.first as? String else { throw AppError("Missing account ID") }
      if let idx = store.accounts.firstIndex(where: { $0.id == id }) {
        store.accounts[idx].emailLocked = false
      }
      activeAccountId = id
      activeSection = "accounts"
      let entry = try await ensureAccountView(id, foreground: true)
      entry.webView.load(URLRequest(url: URL(string: "https://accountscenter.meta.com/")!))
      layoutWebViews()
      notice = "Opened Meta Accounts Center (the real sign-in email will sync automatically)"
      return try toJsonObj(persistAndEmit())

    case "openMuseSpaces":
      guard let id = args.first as? String else { throw AppError("Missing account ID") }
      activeAccountId = id
      activeSection = "accounts"
      let entry = try await ensureAccountView(id, foreground: true)
      entry.webView.load(URLRequest(url: URL(string: "https://muse.ai/spaces")!))
      layoutWebViews()
      return try toJsonObj(persistAndEmit())

    case "openAccountUrl":
      guard let id = args.first as? String,
            let rawUrl = (args.count > 1 ? args[1] as? String : nil)?.trimmingCharacters(in: .whitespacesAndNewlines),
            let u = URL(string: rawUrl),
            let scheme = u.scheme?.lowercased(), scheme == "https",
            let host = u.host?.lowercased(),
            host == "muse.ai" || host.hasSuffix(".muse.ai")
      else {
        throw AppError("Only Shared Space or page links on the https://muse.ai domain can be opened inside an account container")
      }
      activeAccountId = id
      activeSection = "accounts"
      let entry = try await ensureAccountView(id, foreground: true)
      entry.webView.load(URLRequest(url: u))
      layoutWebViews()
      return try toJsonObj(persistAndEmit())

    case "openExternalUrl":
      if let s = args.first as? String, let u = URL(string: s), isSafeExternalHttpUrl(u) {
        NSWorkspace.shared.open(u)
      }
      return true

    case "revealDownload":
      let p = ((args.first as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
      if !p.isEmpty && FileManager.default.fileExists(atPath: p) {
        NSWorkspace.shared.activateFileViewerSelecting([URL(fileURLWithPath: p)])
      } else {
        NSWorkspace.shared.open(effectiveDownloadsDir())
      }
      return true

    case "openDataDir":
      NSWorkspace.shared.open(userDataDir)
      return true

    case "pickDownloadDir":
      let panel = NSOpenPanel()
      panel.canChooseFiles = false
      panel.canChooseDirectories = true
      panel.allowsMultipleSelection = false
      panel.canCreateDirectories = true
      panel.directoryURL = effectiveDownloadsDir()
      panel.prompt = "Choose Download Directory"
      if panel.runModal() == .OK, let dir = panel.url {
        return dir.path
      }
      return NSNull()

    case "cancelDownload":
      guard let id = args.first as? String else { return try toJsonObj(makeSnapshot()) }
      if let idx = downloadItems.firstIndex(where: { $0.id == id }) {
        downloadItems[idx].status = "canceled"
        downloadItems[idx].updatedAtMs = nowMs()
      }
      if let dl = liveDownloads.removeValue(forKey: id) {
        _ = await dl.cancel()
      }
      if liveDownloads.isEmpty {
        downloadProgressTimer?.invalidate()
        downloadProgressTimer = nil
      }
      return try toJsonObj(makeSnapshot())

    case "clearFinishedDownloads":
      downloadItems.removeAll { $0.status != "downloading" }
      return try toJsonObj(makeSnapshot())

    case "updateRelayConfig":
      let p = (args.first as? [String: Any]) ?? [:]
      if let en = p["enabled"] as? Bool { store.settings.relay.enabled = en }
      if let port = p["port"] as? Int, port >= 1024 && port <= 65535 { store.settings.relay.port = port }
      if let rUrl = p["relayUrl"] as? String {
        let trimmed = rUrl.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmed.isEmpty {
          store.settings.relay.relayUrl = ""
        } else if let norm = RelayService.normalizeRelayBaseUrl(trimmed) {
          store.settings.relay.relayUrl = norm.wsBase
        } else {
          store.settings.relay.relayUrl = trimmed
        }
      }
      if let mBase = p["mobileBaseUrl"] as? String {
        let trimmed = mBase.trimmingCharacters(in: .whitespacesAndNewlines)
        store.settings.relay.mobileBaseUrl = trimmed.isEmpty ? "https://museswitcher.org/mobile/" : trimmed
      }
      relayService?.applyConfig(store.settings.relay)
      notice = store.settings.relay.enabled ? "Phone companion enabled (Muse Relay)" : "Phone companion disabled"
      return try toJsonObj(persistAndEmit())

    case "testRelayEndpoint":
      let rawUrl = ((args.first as? String) ?? store.settings.relay.relayUrl).trimmingCharacters(in: .whitespacesAndNewlines)
      return await RelayService.testRelayEndpoint(rawUrl: rawUrl)

    case "resetRelaySecrets":
      store.settings.relay.token = generateRandomHex(16)
      store.settings.relay.roomId = generateRandomHex(12)
      store.settings.relay.e2eeKey = generateRelayE2EEKey()
      relayService?.applyConfig(store.settings.relay)
      notice = "Pairing key reset; previously paired devices must scan again to pair"
      return try toJsonObj(persistAndEmit())

    case "saveRelayVaultConfig":
      guard let raw = args.first else { throw AppError("Missing shared relay vault configuration") }
      let data = try JSONSerialization.data(withJSONObject: raw)
      var decoded = try JSONDecoder().decode(RelayVaultConfig.self, from: data)
      let prev = store.settings.relayVault
      let prevTargetKey = relayVaultStorageKey(prev)
      let nextTargetKey = relayVaultStorageKey(decoded)
      decoded.lastDailyBackupDate = (prevTargetKey == nextTargetKey) ? prev.lastDailyBackupDate : ""
      let prevBackupMap = Dictionary(
        prev.accountProfiles.compactMap { p -> (String, Int64)? in
          guard let ts = p.lastBackupAtMs else { return nil }
          return (p.accountId, ts)
        },
        uniquingKeysWith: { max($0, $1) }
      )
      for i in decoded.accountProfiles.indices {
        let aid = decoded.accountProfiles[i].accountId
        if let prevTs = prevBackupMap[aid] {
          let curTs = decoded.accountProfiles[i].lastBackupAtMs ?? 0
          decoded.accountProfiles[i].lastBackupAtMs = max(prevTs, curTs)
        }
      }
      if prevTargetKey != nextTargetKey || prev.relayThresholdRemainingPct != decoded.relayThresholdRemainingPct {
        relayVaultLatchedAccounts.removeAll()
      }
      store.settings.relayVault = decoded
      notice = decoded.enabled ? "Saved shared memory vault and automatic handoff configuration" : "Saved shared memory vault configuration (automatic tasks currently disabled)"
      return try toJsonObj(persistAndEmit())

    case "pickRelayVaultFolder":
      let panel = NSOpenPanel()
      panel.canChooseFiles = false
      panel.canChooseDirectories = true
      panel.canCreateDirectories = true
      panel.allowsMultipleSelection = false
      panel.prompt = "Choose Shared Directory"
      if panel.runModal() == .OK, let url = panel.url {
        _ = try RelayVaultService.resolveSafeLocalVaultRoot(url.path, createIfMissing: false)
        return ["path": url.path]
      }
      return ["path": NSNull()]

    case "backupRelayVaultNow":
      guard !relayVaultInFlight else { throw AppError("Shared relay vault is busy; try again later") }
      relayVaultInFlight = true
      defer { relayVaultInFlight = false }
      let targetAccId = ((args.first as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
      let res = try await runRelayVaultBackup(onlyAccountId: targetAccId.isEmpty ? nil : targetAccId)
      return [
        "snapshot": try toJsonObj(persistAndEmit()),
        "backedUpCount": res.count,
        "targetLabel": res.targetLabel,
        "message": res.message,
      ]

    case "readPeerVaultAndInject":
      let ruleId = ((args.first as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
      let autoSub = (args.count > 1 ? args[1] as? Bool : nil) ?? false
      guard let rule = store.settings.relayVault.peerRules.first(where: { $0.id == ruleId }) else {
        throw AppError("No matching account cross-read rule found")
      }
      guard let reader = store.accounts.first(where: { $0.id == rule.readerAccountId }),
            let source = store.accounts.first(where: { $0.id == rule.sourceAccountId }) else {
        throw AppError("An account in the cross-read rule no longer exists; update the rule first")
      }
      let slug = RelayVaultService.sanitizeVaultSlug(alias: source.alias, accountId: source.id)
      let docs = try await RelayVaultService.readAccountDocuments(
        slug: slug,
        cfg: store.settings.relayVault,
        webdav: store.settings.webdav
      )
      guard docs.soul != nil || docs.skills != nil || docs.agents != nil || docs.tasks != nil else {
        throw AppError("No backup profile for “\(source.alias)” in the shared vault yet; run an immediate backup first")
      }
      let prompt = RelayVaultService.buildPeerSharePrompt(
        sourceAlias: source.alias,
        rule: rule,
        soulMd: docs.soul,
        skillsMd: docs.skills,
        agentsMd: docs.agents,
        tasksMd: docs.tasks
      )
      activeAccountId = reader.id
      store.lastActiveAccountId = reader.id
      activeSection = "accounts"
      _ = try await ensureAccountView(reader.id, foreground: true)
      layoutWebViews()
      let ok = await injectTextWithWait(accountId: reader.id, foreground: true, text: prompt, autoSubmit: autoSub, maxWaitMs: 12_000)
      let msg = ok
        ? "Injected the shared memory of “\(source.alias)” into “\(reader.alias)”\(autoSub ? " and sent it automatically" : " composer")"
        : "Switched to “\(reader.alias)”, but timed out waiting for the page to be ready; confirm you are signed in and retry"
      relayVaultStatus.lastMessage = msg
      notice = msg
      return [
        "snapshot": try toJsonObj(persistAndEmit()),
        "injected": ok,
        "message": msg,
      ]

    case "triggerEmergencyRelay":
      guard !relayVaultInFlight else { throw AppError("Shared relay vault is busy; try again later") }
      relayVaultInFlight = true
      defer { relayVaultInFlight = false }
      let sourceId = ((args.first as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
      let explicitTarget = (args.count > 1 ? (args[1] as? String) : nil)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
      let reason = (args.count > 2 ? (args[2] as? String) : nil)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? "Manual task handoff"
      let res = try await runEmergencyHandoff(
        sourceAccountId: sourceId,
        explicitTargetId: explicitTarget.isEmpty ? nil : explicitTarget,
        reason: reason.isEmpty ? "Manual task handoff" : reason
      )
      return [
        "snapshot": try toJsonObj(persistAndEmit()),
        "dispatched": res.dispatched,
        "targetAlias": res.targetAlias ?? NSNull(),
        "fileName": res.fileName ?? NSNull(),
        "message": res.message,
      ]

    case "scanEmergencyHandoffNow":
      guard !relayVaultInFlight else { throw AppError("Shared relay vault is busy; try again later") }
      relayVaultInFlight = true
      defer { relayVaultInFlight = false }
      let autoDispatch = (args.first as? Bool) ?? true
      let res = try await runEmergencyScan(autoDispatch: autoDispatch)
      return [
        "snapshot": try toJsonObj(persistAndEmit()),
        "pendingCount": res.pendingCount,
        "dispatchedCount": res.dispatchedCount,
        "status": try toJsonObj(relayVaultStatus),
        "message": res.message,
      ]

    case "injectTextToActiveMuse":
      guard let id = activeAccountId else { return ["ok": false, "error": "No Muse account selected"] }
      let text = (args.first as? String) ?? ""
      let autoSub = (args.count > 1 ? args[1] as? Bool : nil) ?? false
      let entry = try await ensureAccountView(id, foreground: true)
      let raw = (try? await entry.webView.evaluateJavaScript(MuseScripts.buildInjectComposerJs(text: text, autoSubmit: false))) as? String ?? "{\"ok\":false,\"error\":\"Injection failed\"}"
      var activeRes = (try? JSONSerialization.jsonObject(with: Data(raw.utf8)) as? [String: Any]) ?? ["ok": false]
      if autoSub, (activeRes["ok"] as? Bool) == true {
        let injectedUrl = ((activeRes["pageUrl"] as? String) ?? entry.webView.url?.absoluteString ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        try? await Task.sleep(nanoseconds: 120_000_000)
        let subRaw = (try? await entry.webView.evaluateJavaScript(MuseScripts.buildSubmitComposerJs(expectedUrl: injectedUrl))) as? String ?? "{\"ok\":false,\"error\":\"Submit failed\"}"
        activeRes = (try? JSONSerialization.jsonObject(with: Data(subRaw.utf8)) as? [String: Any]) ?? ["ok": false]
      }
      if autoSub, (activeRes["ok"] as? Bool) == true, !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
         let acc = store.accounts.first(where: { $0.id == id }) {
        usageTracker.recordMuseTurn(accountId: id, alias: acc.alias, inputText: text, outputText: "")
      }
      return activeRes

    case "injectTextToAccount":
      let id = ((args.first as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
      guard !id.isEmpty, store.accounts.contains(where: { $0.id == id }) else {
        return ["ok": false, "error": "Account not found"]
      }
      let text = (args.count > 1 ? args[1] as? String : nil) ?? ""
      let autoSub = (args.count > 2 ? args[2] as? Bool : nil) ?? false
      let expectedUrl = ((args.count > 3 ? args[3] as? String : nil) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
      let isFg = id == activeAccountId || id == splitSecondaryAccountId
      let entry = try await ensureAccountView(id, foreground: isFg)
      setBackgroundSuspended(entry, false)
      let currentUrl = (entry.webView.url?.absoluteString ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
      if !expectedUrl.isEmpty && (currentUrl.isEmpty ||
         Self.normalizeThreadUrl(expectedUrl) != Self.normalizeThreadUrl(currentUrl)) {
        return [
          "ok": false,
          "error": "SESSION_MISMATCH",
          "currentUrl": currentUrl
        ]
      }
      let rawPre = (try? await entry.webView.evaluateJavaScript(MuseScripts.relayReadChatJs)) as? String ?? "{}"
      let preObj = (try? JSONSerialization.jsonObject(with: Data(rawPre.utf8)) as? [String: Any]) ?? [:]
      let preMsgs = (preObj["messages"] as? [[String: Any]]) ?? []
      let preUserCount = (preObj["totalUserMessages"] as? Int)
        ?? (preObj["totalUserMessages"] as? NSNumber)?.intValue
        ?? preMsgs.filter { ($0["role"] as? String) == "user" }.count
      let raw = (try? await entry.webView.evaluateJavaScript(MuseScripts.buildInjectComposerJs(text: text, autoSubmit: false, expectedUrl: expectedUrl))) as? String ?? "{\"ok\":false,\"error\":\"Injection failed\"}"
      var resultObj = (try? JSONSerialization.jsonObject(with: Data(raw.utf8)) as? [String: Any]) ?? ["ok": false]
      if autoSub, (resultObj["ok"] as? Bool) == true {
        try? await Task.sleep(nanoseconds: 120_000_000)
        let subRaw = (try? await entry.webView.evaluateJavaScript(MuseScripts.buildSubmitComposerJs(expectedUrl: expectedUrl))) as? String ?? "{\"ok\":false,\"error\":\"Submit failed\"}"
        resultObj = (try? JSONSerialization.jsonObject(with: Data(subRaw.utf8)) as? [String: Any]) ?? ["ok": false]
        // If submitted from a generic new-thread URL, briefly wait for SPA router to assign concrete thread URL
        if (resultObj["ok"] as? Bool) == true {
          let isGeneric: (String) -> Bool = { u in
            let p = (URL(string: u)?.path ?? "").trimmingCharacters(in: CharacterSet(charactersIn: "/")).lowercased()
            return p.isEmpty || p == "chat" || p == "new" || p == "thread/new"
          }
          var resolvedUrl = (resultObj["pageUrl"] as? String) ?? currentUrl
          if isGeneric(resolvedUrl) {
            for _ in 0..<12 {
              try? await Task.sleep(nanoseconds: 200_000_000)
              let liveUrl = (entry.webView.url?.absoluteString ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
              if !liveUrl.isEmpty && !isGeneric(liveUrl) {
                resolvedUrl = liveUrl
                resultObj["pageUrl"] = liveUrl
                break
              }
            }
          }
        }
      }
      if autoSub, (resultObj["ok"] as? Bool) == true, !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
         let acc = store.accounts.first(where: { $0.id == id }) {
        usageTracker.recordMuseTurn(accountId: id, alias: acc.alias, inputText: text, outputText: "")
      }
      if (resultObj["ok"] as? Bool) == true {
        resultObj["userTurnIndex"] = preUserCount
      }
      if (resultObj["pageUrl"] as? String)?.isEmpty ?? true, !currentUrl.isEmpty {
        resultObj["pageUrl"] = currentUrl
      }
      return resultObj

    case "readActiveMuseLatestReply":
      guard let id = activeAccountId else { return ["ok": false, "text": "", "error": "No Muse account selected"] }
      let entry = try await ensureAccountView(id, foreground: false)
      let raw = (try? await entry.webView.evaluateJavaScript(MuseScripts.relayReadChatJs)) as? String ?? "{}"
      let obj = (try? JSONSerialization.jsonObject(with: Data(raw.utf8)) as? [String: Any]) ?? [:]
      let msgs = (obj["messages"] as? [[String: Any]]) ?? []
      let latest = msgs.last(where: { ($0["role"] as? String) == "assistant" }) ?? msgs.last
      let text = ((latest?["content"] as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
      return ["ok": !text.isEmpty, "text": text, "accountId": id]

    case "readAccountLatestMedia":
      let id = ((args.first as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
      let matchPrompt = ((args.count > 1 ? args[1] as? String : nil) ?? "")
        .trimmingCharacters(in: .whitespacesAndNewlines)
      let reqTurnIndex = (args.count > 2 ? (args[2] as? Int ?? (args[2] as? NSNumber)?.intValue) : nil) ?? -1
      guard !id.isEmpty, let entry = warmPool[id] else {
        return ["ok": false, "error": "Account container has not started yet"]
      }
      let raw = (try? await entry.webView.evaluateJavaScript(MuseScripts.relayReadChatJs)) as? String ?? "{}"
      let obj = (try? JSONSerialization.jsonObject(with: Data(raw.utf8)) as? [String: Any]) ?? [:]
      let msgs = (obj["messages"] as? [[String: Any]]) ?? []
      let pageUrl = ((obj["url"] as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
      let userIndices = msgs.indices.filter { (msgs[$0]["role"] as? String) == "user" }
      let normText: (String) -> String = { s in
        s.replacingOccurrences(of: "\\s+", with: " ", options: .regularExpression)
          .trimmingCharacters(in: .whitespacesAndNewlines)
          .lowercased()
      }
      var startIdx = 0
      var endIdx = msgs.count
      var matchedTurn = true
      if reqTurnIndex >= 0 {
        let ordinalHit = userIndices.first(where: { idx in
          let ord = (msgs[idx]["userOrdinal"] as? Int) ?? (msgs[idx]["userOrdinal"] as? NSNumber)?.intValue
          return ord == reqTurnIndex
        })
        let hasOrdinals = userIndices.contains(where: { msgs[$0]["userOrdinal"] != nil })
        let resolvedHitIdx: Int? = hasOrdinals
          ? ordinalHit
          : (reqTurnIndex < userIndices.count ? userIndices[reqTurnIndex] : nil)
        if let hitIdx = resolvedHitIdx {
          let okPrompt: Bool
          if !matchPrompt.isEmpty {
            let expectedNorm = normText(matchPrompt)
            let actualNorm = normText((msgs[hitIdx]["content"] as? String) ?? "")
            okPrompt = actualNorm == expectedNorm || actualNorm.contains(expectedNorm.prefix(60)) || expectedNorm.contains(actualNorm.prefix(60))
          } else {
            okPrompt = true
          }
          if okPrompt {
            startIdx = hitIdx + 1
            if let nextUser = userIndices.first(where: { $0 > hitIdx }) {
              endIdx = nextUser
            }
          } else {
            matchedTurn = false
            startIdx = msgs.count
          }
        } else {
          matchedTurn = false
          startIdx = msgs.count
        }
      } else if !matchPrompt.isEmpty {
        let needle = String(normText(matchPrompt).prefix(60))
        if let hitIdx = userIndices.last(where: { idx in
          let norm = normText((msgs[idx]["content"] as? String) ?? "")
          return !needle.isEmpty && (norm.contains(needle) || needle.contains(norm.prefix(60)))
        }) {
          startIdx = hitIdx + 1
          if let nextUser = userIndices.first(where: { $0 > hitIdx }) {
            endIdx = nextUser
          }
        } else {
          matchedTurn = false
          startIdx = msgs.count
        }
      } else if let lastUserIdx = userIndices.last {
        startIdx = lastUserIdx + 1
      } else if let lastAsstIdx = msgs.lastIndex(where: { ($0["role"] as? String) == "assistant" }) {
        startIdx = lastAsstIdx
      }
      var textParts: [String] = []
      var images: [String] = []
      var videos: [[String: Any]] = []
      if startIdx < endIdx {
        for msg in msgs[startIdx..<endIdx] {
          if let c = msg["content"] as? String {
            let t = c.trimmingCharacters(in: .whitespacesAndNewlines)
            if !t.isEmpty { textParts.append(t) }
          }
          if let imgs = msg["images"] as? [String] {
            for img in imgs where !img.isEmpty && !images.contains(img) {
              images.append(img)
              if images.count >= 6 { break }
            }
          }
          if let vids = msg["videos"] as? [[String: Any]] {
            for v in vids {
              videos.append(v)
              if videos.count >= 4 { break }
            }
          }
        }
      }
      let combinedText = textParts.joined(separator: "\n")
      return [
        "ok": true,
        "accountId": id,
        "pageUrl": pageUrl,
        "matchedTurn": matchedTurn,
        "text": combinedText,
        "images": images,
        "videos": videos
      ]

    case "triggerAccountMediaDownload":
      let id = ((args.first as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
      let mediaUrl = ((args.count > 1 ? args[1] as? String : nil) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
      let suggestedName = ((args.count > 2 ? args[2] as? String : nil) ?? "muse-output").trimmingCharacters(in: .whitespacesAndNewlines)
      guard !id.isEmpty, let entry = warmPool[id] else {
        return ["ok": false, "error": "Account container has not started yet"]
      }
      let lower = mediaUrl.lowercased()
      guard lower.hasPrefix("https://") || lower.hasPrefix("http://") || lower.hasPrefix("data:image/") else {
        return ["ok": false, "error": "Unsupported media link protocol"]
      }
      let urlJson = String(data: (try? JSONSerialization.data(withJSONObject: [mediaUrl])) ?? Data("[\"\"]".utf8), encoding: .utf8) ?? "[\"\"]"
      let nameJson = String(data: (try? JSONSerialization.data(withJSONObject: [suggestedName.isEmpty ? "muse-output" : suggestedName])) ?? Data("[\"muse-output\"]".utf8), encoding: .utf8) ?? "[\"muse-output\"]"
      let js = """
      (() => {
        try {
          const url = (\(urlJson))[0];
          const name = (\(nameJson))[0];
          if (!url) return JSON.stringify({ ok: false, error: 'empty url' });
          const a = document.createElement('a');
          a.href = url;
          a.download = name;
          a.rel = 'noopener';
          a.style.display = 'none';
          document.body.appendChild(a);
          a.click();
          setTimeout(() => a.remove(), 1200);
          return JSON.stringify({ ok: true });
        } catch (err) {
          return JSON.stringify({ ok: false, error: String(err && (err.message || err)) });
        }
      })();
      """
      let raw = (try? await entry.webView.evaluateJavaScript(js)) as? String ?? "{\"ok\":false,\"error\":\"Failed to trigger download\"}"
      return (try? JSONSerialization.jsonObject(with: Data(raw.utf8))) ?? ["ok": false]

    case "getMcpGatewayStatus":
      return mcpGateway.status()

    case "updateMcpGatewayConfig":
      let p = (args.first as? [String: Any]) ?? [:]
      let enabled = (p["enabled"] as? Bool) ?? store.mcpGatewayEnabled
      let port = (p["port"] as? Int) ?? store.mcpGatewayPort
      store.mcpGatewayEnabled = enabled
      if (1024...65535).contains(port) { store.mcpGatewayPort = port }
      if store.mcpGatewayToken.trimmingCharacters(in: .whitespacesAndNewlines).count < 12 {
        store.mcpGatewayToken = mcpGateway.currentToken()
      }
      if mcpGateway.onToolCall == nil {
        mcpGateway.onToolCall = { [weak self] name, toolArgs in
          guard let self else { return ["ok": false, "error": "app unavailable"] }
          return await self.handleMcpGatewayToolCall(name: name, arguments: toolArgs)
        }
      }
      mcpGateway.configure(enabled: store.mcpGatewayEnabled, port: store.mcpGatewayPort, token: store.mcpGatewayToken)
      _ = persistAndEmit()
      try? await Task.sleep(nanoseconds: 120_000_000)
      return mcpGateway.status()

    case "rotateMcpGatewayToken":
      let nextTok = mcpGateway.rotateToken()
      store.mcpGatewayToken = nextTok
      _ = persistAndEmit()
      return mcpGateway.status()

    case "warmupAccounts":
      let ids = args.first as? [String]
      return await warmupAccountContainers(requestedIds: ids)

    case "detectMuseLink":
      return await detectMuseLinkStatus()

    case "captureScreenRegion":
      return await captureScreenRegionToDataUrl()

    case "pickLocalBridgeDir":
      let panel = NSOpenPanel()
      panel.canChooseFiles = false
      panel.canChooseDirectories = true
      panel.allowsMultipleSelection = false
      panel.prompt = "Authorize This Directory"
      panel.message = "Choose an allowlisted directory that the Muse Local Computer Bridge may access"
      let resp = panel.runModal()
      if resp == .OK, let url = panel.url {
        return ["path": url.path]
      }
      return ["path": NSNull()]

    case "executeLocalBridgeTool":
      let toolName = ((args.first as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
      let toolArgs = (args.count > 1 ? args[1] as? [String: Any] : nil) ?? [:]
      return await LocalBridgeService.execute(tool: toolName, args: toolArgs, config: store.settings.localBridge)

    case "exportActiveConversation":
      if let expPl = store.plugins.first(where: { $0.id == "builtin-conversation-exporter" }), !expPl.enabled {
        throw AppError("Enable the “Muse conversation export (Markdown)” plugin under “Skills & Plugins” first")
      }
      guard let id = activeAccountId, let entry = warmPool[id] else { throw AppError("Open a Muse account first") }
      var raw = (try? await entry.webView.evaluateJavaScript(MuseScripts.relayReadChatJs)) as? String ?? "{}"
      var obj = (try? JSONSerialization.jsonObject(with: Data(raw.utf8)) as? [String: Any]) ?? [:]
      var msgs = (obj["messages"] as? [[String: Any]]) ?? []
      if msgs.isEmpty {
        raw = (try? await entry.webView.evaluateJavaScript(MuseScripts.exportConversationJs)) as? String ?? "{}"
        obj = (try? JSONSerialization.jsonObject(with: Data(raw.utf8)) as? [String: Any]) ?? [:]
        msgs = (obj["messages"] as? [[String: Any]]) ?? []
      }
      guard !msgs.isEmpty else {
        throw AppError("No exportable conversation content on the current page")
      }
      let accName = store.accounts.first(where: { $0.id == id })?.alias ?? "Muse"
      var lines = ["# \((obj["title"] as? String) ?? "Muse Conversation")", "", "- Account: \(accName)", "- Page: \((obj["url"] as? String) ?? "https://muse.ai/")", "", "---", ""]
      for m in msgs {
        lines.append("### \((m["role"] as? String ?? "MESSAGE").uppercased())")
        lines.append("")
        lines.append((m["content"] as? String) ?? "")
        lines.append("")
      }
      let panel = NSSavePanel()
      panel.nameFieldStringValue = "muse-chat.md"
      panel.allowedContentTypes = [.plainText]
      if panel.runModal() == .OK, let url = panel.url {
        try lines.joined(separator: "\n").write(to: url, atomically: true, encoding: .utf8)
        notice = "Exported \(msgs.count) conversation messages to \(url.lastPathComponent)"
        emitSnapshot()
        return ["savedPath": url.path, "messageCount": msgs.count]
      }
      return ["messageCount": msgs.count]

    // MARK: Group Chat
    case "selectGroupChat":
      activeSection = "groups"
      if let gid = args.first as? String, store.groupChats.contains(where: { $0.id == gid }) { activeGroupId = gid }
      else { activeGroupId = store.groupChats.first?.id }
      layoutWebViews()
      let snap = makeSnapshot()
      emitSnapshot(snap)
      return try toJsonObj(snap)

    case "createGroupChat":
      let name = ((args.first as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
      guard !name.isEmpty else { throw AppError("Group chat name must not be empty") }
      let members = try decodeArg(args.count > 1 ? args[1] : nil, as: [MemberKey].self)
      guard !members.isEmpty else { throw AppError("Select at least 1 group member") }
      let gid = UUID().uuidString.lowercased()
      store.groupChats.append(GroupChatRecord(
        id: gid, name: String(name.prefix(32)), members: members, createdAtMs: nowMs(),
        messages: [], sharedContext: "", sharedSkills: [], memberRoles: [],
        workflowMode: "commander", maxRelayHops: 2, threadBindings: []
      ))
      activeGroupId = gid
      activeSection = "groups"
      layoutWebViews()
      return try toJsonObj(persistAndEmit())

    case "updateGroupChat":
      guard let gid = args.first as? String, args.count >= 3, let idx = store.groupChats.firstIndex(where: { $0.id == gid }) else { throw AppError("Group chat not found or parameters missing") }
      let name = ((args[1] as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
      let members = try decodeArg(args[2], as: [MemberKey].self)
      guard !name.isEmpty, !members.isEmpty else { throw AppError("Name and members must not be empty") }
      store.groupChats[idx].name = String(name.prefix(32))
      store.groupChats[idx].members = members
      return try toJsonObj(persistAndEmit())

    case "deleteGroupChat":
      guard let gid = args.first as? String, let idx = store.groupChats.firstIndex(where: { $0.id == gid }) else { throw AppError("Group chat not found") }
      cancelGroupTasksOnly(groupId: gid)
      for m in store.groupChats[idx].messages { messageTurnGen.removeValue(forKey: m.id) }
      store.groupChats.remove(at: idx)
      if activeGroupId == gid { activeGroupId = store.groupChats.first?.id }
      return try toJsonObj(persistAndEmit())

    case "updateGroupKnowledge":
      let p = (args.first as? [String: Any]) ?? [:]
      guard let gid = p["groupId"] as? String, let idx = store.groupChats.firstIndex(where: { $0.id == gid }) else { throw AppError("Group chat not found") }
      store.groupChats[idx].sharedContext = String(((p["sharedContext"] as? String) ?? "").prefix(8000))
      if let skRaw = p["sharedSkills"] { store.groupChats[idx].sharedSkills = try decodeArg(skRaw, as: [GroupSharedSkill].self) }
      if let rlRaw = p["memberRoles"] { store.groupChats[idx].memberRoles = try decodeArg(rlRaw, as: [GroupMemberRole].self) }
      groupContextSynced = groupContextSynced.filter { !$0.key.hasPrefix("\(gid)|") }
      return try toJsonObj(persistAndEmit())

    case "appendGroupSharedContext":
      guard let gid = args.first as? String, let idx = store.groupChats.firstIndex(where: { $0.id == gid }) else { throw AppError("Group chat not found") }
      let snippet = ((args.count > 1 ? args[1] as? String : nil) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
      guard !snippet.isEmpty else { throw AppError("Content to save to shared context must not be empty") }
      let prev = store.groupChats[idx].sharedContext.trimmingCharacters(in: .whitespacesAndNewlines)
      store.groupChats[idx].sharedContext = String((prev.isEmpty ? snippet : "\(prev)\n\n\(snippet)").suffix(8000))
      groupContextSynced = groupContextSynced.filter { !$0.key.hasPrefix("\(gid)|") }
      notice = "Saved to shared context"
      return try toJsonObj(persistAndEmit())

    case "pinLatestRoundConclusion":
      guard let gid = args.first as? String, let g = store.groupChats.first(where: { $0.id == gid }) else { throw AppError("Group chat not found") }
      guard let sum = summarizeLatestRound(g) else { throw AppError("No completed replies in the latest round to save to shared context") }
      return try await dispatch(method: "appendGroupSharedContext", args: [gid, sum])

    case "updateGroupWorkflow":
      guard let gid = args.first as? String, let idx = store.groupChats.firstIndex(where: { $0.id == gid }) else { throw AppError("Group chat not found") }
      let rawMode = (args.count > 1 ? args[1] as? String : nil) ?? "parallel"
      let validModes = Set(["parallel", "review", "a2a_relay", "commander"])
      store.groupChats[idx].workflowMode = validModes.contains(rawMode) ? rawMode : "parallel"
      store.groupChats[idx].maxRelayHops = max(1, min(3, (args.count > 2 ? args[2] as? Int : nil) ?? 2))
      return try toJsonObj(persistAndEmit())

    case "startGroupNewTopic":
      guard let gid = args.first as? String, let idx = store.groupChats.firstIndex(where: { $0.id == gid }) else { throw AppError("Group chat not found") }
      let keep = (args.count > 1 ? args[1] as? Bool : nil) ?? true
      cancelGroupTasksOnly(groupId: gid)
      for m in store.groupChats[idx].messages { messageTurnGen.removeValue(forKey: m.id) }
      store.groupChats[idx].messages = []
      store.groupChats[idx].threadBindings = []
      if !keep { store.groupChats[idx].sharedContext = "" }
      groupContextSynced = groupContextSynced.filter { !$0.key.hasPrefix("\(gid)|") }
      notice = keep ? "Started a new topic (shared context kept)" : "Started a new topic"
      return try toJsonObj(persistAndEmit())

    case "sendGroupMessage":
      let p = (args.first as? [String: Any]) ?? [:]
      guard let gid = p["groupId"] as? String else { throw AppError("Missing group chat ID") }
      let content = ((p["content"] as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
      let targets = p["targetMembers"] != nil ? (try? decodeArg(p["targetMembers"], as: [MemberKey].self)) : nil
      let channels = p["autoChannels"] as? [String]
      let rawAttachments = p["attachments"] != nil ? (try? decodeArg(p["attachments"], as: [GroupChatAttachment].self)) : nil
      let quote = p["quote"] != nil ? (try? decodeArg(p["quote"], as: GroupQuoteRef.self)) : nil
      let discussionRounds = (p["discussionRounds"] as? NSNumber)?.intValue ?? 1
      if let rawCds = p["cooldownAccountIds"] as? [Any] {
        let now = nowMs()
        let ttl: Int64 = 15 * 60 * 1000
        let incoming = Set(rawCds.compactMap { $0 as? String })
        videoCooldownUntilMs = Dictionary(uniqueKeysWithValues: incoming.map { ($0, now + ttl) })
      }
      return try toJsonObj(try await sendGroupMessage(
        groupId: gid,
        content: content,
        targetMembers: targets,
        autoChannels: channels,
        attachments: rawAttachments,
        quote: quote,
        discussionRounds: discussionRounds
      ))

    case "stopGroupGeneration":
      guard let gid = args.first as? String else { throw AppError("Missing group chat ID") }
      return try toJsonObj(stopGroupGeneration(groupId: gid))

    case "saveGroupShareImage":
      guard let dataUrl = args.first as? String else { throw AppError("Missing image data") }
      let suggestedRaw = (args.count > 1 ? args[1] as? String : nil) ?? "muse-group-share.png"
      return try saveGroupShareImage(dataUrl: dataUrl, suggestedName: suggestedRaw)

    case "saveGroupMarkdown":
      guard let mdContent = args.first as? String else { throw AppError("Missing Markdown content") }
      let suggestedRaw = (args.count > 1 ? args[1] as? String : nil) ?? "muse-group-chat.md"
      return try saveGroupMarkdown(content: mdContent, suggestedName: suggestedRaw)

    case "retryGroupMessage":
      guard let gid = args.first as? String, args.count > 1, let mid = args[1] as? String else { throw AppError("Missing parameter") }
      return try toJsonObj(try await retryGroupMessage(groupId: gid, messageId: mid))

    case "skipGroupMessage":
      guard let gid = args.first as? String, args.count > 1, let mid = args[1] as? String else { throw AppError("Missing parameter") }
      return try toJsonObj(try skipGroupMessage(groupId: gid, messageId: mid))

    case "rerouteGroupMessage":
      guard let gid = args.first as? String, args.count > 2, let mid = args[1] as? String, let targetAccId = args[2] as? String else { throw AppError("Missing parameter") }
      return try toJsonObj(try await rerouteGroupMessage(groupId: gid, messageId: mid, targetAccountId: targetAccId))

    // MARK: Muse Network
    case "saveNetworkProject":
      let project = try decodeArg(args.first, as: NetworkProject.self)
      _ = try saveNetworkProject(project)
      return try toJsonObj(makeSnapshot())

    case "deleteNetworkProject":
      guard let pid = args.first as? String else { throw AppError("Missing project ID") }
      try deleteNetworkProject(pid)
      return try toJsonObj(makeSnapshot())

    case "runNetworkProject":
      guard let pid = args.first as? String else { throw AppError("Missing project ID") }
      _ = try startNetworkRun(pid)
      return try toJsonObj(makeSnapshot())

    case "planNetworkProject":
      guard let pid = args.first as? String else { throw AppError("Missing project ID") }
      _ = try startNetworkPlan(pid)
      return try toJsonObj(makeSnapshot())

    case "controlNetworkProject":
      guard let pid = args.first as? String, args.count > 1, let action = args[1] as? String else {
        throw AppError("Missing project ID or action")
      }
      let taskId = (args.count > 2 ? args[2] as? String : nil) ?? ""
      let accountId = (args.count > 3 ? args[3] as? String : nil) ?? ""
      _ = try controlNetworkProject(pid, action: action, taskId: taskId, accountId: accountId)
      return try toJsonObj(makeSnapshot())

    // MARK: External Agents
    case "upsertExternalAgent":
      let p = (args.first as? [String: Any]) ?? [:]
      let kind = (p["kind"] as? String) ?? "openai_api"
      let name = ((p["name"] as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
      guard !name.isEmpty else { throw AppError("External member name must not be empty") }
      let id = (p["id"] as? String) ?? UUID().uuidString.lowercased()
      let rec: ExternalAgentRecord
      if kind == "openai_api" {
        let baseUrl = ((p["baseUrl"] as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let model = ((p["model"] as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        guard !baseUrl.isEmpty, !model.isEmpty else { throw AppError("Base URL and Model must not be empty") }
        rec = ExternalAgentRecord(id: id, kind: kind, name: name, baseUrl: baseUrl, apiKey: (p["apiKey"] as? String) ?? "", model: model, command: "", args: [], workdir: nil, createdAtMs: nowMs())
      } else {
        let cmd = ((p["command"] as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        guard !cmd.isEmpty else { throw AppError("CLI command must not be empty") }
        rec = ExternalAgentRecord(id: id, kind: kind, name: name, baseUrl: "", apiKey: "", model: "", command: cmd, args: (p["args"] as? [String]) ?? [], workdir: p["workdir"] as? String, createdAtMs: nowMs())
      }
      if let idx = store.externalAgents.firstIndex(where: { $0.id == id }) { store.externalAgents[idx] = rec }
      else { store.externalAgents.append(rec) }
      return try toJsonObj(persistAndEmit())

    case "deleteExternalAgent":
      guard let id = args.first as? String, let idx = store.externalAgents.firstIndex(where: { $0.id == id }) else { throw AppError("External member not found") }
      let key = store.externalAgents.remove(at: idx).memberKey
      for i in store.groupChats.indices { store.groupChats[i].members.removeAll { $0 == key } }
      return try toJsonObj(persistAndEmit())

    // MARK: Muse Code Providers
    case "getMuseCodeStatus":
      let status = MuseCodeManager.readStatus(
        providers: store.museCodeProviders,
        savedActiveId: store.activeMuseCodeProviderId,
        proxyStatus: museCodeProxy.status()
      )
      return try toJsonObj(status)

    case "upsertMuseCodeProvider":
      let p = (args.first as? [String: Any]) ?? [:]
      let name = ((p["name"] as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
      let baseUrl = MuseCodeManager.normalizeBaseUrl((p["baseUrl"] as? String) ?? "")
      guard !name.isEmpty else { throw AppError("Provider name must not be empty") }
      guard !baseUrl.isEmpty else { throw AppError("Base URL must not be empty") }
      let id = ((p["id"] as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        ? UUID().uuidString.lowercased()
        : (p["id"] as! String)
      let preset = (p["preset"] as? String) ?? "custom"
      let apiKey = (p["apiKey"] as? String) ?? ""
      let model = ((p["model"] as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
      let authMode = ((p["authMode"] as? String) == "none") ? "none" : "bearer"
      let latency = p["lastLatencyMs"] as? Int
      let models = (p["availableModels"] as? [String]) ?? []
      let existing = store.museCodeProviders.first(where: { $0.id == id })
      let rec = MuseCodeProviderRecord(
        id: id,
        name: String(name.prefix(48)),
        preset: preset,
        baseUrl: baseUrl,
        apiKey: apiKey,
        model: model,
        authMode: authMode,
        lastLatencyMs: latency ?? existing?.lastLatencyMs,
        availableModels: models.isEmpty ? (existing?.availableModels ?? []) : models,
        updatedAtMs: nowMs()
      )
      if let idx = store.museCodeProviders.firstIndex(where: { $0.id == id }) {
        store.museCodeProviders[idx] = rec
      } else {
        store.museCodeProviders.append(rec)
      }
      if store.activeMuseCodeProviderId == id {
        museCodeProxy.setActiveProvider(rec)
        let proxyUrl = store.museCodeProxyEnabled ? museCodeProxy.status().baseUrl : nil
        try? MuseCodeManager.applyProvider(rec, proxyBaseUrl: proxyUrl)
      }
      return try toJsonObj(persistAndEmit())

    case "deleteMuseCodeProvider":
      guard let id = args.first as? String,
            let idx = store.museCodeProviders.firstIndex(where: { $0.id == id }) else {
        throw AppError("Provider not found")
      }
      store.museCodeProviders.remove(at: idx)
      if store.activeMuseCodeProviderId == id {
        store.activeMuseCodeProviderId = "official"
        museCodeProxy.setActiveProvider(nil)
        try? MuseCodeManager.applyProvider(nil)
      }
      return try toJsonObj(persistAndEmit())

    case "applyMuseCodeProvider":
      let id = ((args.first as? String) ?? "official").trimmingCharacters(in: .whitespacesAndNewlines)
      if id.isEmpty || id == "official" {
        try MuseCodeManager.applyProvider(nil)
        store.activeMuseCodeProviderId = "official"
        museCodeProxy.setActiveProvider(nil)
        notice = "Switched back to the official Muse Code default mode"
      } else {
        guard let rec = store.museCodeProviders.first(where: { $0.id == id }) else {
          throw AppError("Provider not found")
        }
        museCodeProxy.setActiveProvider(rec)
        if store.museCodeProxyEnabled {
          museCodeProxy.configure(enabled: true, port: store.museCodeProxyPort, activeProvider: rec)
          try MuseCodeManager.applyProvider(rec, proxyBaseUrl: museCodeProxy.status().baseUrl)
          notice = "Muse Code hot-switched to \(rec.name) via the local loopback (key never written to disk + precise usage tracking)"
        } else {
          try MuseCodeManager.applyProvider(rec, proxyBaseUrl: nil)
          notice = "Muse Code switched directly to \(rec.name)"
        }
        store.activeMuseCodeProviderId = rec.id
      }
      return try toJsonObj(persistAndEmit())

    case "setMuseCodeProxyConfig":
      let p = (args.first as? [String: Any]) ?? [:]
      let enabled = (p["enabled"] as? Bool) ?? store.museCodeProxyEnabled
      let port = (p["port"] as? Int) ?? store.museCodeProxyPort
      store.museCodeProxyEnabled = enabled
      if (1024...65535).contains(port) { store.museCodeProxyPort = port }
      let activeRec = store.museCodeProviders.first(where: { $0.id == store.activeMuseCodeProviderId })
      museCodeProxy.configure(enabled: store.museCodeProxyEnabled, port: store.museCodeProxyPort, activeProvider: activeRec)
      if let activeRec {
        let proxyUrl = store.museCodeProxyEnabled ? museCodeProxy.status().baseUrl : nil
        try? MuseCodeManager.applyProvider(activeRec, proxyBaseUrl: proxyUrl)
      }
      notice = store.museCodeProxyEnabled
        ? "Muse Code local loopback forwarding enabled (127.0.0.1:\(store.museCodeProxyPort))"
        : "Local loopback forwarding disabled; switched back to direct configuration mode"
      return try toJsonObj(persistAndEmit())

    case "resetUsageStats":
      let scope = (args.first as? String) ?? "all"
      usageTracker.reset(scope: scope)
      notice = scope == "muse" ? "Cleared Muse account statistics" : scope == "byok" ? "Cleared external BYOK statistics" : "Cleared all usage statistics"
      return try toJsonObj(persistAndEmit())

    case "testMuseCodeProvider":
      let p = (args.first as? [String: Any]) ?? [:]
      let baseUrl = (p["baseUrl"] as? String) ?? ""
      let apiKey = (p["apiKey"] as? String) ?? ""
      let authMode = ((p["authMode"] as? String) == "none") ? "none" : "bearer"
      let res = await MuseCodeManager.testProvider(baseUrl: baseUrl, apiKey: apiKey, authMode: authMode)
      if let pid = p["id"] as? String,
         let idx = store.museCodeProviders.firstIndex(where: { $0.id == pid }) {
        if res.ok {
          store.museCodeProviders[idx].lastLatencyMs = res.latencyMs
          if !res.models.isEmpty {
            store.museCodeProviders[idx].availableModels = res.models
          }
          store.museCodeProviders[idx].updatedAtMs = nowMs()
          _ = persistAndEmit()
        }
      }
      return try toJsonObj(res)

    case "restoreMuseCodeBackup":
      try MuseCodeManager.restoreBackup()
      store.activeMuseCodeProviderId = nil
      notice = "Restored the original Muse Code settings.json from the automatic backup"
      return try toJsonObj(persistAndEmit())

    case "openMuseCodeSettingsFile":
      let (ok, path) = MuseCodeManager.openSettingsFile()
      return ["ok": ok, "path": path]

    // MARK: Skills & Plugins
    case "upsertSkill":
      let p = (args.first as? [String: Any]) ?? [:]
      let name = ((p["name"] as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
      let content = ((p["content"] as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
      guard !name.isEmpty, !content.isEmpty else { throw AppError("Skill name and content must not be empty") }
      let slug = slugifySkillName(((p["slug"] as? String) ?? "").isEmpty ? name : (p["slug"] as! String))
      if let eid = p["id"] as? String, let idx = store.skills.firstIndex(where: { $0.id == eid }) {
        store.skills[idx].name = String(name.prefix(48))
        store.skills[idx].slug = slug
        store.skills[idx].description = String(((p["description"] as? String) ?? "").prefix(160))
        store.skills[idx].category = String(((p["category"] as? String) ?? "Custom").prefix(24))
        store.skills[idx].scope = (p["scope"] as? String) ?? store.skills[idx].scope
        store.skills[idx].content = String(content.prefix(6000))
        store.skills[idx].updatedAtMs = nowMs()
      } else {
        store.skills.insert(SkillRecord(
          id: UUID().uuidString.lowercased(), name: String(name.prefix(48)), slug: slug,
          description: String(((p["description"] as? String) ?? "").prefix(160)),
          category: String(((p["category"] as? String) ?? "Custom").prefix(24)),
          content: String(content.prefix(6000)), enabled: (p["enabled"] as? Bool) ?? true,
          scope: (p["scope"] as? String) ?? "global", sourcePath: nil, pluginId: nil, updatedAtMs: nowMs()
        ), at: 0)
      }
      await syncPluginsToAllViews()
      return try toJsonObj(persistAndEmit())

    case "toggleSkill":
      guard let id = args.first as? String, let idx = store.skills.firstIndex(where: { $0.id == id }) else { throw AppError("Skill not found") }
      store.skills[idx].enabled = (args.count > 1 ? args[1] as? Bool : nil) ?? true
      await syncPluginsToAllViews()
      return try toJsonObj(persistAndEmit())

    case "deleteSkill":
      guard let id = args.first as? String else { throw AppError("Skill not found") }
      store.skills.removeAll { $0.id == id }
      await syncPluginsToAllViews()
      return try toJsonObj(persistAndEmit())

    case "importSkillMarkdownFiles":
      let panel = NSOpenPanel()
      panel.allowsMultipleSelection = true
      panel.canChooseFiles = true
      panel.allowedContentTypes = [.plainText]
      var imported = 0
      if panel.runModal() == .OK {
        for url in panel.urls {
          if let raw = try? String(contentsOf: url, encoding: .utf8),
             let rec = try? parseSkillMarkdown(raw, fallbackName: url.deletingPathExtension().lastPathComponent, sourcePath: url.path) {
            if let idx = store.skills.firstIndex(where: { $0.slug == rec.slug }) { store.skills[idx] = rec }
            else { store.skills.insert(rec, at: 0) }
            imported += 1
          }
        }
        await syncPluginsToAllViews()
        notice = "Imported \(imported) SKILL.md file(s)"
      }
      return ["snapshot": try toJsonObj(persistAndEmit()), "imported": imported]

    case "scanLocalSkillsFolder":
      var targetUrl: URL? = nil
      if let p = args.first as? String, !p.isEmpty { targetUrl = URL(fileURLWithPath: p) }
      else {
        let panel = NSOpenPanel()
        panel.canChooseDirectories = true
        panel.canChooseFiles = false
        if panel.runModal() == .OK { targetUrl = panel.url }
      }
      guard let dir = targetUrl else { return ["snapshot": try toJsonObj(makeSnapshot()), "imported": 0, "dirPath": NSNull()] }
      let found = scanLocalSkillsDirectory(dir)
      for rec in found {
        if let idx = store.skills.firstIndex(where: { $0.slug == rec.slug }) { store.skills[idx] = rec }
        else { store.skills.insert(rec, at: 0) }
      }
      store.settings.skillsWatchDir = dir.path
      await syncPluginsToAllViews()
      notice = found.isEmpty ? "No .md / SKILL.md found in the directory" : "Scanned and imported \(found.count) skills from \(dir.lastPathComponent)"
      return ["snapshot": try toJsonObj(persistAndEmit()), "imported": found.count, "dirPath": dir.path]

    case "exportSkillMarkdown":
      guard let id = args.first as? String, let sk = store.skills.first(where: { $0.id == id }) else { throw AppError("Skill not found") }
      let panel = NSSavePanel()
      panel.nameFieldStringValue = "\(sk.slug)-SKILL.md"
      if panel.runModal() == .OK, let url = panel.url {
        try serializeSkillMarkdown(sk).write(to: url, atomically: true, encoding: .utf8)
        notice = "Exported \(url.lastPathComponent)"
        emitSnapshot()
        return ["savedPath": url.path]
      }
      return ["savedPath": NSNull()]

    case "attachSkillToGroup":
      guard let sid = args.first as? String, args.count > 1, let gid = args[1] as? String,
            let sk = store.skills.first(where: { $0.id == sid }),
            let idx = store.groupChats.firstIndex(where: { $0.id == gid }) else { throw AppError("Skill or group chat not found") }
      if let sIdx = store.groupChats[idx].sharedSkills.firstIndex(where: { $0.name == sk.name }) {
        store.groupChats[idx].sharedSkills[sIdx].content = sk.content
        store.groupChats[idx].sharedSkills[sIdx].enabled = true
      } else {
        store.groupChats[idx].sharedSkills.append(GroupSharedSkill(id: UUID().uuidString.lowercased(), name: sk.name, description: sk.description, content: sk.content, enabled: true, globalSkillId: sk.id))
      }
      notice = "Attached “\(sk.name)” to group chat “\(store.groupChats[idx].name)”"
      return try toJsonObj(persistAndEmit())

    case "attachSkillsToActiveChat":
      // Positional arg: array of skill id strings.
      let ids: [String]
      if let arr = args.first as? [String] {
        ids = arr
      } else if let arr = args.first as? [Any] {
        let strings = arr.compactMap { $0 as? String }
        guard strings.count == arr.count else { throw AppError("Skill IDs must be strings") }
        ids = strings
      } else {
        throw AppError("Select at least one skill to attach")
      }
      return try await attachSkillsToActiveChat(ids)

    case "togglePlugin":
      guard let pid = args.first as? String, let idx = store.plugins.firstIndex(where: { $0.id == pid }) else { throw AppError("Plugin not found") }
      let enabled = (args.count > 1 ? args[1] as? Bool : nil) ?? true
      store.plugins[idx].enabled = enabled
      if pid == "builtin-auto-approve" { store.settings.autoApprove = enabled }
      if pid == "builtin-quota-keepalive" { restartSilentSyncTimer() }
      for i in store.skills.indices where store.skills[i].pluginId == pid { store.skills[i].enabled = enabled }
      await syncPluginsToAllViews()
      return try toJsonObj(persistAndEmit())

    case "updatePluginConfig":
      guard let pid = args.first as? String, let idx = store.plugins.firstIndex(where: { $0.id == pid }) else { throw AppError("Plugin not found") }
      if args.count > 1, let cfgRaw = args[1] as? [String: Any] {
        for (k, v) in cfgRaw {
          if let b = v as? Bool { store.plugins[idx].config[k] = .bool(b) }
          else if let i = v as? Int { store.plugins[idx].config[k] = .int(i) }
          else if let d = v as? Double { store.plugins[idx].config[k] = .double(d) }
          else if let s = v as? String { store.plugins[idx].config[k] = .string(s) }
        }
      }
      if args.count > 2, let css = args[2] as? String { store.plugins[idx].customCss = css }
      if pid == "builtin-quota-keepalive" {
        if let iv = store.plugins[idx].config["intervalMins"]?.intValue {
          store.settings.silentSyncIntervalMins = max(0, min(120, iv))
          restartSilentSyncTimer()
        }
        if let iso = store.plugins[idx].config["isolateSameProxy"]?.boolValue {
          let prev = store.settings.isolateSameProxyKeepAlive
          store.settings.isolateSameProxyKeepAlive = iso
          if iso && !prev, let activeId = activeAccountId, let activeAcc = store.accounts.first(where: { $0.id == activeId }) {
            releaseSameProxyPeers(for: activeAcc)
          } else if !iso && prev {
            Task { @MainActor [weak self] in
              guard let self, !self.isQuitting else { return }
              await self.prewarmEligibleColdAccounts()
            }
          }
        }
      }
      await syncPluginsToAllViews()
      notice = "Saved configuration for plugin “\(store.plugins[idx].name)”"
      return try toJsonObj(persistAndEmit())

    case "installCustomPlugin":
      let raw = (args.first as? String) ?? ""
      let pl = try validateCustomPluginManifest(raw)
      if let idx = store.plugins.firstIndex(where: { $0.id == pl.id }) { store.plugins[idx] = pl }
      else { store.plugins.append(pl) }
      if let bundled = pl.bundledSkills {
        store.skills.removeAll { $0.pluginId == pl.id }
        for bs in bundled {
          store.skills.insert(SkillRecord(
            id: UUID().uuidString.lowercased(), name: bs.name, slug: bs.slug ?? slugifySkillName(bs.name),
            description: bs.description, category: bs.category ?? pl.name, content: bs.content,
            enabled: pl.enabled, scope: "global", sourcePath: nil, pluginId: pl.id, updatedAtMs: nowMs()
          ), at: 0)
        }
      }
      await syncPluginsToAllViews()
      notice = "Installed plugin “\(pl.name) v\(pl.version)”"
      return try toJsonObj(persistAndEmit())

    case "importPluginJsonFile":
      let panel = NSOpenPanel()
      panel.allowedContentTypes = [.json]
      if panel.runModal() == .OK, let url = panel.url, let raw = try? String(contentsOf: url, encoding: .utf8) {
        let pl = try validateCustomPluginManifest(raw)
        let snap = try await dispatch(method: "installCustomPlugin", args: [raw])
        return ["snapshot": snap, "pluginName": pl.name]
      }
      return ["snapshot": try toJsonObj(makeSnapshot()), "pluginName": NSNull()]

    case "exportPluginJson":
      guard let pid = args.first as? String, let pl = store.plugins.first(where: { $0.id == pid }) else { throw AppError("Plugin not found") }
      let panel = NSSavePanel()
      panel.nameFieldStringValue = "\(pl.id).muse-plugin.json"
      if panel.runModal() == .OK, let url = panel.url {
        let enc = JSONEncoder(); enc.outputFormatting = [.prettyPrinted]
        try enc.encode(pl).write(to: url)
        notice = "Exported plugin “\(pl.name)”"
        emitSnapshot()
        return ["savedPath": url.path]
      }
      return ["savedPath": NSNull()]

    case "deletePlugin":
      guard let pid = args.first as? String, let idx = store.plugins.firstIndex(where: { $0.id == pid }) else { throw AppError("Plugin not found") }
      if store.plugins[idx].builtin { throw AppError("Built-in plugins cannot be deleted") }
      let name = store.plugins.remove(at: idx).name
      store.skills.removeAll { $0.pluginId == pid }
      await syncPluginsToAllViews()
      notice = "Uninstalled plugin “\(name)”"
      return try toJsonObj(persistAndEmit())

    case "runPluginWebhook":
      guard let pid = args.first as? String, args.count > 1, let wid = args[1] as? String,
            let pl = store.plugins.first(where: { $0.id == pid && $0.enabled }),
            let action = pl.webhooks?.first(where: { $0.id == wid }) else { throw AppError("Webhook action unavailable") }
      let input = (args.count > 2 ? args[2] as? String : nil) ?? ""
      let accName = store.accounts.first(where: { $0.id == activeAccountId })?.alias ?? ""
      let curUrl = activeAccountId.flatMap { warmPool[$0]?.webView.url?.absoluteString } ?? "https://muse.ai/"
      let out = try await executePluginWebhook(action: action, input: input, account: accName, url: curUrl)
      if action.insertMode == "copy" {
        NSPasteboard.general.clearContents(); NSPasteboard.general.setString(out, forType: .string)
        notice = "Webhook result copied"
      } else if action.insertMode == "append_composer", activeAccountId != nil {
        _ = try? await dispatch(method: "injectTextToActiveMuse", args: [out, false])
        notice = "Webhook result filled into the Muse composer"
      } else {
        notice = "Webhook “\(action.name)” executed successfully"
      }
      emitSnapshot()
      return ["output": out]

    // MARK: Settings & Adapters
    case "saveSiteAdapterOverrides":
      let raw = ((args.first as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
      if raw.isEmpty {
        store.siteAdapterOverrides = []
      } else {
        guard let d = raw.data(using: .utf8), let arr = try? JSONDecoder().decode([SiteAdapterConfig].self, from: d) else {
          throw AppError("Invalid site adapter JSON format; provide a SiteAdapterConfig array")
        }
        store.siteAdapterOverrides = arr
      }
      notice = "Site adapter rules updated"
      return try toJsonObj(persistAndEmit())

    case "resetSiteAdapterOverrides":
      store.siteAdapterOverrides = []
      notice = "Restored the default Muse site adapter rules"
      return try toJsonObj(persistAndEmit())

    case "updateSettings":
      let p = (args.first as? [String: Any]) ?? [:]
      if let t = p["theme"] as? String { store.settings.theme = t }
      if let m = p["minimizeToTray"] as? Bool { store.settings.minimizeToTray = m }
      if let g = p["globalShortcut"] as? String { store.settings.globalShortcut = g }
      if let qh = p["quickSendHotkey"] as? String {
        let trimmed = qh.trimmingCharacters(in: .whitespacesAndNewlines)
        if !trimmed.isEmpty && trimmed != store.settings.quickSendHotkey {
          let prev = store.settings.quickSendHotkey
          store.settings.quickSendHotkey = trimmed
          if !registerGlobalQuickSendHotKey() {
            store.settings.quickSendHotkey = prev
            _ = registerGlobalQuickSendHotKey()
            throw NSError(domain: "MuseManager", code: 409, userInfo: [NSLocalizedDescriptionKey: "Global shortcut \(trimmed) is already used by the system or another app; the original binding was restored"])
          }
        }
      }
      if let lb = p["localBridge"] as? [String: Any] {
        if let en = lb["enabled"] as? Bool { store.settings.localBridge.enabled = en }
        if let dirs = lb["allowedDirs"] as? [String] {
          store.settings.localBridge.allowedDirs = Array(NSOrderedSet(array: dirs.map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }.filter { !$0.isEmpty })) as? [String] ?? []
        }
        if let ar = lb["autoApproveReads"] as? Bool { store.settings.localBridge.autoApproveReads = ar }
        if let sh = lb["allowShell"] as? Bool { store.settings.localBridge.allowShell = sh }
      }
      if let a = p["autoApprove"] as? Bool {
        store.settings.autoApprove = a
        if let i = store.plugins.firstIndex(where: { $0.id == "builtin-auto-approve" }) { store.plugins[i].enabled = a }
      }
      var warmLimitChanged = false
      if let lim = p["sameProxyWarmLimit"] as? Int {
        let clamped = max(1, min(MAX_WARM_VIEWS, lim))
        if store.settings.sameProxyWarmLimit != clamped {
          store.settings.sameProxyWarmLimit = clamped
          store.settings.isolateSameProxyKeepAlive = (clamped <= 1)
          warmLimitChanged = true
        }
      } else if let iso = p["isolateSameProxyKeepAlive"] as? Bool {
        if store.settings.isolateSameProxyKeepAlive != iso {
          store.settings.isolateSameProxyKeepAlive = iso
          store.settings.sameProxyWarmLimit = iso ? 1 : max(2, store.settings.sameProxyWarmLimit)
          warmLimitChanged = true
        }
      }
      if warmLimitChanged {
        if let kIdx = store.plugins.firstIndex(where: { $0.id == "builtin-quota-keepalive" }) {
          store.plugins[kIdx].config["isolateSameProxy"] = .bool(store.settings.isolateSameProxyKeepAlive)
        }
        // Enforce new cap across all warm proxy groups
        for acc in store.accounts where warmPool[acc.id] != nil {
          releaseSameProxyPeers(for: acc, reservingNewSlot: false)
        }
        if effectiveSameProxyWarmLimit() > 1 {
          Task { @MainActor [weak self] in
            guard let self, !self.isQuitting else { return }
            await self.prewarmEligibleColdAccounts()
          }
        }
      }
      if let pcam = p["proxyConflictAlertMode"] as? String, ["soft", "strict", "off"].contains(pcam) {
        store.settings.proxyConflictAlertMode = pcam
      }
      if let pbg = p["pauseBackgroundConnections"] as? Bool {
        store.settings.pauseBackgroundConnections = pbg
        for (_, entry) in warmPool {
          if !pbg {
            setBackgroundSuspended(entry, false)
          } else if !entry.isForeground && entry.ready {
            scheduleBackgroundHibernate(for: entry, delaySeconds: 0.5)
          }
        }
      }
      if let dn = p["desktopNotifications"] as? Bool { store.settings.desktopNotifications = dn }
      if let iv = p["silentSyncIntervalMins"] as? Int { store.settings.silentSyncIntervalMins = max(0, min(120, iv)) }
      if let dl = p["downloadDir"] as? String {
        store.settings.downloadDir = try validateDownloadDir(dl)
      }
      if let acu = p["autoCheckUpdates"] as? Bool { store.settings.autoCheckUpdates = acu }
      if let aw = p["autoWarmupOnStart"] as? Bool { store.settings.autoWarmupOnStart = aw }
      restartSilentSyncTimer()
      restartUpdateCheckTimer()
      await syncPluginsToAllViews()
      return try toJsonObj(persistAndEmit())

    case "checkForUpdates":
      let silent = (args.first as? Bool) ?? false
      return try toJsonObj(await performUpdateCheck(silent: silent))

    case "installUpdate":
      return try toJsonObj(try await performAutoInstallUpdate())

    // MARK: Sync & Backup
    case "exportEncryptedBackup":
      let pass = (args.first as? String) ?? ""
      let payload = await buildBackupPayload()
      let env = try encryptBackupPayload(payload, passphrase: pass)
      let panel = NSSavePanel()
      panel.nameFieldStringValue = "muse-manager-backup.musebackup"
      if panel.runModal() == .OK, let url = panel.url {
        let enc = JSONEncoder(); enc.outputFormatting = [.prettyPrinted]
        try enc.encode(env).write(to: url, options: .atomic)
        try? FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: url.path)
        notice = "Encrypted export of \(env.summary.accountCount) accounts complete"
        emitSnapshot()
        return ["savedPath": url.path, "accountCount": env.summary.accountCount, "cookieAccountCount": env.summary.cookieAccountCount]
      }
      return ["savedPath": NSNull(), "accountCount": env.summary.accountCount, "cookieAccountCount": env.summary.cookieAccountCount]

    case "importEncryptedBackup":
      let pass = (args.first as? String) ?? ""
      let panel = NSOpenPanel()
      if panel.runModal() == .OK, let url = panel.url {
        let raw = try Data(contentsOf: url)
        let payload = try decryptBackupEnvelope(raw, passphrase: pass)
        let summary = await mergeBackupPayload(payload)
        notice = "Incremental import complete: added \(summary.addedAccounts) accounts and \(summary.mergedSkills) skills"
        let snap = persistAndEmit()
        Task { @MainActor [weak self] in
          try? await Task.sleep(nanoseconds: 1_000_000_000)
          await self?.prewarmEligibleColdAccounts()
        }
        return ["snapshot": try toJsonObj(snap), "summary": try toJsonObj(summary)]
      }
      return ["snapshot": try toJsonObj(makeSnapshot()), "summary": NSNull()]

    case "importLegacyChromeExport":
      let panel = NSOpenPanel()
      panel.allowedContentTypes = [.json]
      if panel.runModal() == .OK, let url = panel.url {
        let raw = try Data(contentsOf: url)
        let accounts = try parseLegacyChromeExtensionExport(raw)
        for item in accounts {
          let id = UUID().uuidString.lowercased()
          let exp = summarizeCookieExpiry(item.cookies)
          store.accounts.append(MuseAccountRecord(
            id: id, alias: item.alias, email: extractEmailHintFromCookies(item.cookies), displayName: nil,
            note: item.note, createdAtMs: item.savedAt, autoAlias: false, proxyUrl: nil, timezone: nil,
            avatarUrl: nil, quotaText: nil, quotaPercent: nil, quotaDetail: nil,
            authState: item.cookies.isEmpty ? "unknown" : "authenticated",
            cookieExpiresAtMs: exp.expiresAtMs, cookieSessionOnly: exp.sessionOnly, lastSyncedAtMs: nil
          ))
          if !item.cookies.isEmpty { _ = await writeCookies(item.cookies, toAccountId: id) }
        }
        if activeAccountId == nil { activeAccountId = store.accounts.first?.id }
        notice = "Migrated \(accounts.count) Muse accounts from the legacy Chrome extension"
        let snap = persistAndEmit()
        Task { @MainActor [weak self] in
          try? await Task.sleep(nanoseconds: 1_000_000_000)
          await self?.prewarmEligibleColdAccounts()
        }
        return ["snapshot": try toJsonObj(snap), "imported": accounts.count]
      }
      return ["snapshot": try toJsonObj(makeSnapshot()), "imported": 0]

    case "testWebDav":
      let cfg = try decodeArg(args.first, as: WebDavConfig.self)
      store.settings.webdav = cfg
      StorePersistence.saveAtomic(store, to: storeUrl)
      emitSnapshot()
      return try toJsonObj(try await testWebDavConnection(cfg))

    case "pushWebDav":
      let cfg = try decodeArg(args.first, as: WebDavConfig.self)
      let pass = (args.count > 1 ? args[1] as? String : nil) ?? ""
      store.settings.webdav = cfg
      StorePersistence.saveAtomic(store, to: storeUrl)
      emitSnapshot()
      let res = try await pushEncryptedWebDav(cfg, payload: await buildBackupPayload(), passphrase: pass)
      notice = "Encrypted and uploaded \(res.accountCount) accounts to WebDAV"
      emitSnapshot()
      return try toJsonObj(res)

    case "pullWebDav":
      let cfg = try decodeArg(args.first, as: WebDavConfig.self)
      let pass = (args.count > 1 ? args[1] as? String : nil) ?? ""
      store.settings.webdav = cfg
      StorePersistence.saveAtomic(store, to: storeUrl)
      emitSnapshot()
      let payload = try await pullEncryptedWebDav(cfg, passphrase: pass)
      let summary = await mergeBackupPayload(payload)
      notice = "WebDAV download and merge complete: added \(summary.addedAccounts) accounts"
      return ["snapshot": try toJsonObj(persistAndEmit()), "summary": try toJsonObj(summary)]

    default:
      throw AppError("Unknown method: \(method)")
    }
  }

  // MARK: - Group Chat Execution

  private func eligibleMembers(for group: GroupChatRecord) -> [EligibleMember] {
    var out: [EligibleMember] = []
    for m in group.members {
      if m.kind == "muse" {
        if let acc = store.accounts.first(where: { $0.id == m.id }), acc.authState != "logged_out", accountErrors[acc.id] == nil {
          out.append(EligibleMember(key: m, alias: acc.alias))
        }
      } else if let ext = store.externalAgents.first(where: { $0.id == m.id }) {
        out.append(EligibleMember(key: m, alias: ext.name))
      }
    }
    return out
  }

  private func pickAutoChannel(group: GroupChatRecord, channel: String, eligible: [EligibleMember], excluded: [MemberKey]) throws -> EligibleMember {
    let now = nowMs()
    let cands = eligible.filter { $0.key.kind == channel && !excluded.contains($0.key) }
    guard !cands.isEmpty else { throw AppError("No available members in channel “\(channel)”") }
    var usable: [(member: EligibleMember, cooldown: Bool, busy: Bool, eval: AccountQuotaEval, last: Int64)] = []
    for m in cands {
      var ev = AccountQuotaEval(depleted: false, stickyOk: true, tier: 3, effectiveUsedPercent: 50)
      if m.key.kind == "muse" {
        guard let acc = store.accounts.first(where: { $0.id == m.key.id }), acc.authState != "logged_out" else { continue }
        ev = evaluateAccountQuota(acc)
      }
      if ev.depleted { continue }
      let k = m.key.keyId
      let inCd = (cooldownUntilMs[k] ?? 0) > now || (m.key.kind == "muse" && (videoCooldownUntilMs[m.key.id] ?? 0) > now)
      usable.append((m, inCd, busyMembers.contains(k), ev, lastAssignedMs[k] ?? 0))
    }
    guard !usable.isEmpty else { throw AppError("All accounts in channel “\(channel)” have exhausted their quota") }
    if let sticky = stickyChannelAccount["\(group.id):\(channel)"],
       let hit = usable.first(where: { $0.member.key == sticky && !$0.busy && !$0.cooldown && $0.eval.stickyOk }) {
      return hit.member
    }
    usable.sort {
      if $0.cooldown != $1.cooldown { return !$0.cooldown }
      if $0.busy != $1.busy { return !$0.busy }
      if $0.eval.tier != $1.eval.tier { return $0.eval.tier < $1.eval.tier }
      if $0.eval.effectiveUsedPercent != $1.eval.effectiveUsedPercent { return $0.eval.effectiveUsedPercent < $1.eval.effectiveUsedPercent }
      return $0.last < $1.last
    }
    return usable[0].member
  }

  private func isGroupRunCancelled(_ groupId: String, expectedGen: Int) -> Bool {
    Task.isCancelled || (groupRunGen[groupId] ?? 0) != expectedGen
  }

  private func isMessageTurnCancelled(_ groupId: String, msgId: String, expectedGen: Int, expectedMsgGen: Int) -> Bool {
    isGroupRunCancelled(groupId, expectedGen: expectedGen) || (messageTurnGen[msgId] ?? 0) != expectedMsgGen
  }

  private func trackGroupTask(groupId: String, _ work: @escaping @MainActor () async -> Void) {
    let token = UUID()
    let task = Task { @MainActor [weak self] in
      defer {
        if let self {
          self.activeGroupTasks[groupId]?.removeValue(forKey: token)
          if self.activeGroupTasks[groupId]?.isEmpty == true {
            self.activeGroupTasks.removeValue(forKey: groupId)
          }
        }
      }
      await work()
    }
    var bucket = activeGroupTasks[groupId] ?? [:]
    bucket[token] = task
    activeGroupTasks[groupId] = bucket
  }

  private func cancelGroupTasksOnly(groupId: String) {
    groupRunGen[groupId, default: 0] += 1
    if let tasks = activeGroupTasks.removeValue(forKey: groupId) {
      for (_, t) in tasks { t.cancel() }
    }
    if let g = store.groupChats.first(where: { $0.id == groupId }) {
      let museIds = Set(
        g.messages
          .filter { $0.role == "assistant" && ($0.status == "sending" || $0.status == "streaming") }
          .compactMap { $0.sender?.kind == "muse" ? $0.sender?.id : nil }
      )
      for accId in museIds {
        if let entry = warmPool[accId] {
          let host = entry.webView.url?.host ?? "muse.ai"
          let adapter = resolveAdapterForHost(store.siteAdapterOverrides, host: host)
          let stopJs = MuseScripts.buildStopGroupWebViewJs(adapter: adapter)
          entry.webView.evaluateJavaScript(stopJs, completionHandler: nil)
        }
      }
    }
  }

  private func stopGroupGeneration(groupId: String) -> ManagerSnapshot {
    cancelGroupTasksOnly(groupId: groupId)
    if let gIdx = store.groupChats.firstIndex(where: { $0.id == groupId }) {
      for i in store.groupChats[gIdx].messages.indices {
        let st = store.groupChats[gIdx].messages[i].status
        if store.groupChats[gIdx].messages[i].role == "assistant" && (st == "queued" || st == "sending" || st == "streaming") {
          store.groupChats[gIdx].messages[i].status = "stopped"
          store.groupChats[gIdx].messages[i].error = nil
        }
      }
    }
    notice = "Stopped this round of group chat generation"
    return persistAndEmit()
  }

  private func saveGroupShareImage(dataUrl: String, suggestedName: String) throws -> [String: Any] {
    let trimmed = dataUrl.trimmingCharacters(in: .whitespacesAndNewlines)
    guard trimmed.lowercased().hasPrefix("data:image/png;base64,"),
          let comma = trimmed.firstIndex(of: ",") else {
      throw AppError("Only PNG images can be saved")
    }
    let b64 = String(trimmed[trimmed.index(after: comma)...])
    let pngMagic: [UInt8] = [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]
    guard b64.count <= 34_000_000,
          let pngData = Data(base64Encoded: b64),
          pngData.count >= 8,
          pngData.starts(with: pngMagic) else {
      throw AppError("Image data is invalid, not PNG format, or exceeds the size limit")
    }
    let cleanBase = String(
      suggestedName
        .replacingOccurrences(of: #"[^a-zA-Z0-9_\-\u4e00-\u9fa5\.]+"#, with: "-", options: .regularExpression)
        .replacingOccurrences(of: #"\.{2,}"#, with: ".", options: .regularExpression)
        .trimmingCharacters(in: CharacterSet(charactersIn: ".-"))
        .prefix(80)
    )
    let fileName = cleanBase.isEmpty ? "muse-group-share.png" : (cleanBase.lowercased().hasSuffix(".png") ? cleanBase : "\(cleanBase).png")
    let panel = NSSavePanel()
    panel.allowedContentTypes = [.png]
    panel.nameFieldStringValue = fileName
    panel.canCreateDirectories = true
    if panel.runModal() == .OK, let url = panel.url {
      try pngData.write(to: url, options: .atomic)
      notice = "Long image saved to \(url.lastPathComponent)"
      emitSnapshot()
      return ["savedPath": url.path]
    }
    return ["canceled": true]
  }

  private func saveGroupMarkdown(content: String, suggestedName: String) throws -> [String: Any] {
    let cleanBase = String(
      suggestedName
        .replacingOccurrences(of: #"[^a-zA-Z0-9_\-\u4e00-\u9fa5\.]+"#, with: "-", options: .regularExpression)
        .replacingOccurrences(of: #"\.{2,}"#, with: ".", options: .regularExpression)
        .trimmingCharacters(in: CharacterSet(charactersIn: ".-"))
        .prefix(80)
    )
    let fileName = cleanBase.isEmpty ? "muse-group-chat.md" : (cleanBase.lowercased().hasSuffix(".md") ? cleanBase : "\(cleanBase).md")
    let panel = NSSavePanel()
    panel.allowedContentTypes = [UTType(filenameExtension: "md") ?? .plainText]
    panel.allowsOtherFileTypes = true
    panel.nameFieldStringValue = fileName
    panel.canCreateDirectories = true
    if panel.runModal() == .OK, let url = panel.url {
      try Data(content.utf8).write(to: url, options: .atomic)
      notice = "Markdown saved to \(url.lastPathComponent)"
      emitSnapshot()
      return ["savedPath": url.path]
    }
    return ["canceled": true]
  }

  private func validateGroupAttachments(_ raw: [GroupChatAttachment]?) -> [GroupChatAttachment] {
    guard let raw, !raw.isEmpty else { return [] }
    var out: [GroupChatAttachment] = []
    for item in raw.prefix(4) {
      guard isValidGroupImageDataUrl(item.dataUrl) else { continue }
      let mime = item.mimeType.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
      let safeMime = ["image/png", "image/jpeg", "image/jpg", "image/webp", "image/gif"].contains(mime) ? mime : "image/png"
      let safeName = String(item.name.trimmingCharacters(in: .whitespacesAndNewlines).prefix(80))
      out.append(GroupChatAttachment(
        id: item.id.isEmpty ? UUID().uuidString.lowercased() : String(item.id.prefix(64)),
        name: safeName.isEmpty ? "image-\(out.count + 1).png" : safeName,
        mimeType: safeMime,
        dataUrl: item.dataUrl.trimmingCharacters(in: .whitespacesAndNewlines),
        sizeBytes: item.sizeBytes
      ))
    }
    return out
  }

  private func effectiveGroupPrompt(content: String, quote: GroupQuoteRef?, hasAttachments: Bool) -> String {
    let base = content.trimmingCharacters(in: .whitespacesAndNewlines)
    let text = base.isEmpty && hasAttachments ? "Please view and analyze the attached image." : base
    guard let quote else { return text }
    let who = quote.senderName.trimmingCharacters(in: .whitespacesAndNewlines)
    let snip = String(quote.snippet.trimmingCharacters(in: .whitespacesAndNewlines).prefix(320))
    guard !snip.isEmpty else { return text }
    return "[Quoting \(who.isEmpty ? "an earlier message" : who)]\n\(snip)\n\n\(text)"
  }

  private func sendGroupMessage(
    groupId: String,
    content: String,
    targetMembers: [MemberKey]?,
    autoChannels: [String]?,
    attachments rawAttachments: [GroupChatAttachment]? = nil,
    quote rawQuote: GroupQuoteRef? = nil,
    discussionRounds rawRounds: Int = 1
  ) async throws -> ManagerSnapshot {
    guard let gIdx = store.groupChats.firstIndex(where: { $0.id == groupId }) else { throw AppError("Group chat not found") }
    let attachments = validateGroupAttachments(rawAttachments)
    guard !content.isEmpty || !attachments.isEmpty else { throw AppError("Message content must not be empty") }
    let g = store.groupChats[gIdx]
    let eligible = eligibleMembers(for: g)
    guard !eligible.isEmpty else { throw AppError("No available online members in this group chat") }
    let totalRounds = g.workflowMode == "a2a_relay" ? 1 : max(1, min(5, rawRounds))
    let cleanQuote: GroupQuoteRef? = rawQuote.flatMap { q in
      let snip = String(q.snippet.trimmingCharacters(in: .whitespacesAndNewlines).prefix(320))
      guard !snip.isEmpty else { return nil }
      return GroupQuoteRef(
        messageId: String(q.messageId.prefix(64)),
        senderName: String(q.senderName.trimmingCharacters(in: .whitespacesAndNewlines).prefix(48)),
        snippet: snip
      )
    }

    let parsed = parseAtMentions(content, eligible: eligible)
    var dispatchList: [(member: EligibleMember, autoChannel: String?)] = []
    if parsed.mentionAll {
      dispatchList = eligible.map { ($0, nil) }
    } else {
      let explicit = !parsed.keys.isEmpty ? parsed.keys : (targetMembers ?? [])
      for k in explicit {
        if let hit = eligible.first(where: { $0.key == k }), !dispatchList.contains(where: { $0.member.key == k }) {
          dispatchList.append((hit, nil))
        }
      }
      let allChannels = Array(Set((autoChannels ?? []) + parsed.channels))
      for ch in allChannels where !dispatchList.contains(where: { $0.member.key.kind == ch }) {
        let picked = try pickAutoChannel(group: g, channel: ch, eligible: eligible, excluded: dispatchList.map(\.member.key))
        lastAssignedMs[picked.key.keyId] = nowMs()
        dispatchList.append((picked, ch))
      }
      if dispatchList.isEmpty { dispatchList = eligible.map { ($0, nil) } }
    }

    let ts = nowMs()
    store.groupChats[gIdx].messages.append(GroupChatMessage(
      id: UUID().uuidString.lowercased(), role: "user", sender: nil, senderName: "Me",
      content: content, createdAtMs: ts, status: "done", targets: dispatchList.map(\.member.key),
      error: nil, stageLabel: totalRounds >= 2 ? "Managed discussion, \(totalRounds) rounds" : nil, hopDepth: 0, autoRoutedChannel: nil,
      attachments: attachments.isEmpty ? nil : attachments, quote: cleanQuote
    ))

    var jobs: [(member: EligibleMember, msgId: String, autoCh: String?)] = []
    let total = dispatchList.count
    for (idx, item) in dispatchList.enumerated() {
      var stage: String? = nil
      if g.workflowMode == "commander" && total >= 2 {
        stage = idx == 0 ? "Commander assignment" : "Expert execution"
      } else if g.workflowMode == "review" && total >= 2 {
        if idx == 0 { stage = "Initial draft" }
        else if idx == total - 1 && total >= 3 { stage = "Final synthesis" }
        else { stage = "Cross-review" }
      } else if totalRounds >= 2 {
        stage = "Managed discussion 1/\(totalRounds)"
      }
      let mid = UUID().uuidString.lowercased()
      store.groupChats[gIdx].messages.append(GroupChatMessage(
        id: mid, role: "assistant", sender: item.member.key, senderName: item.member.alias,
        content: "", createdAtMs: ts + Int64(idx + 1), status: "queued", targets: [],
        error: nil, stageLabel: stage, hopDepth: 0, autoRoutedChannel: item.autoChannel
      ))
      jobs.append((item.member, mid, item.autoChannel))
    }
    let snap = persistAndEmit()
    let runGen = groupRunGen[groupId] ?? 0
    let promptText = effectiveGroupPrompt(content: content, quote: cleanQuote, hasAttachments: !attachments.isEmpty)

    if g.workflowMode == "commander" && jobs.count >= 2 {
      trackGroupTask(groupId: groupId) { [weak self] in
        guard let self else { return }
        let round1Replies = await self.runCommanderPipeline(groupId: groupId, rawContent: promptText, jobs: jobs, attachments: attachments, expectedGen: runGen)
        if totalRounds >= 2 && !round1Replies.isEmpty && !self.isGroupRunCancelled(groupId, expectedGen: runGen) {
          await self.runExtraDiscussionRounds(groupId: groupId, rawContent: promptText, participants: jobs.map { ($0.member, $0.autoCh) }, initialReplies: round1Replies, totalRounds: totalRounds, expectedGen: runGen)
        }
      }
    } else if g.workflowMode == "review" && jobs.count >= 2 {
      trackGroupTask(groupId: groupId) { [weak self] in
        guard let self else { return }
        let round1Replies = await self.runReviewPipeline(groupId: groupId, rawContent: promptText, jobs: jobs, attachments: attachments, expectedGen: runGen)
        if totalRounds >= 2 && !round1Replies.isEmpty && !self.isGroupRunCancelled(groupId, expectedGen: runGen) {
          await self.runExtraDiscussionRounds(groupId: groupId, rawContent: promptText, participants: jobs.map { ($0.member, $0.autoCh) }, initialReplies: round1Replies, totalRounds: totalRounds, expectedGen: runGen)
        }
      }
    } else if g.workflowMode == "a2a_relay" {
      let visited = jobs.map(\.member.key)
      for job in jobs where job.member.key.kind == "muse" {
        retainGroupMember(job.member.key.keyId)
      }
      layoutWebViews()
      for job in jobs {
        trackGroupTask(groupId: groupId) { [weak self] in
          guard let self else { return }
          defer { if job.member.key.kind == "muse" { self.releaseGroupMember(job.member.key.keyId) } }
          await self.runA2aChain(groupId: groupId, member: job.member, msgId: job.msgId, rawContent: promptText, hopDepth: 0, visited: visited, autoCh: job.autoCh, attachments: attachments, expectedGen: runGen)
        }
      }
    } else {
      // Reserve all parallel Muse members upfront so sameProxyWarmLimit never evicts a peer mid-flight
      for job in jobs where job.member.key.kind == "muse" {
        retainGroupMember(job.member.key.keyId)
      }
      layoutWebViews()
      trackGroupTask(groupId: groupId) { [weak self] in
        guard let self else { return }
        defer {
          for job in jobs where job.member.key.kind == "muse" {
            self.releaseGroupMember(job.member.key.keyId)
          }
        }
        var round1Replies: [(String, String)] = []
        var coldIdx = 0
        let staggeredJobs: [(member: EligibleMember, msgId: String, autoCh: String?, delayMs: UInt64)] = jobs.map { job in
          let isColdMuse = job.member.key.kind == "muse" && (self.warmPool[job.member.key.id]?.ready != true)
          let delayMs: UInt64 = isColdMuse ? UInt64(min(coldIdx * 450, 4500)) : 0
          if isColdMuse { coldIdx += 1 }
          return (job.member, job.msgId, job.autoCh, delayMs)
        }
        await withTaskGroup(of: (String, String)?.self) { tg in
          for job in staggeredJobs {
            tg.addTask { @MainActor in
              if job.delayMs > 0 {
                try? await Task.sleep(nanoseconds: job.delayMs * 1_000_000)
                if self.isGroupRunCancelled(groupId, expectedGen: runGen) { return nil }
              }
              if let res = await self.runMemberTurnWithFailover(groupId: groupId, member: job.member, msgId: job.msgId, rawContent: promptText, stageInstr: nil, hopDepth: 0, autoCh: job.autoCh, attachments: attachments, expectedGen: runGen) {
                return (res.member.alias, res.reply)
              }
              return nil
            }
          }
          for await item in tg {
            if let item { round1Replies.append(item) }
          }
        }
        if totalRounds >= 2 && !round1Replies.isEmpty && !self.isGroupRunCancelled(groupId, expectedGen: runGen) {
          await self.runExtraDiscussionRounds(groupId: groupId, rawContent: promptText, participants: jobs.map { ($0.member, $0.autoCh) }, initialReplies: round1Replies, totalRounds: totalRounds, expectedGen: runGen)
        }
      }
    }
    return snap
  }

  private func retryGroupMessage(groupId: String, messageId: String) async throws -> ManagerSnapshot {
    guard let gIdx = store.groupChats.firstIndex(where: { $0.id == groupId }),
          let mIdx = store.groupChats[gIdx].messages.firstIndex(where: { $0.id == messageId && $0.role == "assistant" }),
          let sender = store.groupChats[gIdx].messages[mIdx].sender else { throw AppError("No message available to retry") }
    let origUser = store.groupChats[gIdx].messages[..<mIdx].last(where: { $0.role == "user" })
    let userContent = origUser?.content ?? ""
    let attachments = origUser?.attachments ?? []
    guard !userContent.isEmpty || !attachments.isEmpty else { throw AppError("Missing the original question") }
    let promptText = effectiveGroupPrompt(content: userContent, quote: origUser?.quote, hasAttachments: !attachments.isEmpty)
    let alias = store.groupChats[gIdx].messages[mIdx].senderName
    let autoCh = store.groupChats[gIdx].messages[mIdx].autoRoutedChannel
    let nextMsgGen = (messageTurnGen[messageId] ?? 0) + 1
    messageTurnGen[messageId] = nextMsgGen
    store.groupChats[gIdx].messages[mIdx].status = "queued"
    store.groupChats[gIdx].messages[mIdx].content = ""
    store.groupChats[gIdx].messages[mIdx].error = nil
    let snap = persistAndEmit()
    let runGen = groupRunGen[groupId] ?? 0
    trackGroupTask(groupId: groupId) { [weak self] in
      guard let self else { return }
      _ = await self.runMemberTurnWithFailover(groupId: groupId, member: EligibleMember(key: sender, alias: alias), msgId: messageId, rawContent: promptText, stageInstr: nil, hopDepth: 0, autoCh: autoCh, attachments: attachments, expectedGen: runGen, expectedMsgGen: nextMsgGen)
    }
    return snap
  }

  private func skipGroupMessage(groupId: String, messageId: String) throws -> ManagerSnapshot {
    guard let gIdx = store.groupChats.firstIndex(where: { $0.id == groupId }),
          let mIdx = store.groupChats[gIdx].messages.firstIndex(where: { $0.id == messageId && $0.role == "assistant" }) else {
      throw AppError("Message not found")
    }
    messageTurnGen[messageId, default: 0] += 1
    if let sender = store.groupChats[gIdx].messages[mIdx].sender, sender.kind == "muse", let entry = warmPool[sender.id] {
      let host = entry.webView.url?.host ?? "muse.ai"
      let adapter = resolveAdapterForHost(store.siteAdapterOverrides, host: host)
      let stopJs = MuseScripts.buildStopGroupWebViewJs(adapter: adapter)
      entry.webView.evaluateJavaScript(stopJs, completionHandler: nil)
    }
    store.groupChats[gIdx].messages[mIdx].status = "stopped"
    store.groupChats[gIdx].messages[mIdx].error = "Skipped this member"
    return persistAndEmit()
  }

  private func rerouteGroupMessage(groupId: String, messageId: String, targetAccountId: String) async throws -> ManagerSnapshot {
    guard let gIdx = store.groupChats.firstIndex(where: { $0.id == groupId }),
          let mIdx = store.groupChats[gIdx].messages.firstIndex(where: { $0.id == messageId && $0.role == "assistant" }) else {
      throw AppError("No message available to resend with another account")
    }
    guard let targetAcc = store.accounts.first(where: { $0.id == targetAccountId }) else {
      throw AppError("Target Muse account not found")
    }
    let origUser = store.groupChats[gIdx].messages[..<mIdx].last(where: { $0.role == "user" })
    let userContent = origUser?.content ?? ""
    let attachments = origUser?.attachments ?? []
    guard !userContent.isEmpty || !attachments.isEmpty else { throw AppError("Missing the original question") }
    let promptText = effectiveGroupPrompt(content: userContent, quote: origUser?.quote, hasAttachments: !attachments.isEmpty)
    let nextMsgGen = (messageTurnGen[messageId] ?? 0) + 1
    messageTurnGen[messageId] = nextMsgGen
    let prevStopTarget: (WarmMuseView, String)? = {
      guard let prevSender = store.groupChats[gIdx].messages[mIdx].sender,
            prevSender.kind == "muse",
            let prevEntry = warmPool[prevSender.id] else { return nil }
      let host = prevEntry.webView.url?.host ?? "muse.ai"
      let adapter = resolveAdapterForHost(store.siteAdapterOverrides, host: host)
      return (prevEntry, MuseScripts.buildStopGroupWebViewJs(adapter: adapter))
    }()
    let newKey = MemberKey(kind: "muse", id: targetAcc.id)
    store.groupChats[gIdx].messages[mIdx].sender = newKey
    store.groupChats[gIdx].messages[mIdx].senderName = targetAcc.alias
    store.groupChats[gIdx].messages[mIdx].status = "queued"
    store.groupChats[gIdx].messages[mIdx].content = ""
    store.groupChats[gIdx].messages[mIdx].error = nil
    let snap = persistAndEmit()
    if let (prevEntry, stopJs) = prevStopTarget {
      Task { @MainActor in
        _ = try? await prevEntry.webView.evaluateJavaScript(stopJs)
      }
    }
    let runGen = groupRunGen[groupId] ?? 0
    trackGroupTask(groupId: groupId) { [weak self] in
      guard let self else { return }
      _ = await self.runMemberTurnWithFailover(groupId: groupId, member: EligibleMember(key: newKey, alias: targetAcc.alias), msgId: messageId, rawContent: promptText, stageInstr: nil, hopDepth: 0, autoCh: "muse", attachments: attachments, expectedGen: runGen, expectedMsgGen: nextMsgGen)
    }
    return snap
  }

  private func updateMsg(groupId: String, msgId: String, status: String? = nil, content: String? = nil, error: String?? = nil, sender: MemberKey? = nil, senderName: String? = nil, persist: Bool = false, expectedMsgGen: Int? = nil) {
    if let expectedMsgGen, (messageTurnGen[msgId] ?? 0) != expectedMsgGen { return }
    guard let gIdx = store.groupChats.firstIndex(where: { $0.id == groupId }),
          let mIdx = store.groupChats[gIdx].messages.firstIndex(where: { $0.id == msgId }) else { return }
    if let status { store.groupChats[gIdx].messages[mIdx].status = status }
    if let content { store.groupChats[gIdx].messages[mIdx].content = content }
    if let error { store.groupChats[gIdx].messages[mIdx].error = error }
    if let sender { store.groupChats[gIdx].messages[mIdx].sender = sender }
    if let senderName { store.groupChats[gIdx].messages[mIdx].senderName = senderName }
    if persist { persistAndEmit() } else { emitSnapshot() }
  }

  private func runCommanderPipeline(
    groupId: String,
    rawContent: String,
    jobs: [(member: EligibleMember, msgId: String, autoCh: String?)],
    attachments: [GroupChatAttachment],
    expectedGen: Int
  ) async -> [(String, String)] {
    let commanderJob = jobs[0]
    let workerJobs = Array(jobs.dropFirst())
    let rolesMap: [String: String] = {
      guard let g = store.groupChats.first(where: { $0.id == groupId }) else { return [:] }
      return Dictionary(
        g.memberRoles.map { ($0.member.keyId, $0.role.trimmingCharacters(in: .whitespacesAndNewlines)) },
        uniquingKeysWith: { _, new in new }
      )
    }()
    let peers = workerJobs.map { (alias: $0.member.alias, role: rolesMap[$0.member.key.keyId] ?? "") }

    guard let planRes = await runMemberTurnWithFailover(
      groupId: groupId,
      member: commanderJob.member,
      msgId: commanderJob.msgId,
      rawContent: rawContent,
      stageInstr: buildCommanderStageInstruction(stage: "dispatch", commanderAlias: commanderJob.member.alias, peers: peers),
      hopDepth: 0,
      autoCh: commanderJob.autoCh,
      attachments: attachments,
      expectedGen: expectedGen
    ) else {
      if !isGroupRunCancelled(groupId, expectedGen: expectedGen) {
        for rest in workerJobs { updateMsg(groupId: groupId, msgId: rest.msgId, status: "error", error: .some("Commander assignment failed; expert tasks skipped"), persist: true) }
      }
      return []
    }
    guard !isGroupRunCancelled(groupId, expectedGen: expectedGen) else { return [(planRes.member.alias, planRes.reply)] }

    for wj in workerJobs where wj.member.key.kind == "muse" {
      retainGroupMember(wj.member.key.keyId)
    }
    layoutWebViews()
    let cmdMedia = await captureRelayAttachments(from: planRes.member)
    let workerAttachments: [GroupChatAttachment] = Array((attachments + cmdMedia).prefix(4))
    var workerResults: [(String, String)] = []
    var synthAttachments: [GroupChatAttachment] = []
    var workerColdIdx = 0
    await withTaskGroup(of: (String, String, [GroupChatAttachment])?.self) { tg in
      for wj in workerJobs {
        let wRole = rolesMap[wj.member.key.keyId] ?? ""
        let execInstr = buildCommanderStageInstruction(
          stage: "execute",
          commanderAlias: planRes.member.alias,
          peers: peers,
          planText: planRes.reply,
          workerAlias: wj.member.alias,
          workerRole: wRole
        )
        let isColdMuse = wj.member.key.kind == "muse" && (self.warmPool[wj.member.key.id]?.ready != true)
        let staggerMs: UInt64 = isColdMuse ? UInt64(min(workerColdIdx * 450, 4500)) : 0
        if isColdMuse { workerColdIdx += 1 }
        tg.addTask { @MainActor in
          if staggerMs > 0 {
            try? await Task.sleep(nanoseconds: staggerMs * 1_000_000)
            if self.isGroupRunCancelled(groupId, expectedGen: expectedGen) { return nil }
          }
          if let res = await self.runMemberTurnWithFailover(groupId: groupId, member: wj.member, msgId: wj.msgId, rawContent: rawContent, stageInstr: execInstr, hopDepth: 0, autoCh: wj.autoCh, attachments: workerAttachments, expectedGen: expectedGen) {
            let genMedia = await self.captureRelayAttachments(from: res.member)
            return (res.member.alias, res.reply, genMedia)
          }
          return nil
        }
      }
      for await item in tg {
        if let item {
          workerResults.append((item.0, item.1))
          for att in item.2 where synthAttachments.count < 4 {
            synthAttachments.append(att)
          }
        }
      }
    }
    for wj in workerJobs where wj.member.key.kind == "muse" {
      releaseGroupMember(wj.member.key.keyId)
    }

    var allReplies = [(planRes.member.alias, planRes.reply)] + workerResults
    guard !workerResults.isEmpty, !isGroupRunCancelled(groupId, expectedGen: expectedGen),
          let gIdx = store.groupChats.firstIndex(where: { $0.id == groupId }) else {
      return allReplies
    }

    let synthMsgId = UUID().uuidString.lowercased()
    store.groupChats[gIdx].messages.append(GroupChatMessage(
      id: synthMsgId, role: "assistant", sender: planRes.member.key, senderName: planRes.member.alias,
      content: "", createdAtMs: nowMs(), status: "queued", targets: [], error: nil,
      stageLabel: "Commander decision", hopDepth: 0, autoRoutedChannel: commanderJob.autoCh
    ))
    persistAndEmit()
    let synthInstr = buildCommanderStageInstruction(
      stage: "synthesize",
      commanderAlias: planRes.member.alias,
      peers: peers,
      planText: planRes.reply,
      workerResults: workerResults
    )
    if let synthRes = await runMemberTurnWithFailover(groupId: groupId, member: planRes.member, msgId: synthMsgId, rawContent: rawContent, stageInstr: synthInstr, hopDepth: 0, autoCh: commanderJob.autoCh, attachments: synthAttachments, expectedGen: expectedGen) {
      allReplies.append((synthRes.member.alias, synthRes.reply))
    }
    return allReplies
  }

  private func runExtraDiscussionRounds(
    groupId: String,
    rawContent: String,
    participants: [(member: EligibleMember, autoCh: String?)],
    initialReplies: [(String, String)],
    totalRounds: Int,
    expectedGen: Int
  ) async {
    var prevReplies = initialReplies
    guard totalRounds >= 2, !participants.isEmpty else { return }
    for roundIdx in 2...totalRounds {
      guard !isGroupRunCancelled(groupId, expectedGen: expectedGen), !prevReplies.isEmpty else { break }
      guard let gIdx = store.groupChats.firstIndex(where: { $0.id == groupId }) else { break }
      var roundJobs: [(member: EligibleMember, msgId: String, autoCh: String?)] = []
      let baseTs = nowMs()
      for (i, p) in participants.enumerated() {
        let mid = UUID().uuidString.lowercased()
        store.groupChats[gIdx].messages.append(GroupChatMessage(
          id: mid, role: "assistant", sender: p.member.key, senderName: p.member.alias,
          content: "", createdAtMs: baseTs + Int64(i), status: "queued", targets: [], error: nil,
          stageLabel: "Managed discussion \(roundIdx)/\(totalRounds)", hopDepth: 0, autoRoutedChannel: p.autoCh
        ))
        roundJobs.append((p.member, mid, p.autoCh))
      }
      persistAndEmit()

      for job in roundJobs where job.member.key.kind == "muse" {
        retainGroupMember(job.member.key.keyId)
      }
      layoutWebViews()
      var nextReplies: [(String, String)] = []
      await withTaskGroup(of: (String, String)?.self) { tg in
        for job in roundJobs {
          let instr = buildDiscussionRoundInstruction(roundIndex: roundIdx, totalRounds: totalRounds, memberAlias: job.member.alias, prevRoundReplies: prevReplies)
          tg.addTask { @MainActor in
            if let res = await self.runMemberTurnWithFailover(groupId: groupId, member: job.member, msgId: job.msgId, rawContent: rawContent, stageInstr: instr, hopDepth: 0, autoCh: job.autoCh, attachments: [], expectedGen: expectedGen) {
              return (res.member.alias, res.reply)
            }
            return nil
          }
        }
        for await item in tg {
          if let item { nextReplies.append(item) }
        }
      }
      for job in roundJobs where job.member.key.kind == "muse" {
        releaseGroupMember(job.member.key.keyId)
      }
      prevReplies = nextReplies
    }
  }

  private func runReviewPipeline(groupId: String, rawContent: String, jobs: [(member: EligibleMember, msgId: String, autoCh: String?)], attachments: [GroupChatAttachment], expectedGen: Int) async -> [(String, String)] {
    let draftJob = jobs[0]
    guard let draftRes = await runMemberTurnWithFailover(
      groupId: groupId, member: draftJob.member, msgId: draftJob.msgId, rawContent: rawContent,
      stageInstr: buildReviewStageInstruction(stage: "draft", draftText: "", draftAuthor: draftJob.member.alias),
      hopDepth: 0, autoCh: draftJob.autoCh, attachments: attachments, expectedGen: expectedGen
    ) else {
      if !isGroupRunCancelled(groupId, expectedGen: expectedGen) {
        for rest in jobs.dropFirst() { updateMsg(groupId: groupId, msgId: rest.msgId, status: "error", error: .some("Initial draft failed; review skipped"), persist: true) }
      }
      return []
    }
    var collected = [(draftRes.member.alias, draftRes.reply)]
    guard !isGroupRunCancelled(groupId, expectedGen: expectedGen) else { return collected }
    let hasSynth = jobs.count >= 3
    let critiqueJobs = hasSynth ? Array(jobs[1..<(jobs.count - 1)]) : Array(jobs[1...])
    let critInstr = buildReviewStageInstruction(stage: "critique", draftText: draftRes.reply, draftAuthor: draftRes.member.alias)
    var critiques: [(String, String)] = []
    for cj in critiqueJobs {
      if isGroupRunCancelled(groupId, expectedGen: expectedGen) { return collected }
      if let res = await runMemberTurnWithFailover(groupId: groupId, member: cj.member, msgId: cj.msgId, rawContent: rawContent, stageInstr: critInstr, hopDepth: 0, autoCh: cj.autoCh, attachments: attachments, expectedGen: expectedGen) {
        critiques.append((res.member.alias, res.reply))
        collected.append((res.member.alias, res.reply))
      }
    }
    if hasSynth, !isGroupRunCancelled(groupId, expectedGen: expectedGen), let synthJob = jobs.last {
      let synthInstr = buildReviewStageInstruction(stage: "synthesis", draftText: draftRes.reply, draftAuthor: draftRes.member.alias, critiques: critiques)
      if let synthRes = await runMemberTurnWithFailover(groupId: groupId, member: synthJob.member, msgId: synthJob.msgId, rawContent: rawContent, stageInstr: synthInstr, hopDepth: 0, autoCh: synthJob.autoCh, attachments: [], expectedGen: expectedGen) {
        collected.append((synthRes.member.alias, synthRes.reply))
      }
    }
    return collected
  }

  private func captureRelayAttachments(from member: EligibleMember) async -> [GroupChatAttachment] {
    guard member.key.kind == "muse", let wv = warmPool[member.key.id]?.webView else { return [] }
    guard let raw = (try? await wv.evaluateJavaScript(MuseScripts.extractLatestAssistantImagesDataUrlsJs)) as? String,
          let data = raw.data(using: .utf8),
          let obj = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
          (obj["ok"] as? Bool) == true,
          let list = obj["images"] as? [[String: Any]] else {
      return []
    }
    var out: [GroupChatAttachment] = []
    for item in list.prefix(4) {
      guard let dataUrl = item["dataUrl"] as? String, dataUrl.hasPrefix("data:image/") else { continue }
      let name = (item["name"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines)
      let mime = (item["mimeType"] as? String) ?? "image/jpeg"
      let sz = item["size"] as? Int
      out.append(GroupChatAttachment(
        name: (name?.isEmpty == false) ? name! : "relay-output-\(out.count + 1).jpg",
        mimeType: mime,
        dataUrl: dataUrl,
        sizeBytes: sz
      ))
    }
    return out
  }

  private func runA2aChain(groupId: String, member: EligibleMember, msgId: String, rawContent: String, hopDepth: Int, visited: [MemberKey], autoCh: String?, attachments: [GroupChatAttachment], expectedGen: Int) async {
    guard !isGroupRunCancelled(groupId, expectedGen: expectedGen),
          let res = await runMemberTurnWithFailover(groupId: groupId, member: member, msgId: msgId, rawContent: rawContent, stageInstr: nil, hopDepth: hopDepth, autoCh: autoCh, attachments: attachments, expectedGen: expectedGen),
          !isGroupRunCancelled(groupId, expectedGen: expectedGen),
          let gIdx = store.groupChats.firstIndex(where: { $0.id == groupId }),
          hopDepth < store.groupChats[gIdx].maxRelayHops else { return }
    let eligible = eligibleMembers(for: store.groupChats[gIdx])
    let parsed = parseAtMentions(res.reply, eligible: eligible)
    let nextKeys = parsed.keys.filter { !visited.contains($0) }.prefix(2)
    guard !nextKeys.isEmpty else { return }
    let relayedMedia = await captureRelayAttachments(from: res.member)
    for nk in nextKeys {
      guard !isGroupRunCancelled(groupId, expectedGen: expectedGen) else { return }
      guard let curIdx = store.groupChats.firstIndex(where: { $0.id == groupId }) else { return }
      guard let nextM = eligible.first(where: { $0.key == nk }) else { continue }
      let nextMsgId = UUID().uuidString.lowercased()
      store.groupChats[curIdx].messages.append(GroupChatMessage(
        id: nextMsgId, role: "assistant", sender: nextM.key, senderName: nextM.alias,
        content: "", createdAtMs: nowMs(), status: "queued", targets: [], error: nil,
        stageLabel: relayedMedia.isEmpty ? "A2A relay #\(hopDepth + 1)" : "A2A media relay #\(hopDepth + 1)",
        hopDepth: hopDepth + 1, autoRoutedChannel: nil
      ))
      persistAndEmit()
      let mediaNote = relayedMedia.isEmpty ? "" : "\n[Automatically attached \(relayedMedia.count) image(s) generated by the previous member]"
      let handoff = "Previous member “\(res.member.alias)” is handing off to you:\(mediaNote)\n---\n\(res.reply.prefix(3200))\n---\nOriginal question: \(rawContent)"
      await runA2aChain(groupId: groupId, member: nextM, msgId: nextMsgId, rawContent: handoff, hopDepth: hopDepth + 1, visited: visited + [nk], autoCh: nil, attachments: relayedMedia, expectedGen: expectedGen)
    }
  }

  private func runMemberTurnWithFailover(groupId: String, member: EligibleMember, msgId: String, rawContent: String, stageInstr: String?, hopDepth: Int, autoCh: String?, attachments: [GroupChatAttachment], expectedGen: Int, expectedMsgGen: Int? = nil) async -> (member: EligibleMember, reply: String)? {
    let msgGen = expectedMsgGen ?? (messageTurnGen[msgId] ?? 0)
    if isMessageTurnCancelled(groupId, msgId: msgId, expectedGen: expectedGen, expectedMsgGen: msgGen) { return nil }
    if let reply = await runSingleMemberTurn(groupId: groupId, member: member, msgId: msgId, rawContent: rawContent, stageInstr: stageInstr, hopDepth: hopDepth, attachments: attachments, expectedGen: expectedGen, expectedMsgGen: msgGen) {
      if isMessageTurnCancelled(groupId, msgId: msgId, expectedGen: expectedGen, expectedMsgGen: msgGen) { return nil }
      stickyChannelAccount["\(groupId):\(member.key.kind)"] = member.key
      cooldownUntilMs.removeValue(forKey: member.key.keyId)
      return (member, reply)
    }
    if isMessageTurnCancelled(groupId, msgId: msgId, expectedGen: expectedGen, expectedMsgGen: msgGen) { return nil }
    cooldownUntilMs[member.key.keyId] = nowMs() + AUTO_ROUTE_COOLDOWN_MS
    guard let ch = autoCh, let g = store.groupChats.first(where: { $0.id == groupId }) else { return nil }
    guard let nextM = try? pickAutoChannel(group: g, channel: ch, eligible: eligibleMembers(for: g), excluded: [member.key]) else { return nil }
    if isMessageTurnCancelled(groupId, msgId: msgId, expectedGen: expectedGen, expectedMsgGen: msgGen) { return nil }
    lastAssignedMs[nextM.key.keyId] = nowMs()
    updateMsg(groupId: groupId, msgId: msgId, status: "queued", content: "", error: .some(nil), sender: nextM.key, senderName: nextM.alias, persist: true, expectedMsgGen: msgGen)
    if let reply2 = await runSingleMemberTurn(groupId: groupId, member: nextM, msgId: msgId, rawContent: rawContent, stageInstr: stageInstr, hopDepth: hopDepth, attachments: attachments, expectedGen: expectedGen, expectedMsgGen: msgGen) {
      if isMessageTurnCancelled(groupId, msgId: msgId, expectedGen: expectedGen, expectedMsgGen: msgGen) { return nil }
      stickyChannelAccount["\(groupId):\(nextM.key.kind)"] = nextM.key
      return (nextM, reply2)
    }
    return nil
  }

  private func retainGroupMember(_ busyKey: String) {
    inFlightGroupCounts[busyKey, default: 0] += 1
    busyMembers.insert(busyKey)
  }

  private func releaseGroupMember(_ busyKey: String) {
    let next = (inFlightGroupCounts[busyKey] ?? 1) - 1
    if next <= 0 {
      inFlightGroupCounts.removeValue(forKey: busyKey)
      busyMembers.remove(busyKey)
    } else {
      inFlightGroupCounts[busyKey] = next
    }
    layoutWebViews()
  }

  private func wakeAndSettleGroupWebView(_ entry: WarmMuseView) async {
    let evalWake: () async -> Bool = {
      guard let raw = (try? await entry.webView.evaluateJavaScript(MuseScripts.wakeGroupWebViewJs)) as? String,
            let obj = try? JSONSerialization.jsonObject(with: Data(raw.utf8)) as? [String: Any] else { return false }
      return (obj["connecting"] as? Bool) == true
    }
    let connecting = await evalWake()
    try? await Task.sleep(nanoseconds: 380_000_000)
    if connecting {
      for _ in 0..<7 {
        if Task.isCancelled { return }
        try? await Task.sleep(nanoseconds: 450_000_000)
        if !(await evalWake()) { break }
      }
    }
  }

  private func runSingleMemberTurn(groupId: String, member: EligibleMember, msgId: String, rawContent: String, stageInstr: String?, hopDepth: Int, attachments: [GroupChatAttachment], expectedGen: Int, expectedMsgGen: Int = 0) async -> String? {
    let isCancelled = { [weak self] () -> Bool in
      guard let self else { return true }
      return self.isMessageTurnCancelled(groupId, msgId: msgId, expectedGen: expectedGen, expectedMsgGen: expectedMsgGen)
    }
    guard !isCancelled(),
          let g = store.groupChats.first(where: { $0.id == groupId }) else { return nil }
    let busyKey = member.key.keyId
    retainGroupMember(busyKey)
    layoutWebViews()
    defer { releaseGroupMember(busyKey) }

    // Serialize turns targeting the exact same account so two prompts never collide in one tab
    while activeMemberTurns.contains(busyKey) {
      if isCancelled() { return nil }
      try? await Task.sleep(nanoseconds: 250_000_000)
    }
    if isCancelled() { return nil }
    activeMemberTurns.insert(busyKey)
    defer { activeMemberTurns.remove(busyKey) }

    let eligible = eligibleMembers(for: g)
    let fp = "\(g.sharedContext)|\(g.sharedSkills.filter(\.enabled).map(\.name).joined(separator: ","))|\(g.memberRoles.first(where: { $0.member == member.key })?.role ?? "")"
    let syncKey = "\(groupId)|\(busyKey)"
    let includeK = member.key.kind != "muse" || groupContextSynced[syncKey] != fp
    let prompts = buildGroupMemberPrompt(group: g, memberKey: member.key, memberAlias: member.alias, eligible: eligible, rawUserContent: rawContent, stageInstruction: stageInstr, includeKnowledge: includeK, hopDepth: hopDepth)

    updateMsg(groupId: groupId, msgId: msgId, status: "sending", error: .some(nil), expectedMsgGen: expectedMsgGen)

    do {
      if member.key.kind == "api" || member.key.kind == "cli" {
        guard let ext = store.externalAgents.first(where: { $0.id == member.key.id }) else {
          updateMsg(groupId: groupId, msgId: msgId, status: "error", error: .some("External member has been deleted"), persist: true, expectedMsgGen: expectedMsgGen)
          return nil
        }
        let reply: String
        if ext.kind == "openai_api" {
          reply = try await executeOpenAiApiTurn(agent: ext, systemPrompt: prompts.systemPrompt, userPrompt: prompts.userPrompt, attachments: attachments, onProgress: { [weak self] partial in
            Task { @MainActor in
              guard let self, !self.isMessageTurnCancelled(groupId, msgId: msgId, expectedGen: expectedGen, expectedMsgGen: expectedMsgGen) else { return }
              self.updateMsg(groupId: groupId, msgId: msgId, status: "streaming", content: partial, expectedMsgGen: expectedMsgGen)
            }
          }, onUsage: { [weak self] usage in
            guard let self else { return }
            self.usageTracker.recordByok(
              source: "group_chat",
              providerId: ext.id,
              providerName: ext.name,
              model: ext.model,
              inputTokens: usage.inputTokens,
              outputTokens: usage.outputTokens,
              totalTokens: usage.totalTokens,
              exact: usage.exact
            )
            Task { @MainActor in self.emitSnapshot() }
          })
        } else {
          reply = try await executeLocalCliTurn(agent: ext, fullPrompt: prompts.combinedWebPrompt) { [weak self] partial in
            Task { @MainActor in
              guard let self, !self.isMessageTurnCancelled(groupId, msgId: msgId, expectedGen: expectedGen, expectedMsgGen: expectedMsgGen) else { return }
              self.updateMsg(groupId: groupId, msgId: msgId, status: "streaming", content: partial, expectedMsgGen: expectedMsgGen)
            }
          }
        }
        if isCancelled() { return nil }
        updateMsg(groupId: groupId, msgId: msgId, status: "done", content: reply, error: .some(nil), persist: true, expectedMsgGen: expectedMsgGen)
        return reply
      }

      let entry = try await ensureAccountView(member.key.id, foreground: false)
      setBackgroundSuspended(entry, false)
      layoutWebViews() // Keep active group-chat WKWebView unhidden behind uiWebView so macOS WebKit does not throttle JS/DOM!
      defer {
        entry.lastUsedMs = nowMs()
        if !entry.isForeground && store.settings.pauseBackgroundConnections {
          scheduleBackgroundHibernate(for: entry, delaySeconds: 2.5)
        }
      }
      for _ in 0..<60 where !entry.ready {
        if isCancelled() { return nil }
        try? await Task.sleep(nanoseconds: 350_000_000)
      }

      await wakeAndSettleGroupWebView(entry)
      if isCancelled() { return nil }
      let host = entry.webView.url?.host ?? "muse.ai"
      let adapter = resolveAdapterForHost(store.siteAdapterOverrides, host: host)

      func evalJsonObj(_ js: String) async -> [String: Any]? {
        guard let raw = (try? await entry.webView.evaluateJavaScript(js)) as? String,
              let parsed = try? JSONSerialization.jsonObject(with: Data(raw.utf8)) as? [String: Any] else { return nil }
        return parsed
      }

      func saveThreadBinding(_ url: String) {
        guard let gIdx = store.groupChats.firstIndex(where: { $0.id == groupId }) else { return }
        if let bIdx = store.groupChats[gIdx].threadBindings.firstIndex(where: { $0.member == member.key }) {
          if store.groupChats[gIdx].threadBindings[bIdx].threadUrl == url { return }
          store.groupChats[gIdx].threadBindings[bIdx] = GroupThreadBinding(member: member.key, threadUrl: url, updatedAtMs: nowMs())
        } else {
          store.groupChats[gIdx].threadBindings.append(GroupThreadBinding(member: member.key, threadUrl: url, updatedAtMs: nowMs()))
        }
        _ = persistAndEmit()
      }

      var boundThreadUrl: String? = store.groupChats
        .first(where: { $0.id == groupId })?
        .threadBindings
        .first(where: { $0.member == member.key })
        .flatMap { GroupThreadHelper.normalizeGroupThreadUrl($0.threadUrl, patterns: adapter.threadUrlPatterns) }
      var expectedNewThread = false
      let isMuseTarget = GroupThreadHelper.isMuseHost(host)
      var sideChatConfirmed = !isMuseTarget
      var sideChatFailReason = ""
      let probeJs = MuseScripts.buildGroupThreadProbeJs(adapter: adapter)

      if let existingBound = boundThreadUrl {
        let probe = (await evalJsonObj(probeJs)) ?? [:]
        let wvUrlStr = entry.webView.url?.absoluteString ?? ""
        let curUrl = GroupThreadHelper.captureThreadUrl(
          wvUrl: wvUrlStr,
          jsLocationHref: probe["url"] as? String,
          anchored: true,
          patterns: adapter.threadUrlPatterns
        ) ?? GroupThreadHelper.probeThreadUrl(probe: probe, patterns: adapter.threadUrlPatterns)
          ?? (probe["url"] as? String)
          ?? wvUrlStr
        if !GroupThreadHelper.boundThreadUrlMismatch(currentUrl: curUrl, boundThreadUrl: existingBound) {
          sideChatConfirmed = true
        } else {
          let retJs = MuseScripts.buildGroupReturnToThreadJs(boundThreadUrl: existingBound)
          var arrived = false
          for _ in 0..<2 {
            if isCancelled() { return nil }
            _ = await evalJsonObj(retJs)
            try? await Task.sleep(nanoseconds: 650_000_000)
            let p2 = (await evalJsonObj(probeJs)) ?? [:]
            let u2 = GroupThreadHelper.captureThreadUrl(
              wvUrl: entry.webView.url?.absoluteString ?? "",
              jsLocationHref: p2["url"] as? String,
              anchored: true,
              patterns: adapter.threadUrlPatterns
            ) ?? GroupThreadHelper.probeThreadUrl(probe: p2, patterns: adapter.threadUrlPatterns)
              ?? (p2["url"] as? String)
              ?? ""
            if !GroupThreadHelper.boundThreadUrlMismatch(currentUrl: u2, boundThreadUrl: existingBound) {
              arrived = true
              break
            }
          }
          if !arrived, let targetUrl = URL(string: existingBound) {
            entry.ready = false
            entry.webView.load(URLRequest(url: targetUrl))
            for _ in 0..<35 where !entry.ready {
              if isCancelled() { return nil }
              try? await Task.sleep(nanoseconds: 350_000_000)
            }
            if isCancelled() { return nil }
            try? await Task.sleep(nanoseconds: 400_000_000)
            let pFinal = (await evalJsonObj(probeJs)) ?? [:]
            let uFinal = GroupThreadHelper.captureThreadUrl(
              wvUrl: entry.webView.url?.absoluteString ?? "",
              jsLocationHref: pFinal["url"] as? String,
              anchored: true,
              patterns: adapter.threadUrlPatterns
            ) ?? GroupThreadHelper.probeThreadUrl(probe: pFinal, patterns: adapter.threadUrlPatterns)
              ?? (pFinal["url"] as? String)
              ?? ""
            if !GroupThreadHelper.boundThreadUrlMismatch(currentUrl: uFinal, boundThreadUrl: existingBound) {
              arrived = true
            }
          }
          if arrived {
            sideChatConfirmed = true
          } else {
            sideChatFailReason = "Could not switch back to the bound dedicated side chat; sending was blocked to avoid polluting the main chat"
          }
        }
      } else if isMuseTarget {
        // Wait for React SPA hydration during concurrent cold starts before locating side-chat controls.
        var probe: [String: Any] = [:]
        for _ in 0..<20 {
          if isCancelled() { return nil }
          probe = (await evalJsonObj(probeJs)) ?? [:]
          if (probe["loggedOut"] as? Bool) == true {
            sideChatFailReason = "This account login session has expired; go to the workspace and sign in again"
            break
          }
          if (probe["hasComposer"] as? Bool) == true {
            break
          }
          try? await Task.sleep(nanoseconds: 500_000_000)
        }
        if isCancelled() { return nil }
        if sideChatFailReason.isEmpty {
          if let adopted = GroupThreadHelper.canAdoptCurrentEmptyThread(probe: probe, patterns: adapter.threadUrlPatterns) {
            boundThreadUrl = adopted
            saveThreadBinding(adopted)
            sideChatConfirmed = true
          } else {
            let beforeFormal = GroupThreadHelper.probeThreadUrl(probe: probe, patterns: adapter.threadUrlPatterns)
            let newClickJs = MuseScripts.buildGroupNewThreadClickJs(adapter: adapter)
            for attempt in 0..<4 {
              if isCancelled() { return nil }
              if attempt > 0 {
                _ = await evalJsonObj(MuseScripts.relayOpenSideChatsJs)
                try? await Task.sleep(nanoseconds: 650_000_000)
              }
              var clickRes = (await evalJsonObj(newClickJs)) ?? [:]
              if (clickRes["clicked"] as? Bool) != true {
                _ = await evalJsonObj(MuseScripts.relayOpenSideChatsJs)
                try? await Task.sleep(nanoseconds: 550_000_000)
                clickRes = (await evalJsonObj(newClickJs)) ?? [:]
              }
              if (clickRes["clicked"] as? Bool) == true {
                expectedNewThread = true
                for _ in 0..<10 {
                  if isCancelled() { return nil }
                  try? await Task.sleep(nanoseconds: 350_000_000)
                  let p2 = (await evalJsonObj(probeJs)) ?? [:]
                  let afterFormal = GroupThreadHelper.probeThreadUrl(probe: p2, patterns: adapter.threadUrlPatterns)
                  let hasComp = (p2["hasComposer"] as? Bool) ?? false
                  if let newU = afterFormal, newU != beforeFormal {
                    boundThreadUrl = newU
                    saveThreadBinding(newU)
                    sideChatConfirmed = true
                    break
                  }
                  let curPath = ((p2["pathname"] as? String) ?? "").lowercased()
                  if hasComp && (curPath.contains("/new") || curPath.contains("/draft")) {
                    sideChatConfirmed = true
                    break
                  }
                }
              }
              if sideChatConfirmed { break }
              try? await Task.sleep(nanoseconds: 700_000_000)
            }
            if !sideChatConfirmed {
              sideChatFailReason = "Dedicated side chat creation was not confirmed (the page may not have finished loading during concurrent cold start); sending was blocked to avoid polluting the main chat. Warm up first or click Retry."
            }
          }
        }
      }

      if isCancelled() { return nil }
      if isMuseTarget && !sideChatConfirmed {
        let errText = sideChatFailReason.isEmpty
          ? "Dedicated side chat isolation check failed; sending was blocked to avoid polluting the main chat"
          : sideChatFailReason
        let failStatus = errText.contains("login session has expired") ? "needs_auth" : "error"
        updateMsg(groupId: groupId, msgId: msgId, status: failStatus, error: .some(errText), persist: true, expectedMsgGen: expectedMsgGen)
        return nil
      }
      let jobId = "job_\(UUID().uuidString.prefix(8))"
      // Rebuilt per attempt: the binding is captured while polling, so a retry must use the current thread.
      func groupSendJs(recoverOnly: Bool = false, recoverLastText: String = "") -> String {
        MuseScripts.buildGroupSendJs(
          adapter: adapter,
          jobId: jobId,
          promptText: prompts.combinedWebPrompt,
          attachments: attachments,
          recoverOnly: recoverOnly,
          recoverLastText: recoverLastText,
          requiredThreadId: isMuseTarget ? (boundThreadUrl.flatMap { GroupThreadHelper.threadIdFromUrl($0) } ?? "") : nil
        )
      }

      var sendObj: [String: Any] = [:]
      for attempt in 0..<20 {
        if isCancelled() { return nil }
        if let parsed = await evalJsonObj(groupSendJs()) {
          sendObj = parsed
          let ok = (parsed["ok"] as? Bool) == true
          let st = (parsed["status"] as? String) ?? "error"
          if ok || (st != "no_composer" && st != "retry_soon") || attempt == 19 {
            break
          }
        }
        try? await Task.sleep(nanoseconds: 500_000_000)
      }

      if isCancelled() { return nil }
      guard (sendObj["ok"] as? Bool) == true else {
        let st = (sendObj["status"] as? String) ?? "error"
        let finalStatus = (st == "needs_auth" || st == "logged_out") ? "needs_auth" : "error"
        updateMsg(groupId: groupId, msgId: msgId, status: finalStatus, error: .some((sendObj["error"] as? String) ?? "Failed to send"), persist: true, expectedMsgGen: expectedMsgGen)
        return nil
      }

      groupContextSynced[syncKey] = fp
      updateMsg(groupId: groupId, msgId: msgId, status: "streaming", content: "", error: .some(nil), expectedMsgGen: expectedMsgGen)

      var lastRealText = ""
      var lastDisplayed = ""
      var boundLockedOrSampled = false
      var mismatchSinceMs: Int64? = nil
      var returnAttempts = 0
      var lastReturnAttemptMs: Int64 = 0
      var navigateRecoveryDone = false
      var sendRetries = 0
      var sendingStallReconcileDone = false

      for _ in 0..<700 {
        try? await Task.sleep(nanoseconds: 450_000_000)
        if isCancelled() {
          if !lastRealText.isEmpty && (messageTurnGen[msgId] ?? 0) == expectedMsgGen {
            updateMsg(groupId: groupId, msgId: msgId, status: "stopped", content: lastRealText, error: .some(nil), persist: true, expectedMsgGen: expectedMsgGen)
          }
          return nil
        }
        let pollJs = MuseScripts.buildGroupPollJs(
          adapter: adapter,
          jobId: jobId,
          memberAlias: member.alias,
          boundThreadUrl: boundThreadUrl,
          expectedNewThread: expectedNewThread
        )
        guard let pObj = await evalJsonObj(pollJs) else { continue }
        if isCancelled() { return nil }
        let state = (pObj["state"] as? String) ?? "streaming"
        let isTransient = (pObj["transient"] as? Bool) ?? false
        let txt = ((pObj["text"] as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let diag = pObj["diag"] as? [String: Any]
        let jsLocationHref = diag?["locationHref"] as? String
        let jsThreadIdRaw = diag?["jsThreadId"] as? String
        let jsThreadId = (jsThreadIdRaw?.isEmpty == false) ? jsThreadIdRaw : nil
        let anchorConfirmed = (diag?["anchorConfirmed"] as? Bool) ?? false
        let anchorEvidence = diag?["anchorEvidence"] as? String
        let jsUrlMismatch = (diag?["jsUrlMismatch"] as? Bool) ?? false
        let jsUrlMatch = (diag?["urlMatch"] as? Bool) == true
        let deliveryEv = (diag?["deliveryEvidence"] as? String) ?? ""
        let strongDelivery = deliveryEv == "user_turn_formal_thread" || deliveryEv == "strong_placeholder"
        let statusSending = (diag?["statusTextKind"] as? String) == "sending"
        let sendingStatusMs = (diag?["sendingStatusMs"] as? Int) ?? 0
        let candidateLength = (diag?["candidateLength"] as? Int) ?? 0
        let assistantTurnPresent = (diag?["assistantTurnPresent"] as? Bool) ?? false
        let stillUnsent = diag?["stillUnsent"] as? Bool
        let composerHasPrompt = diag?["composerHasPrompt"] as? Bool
        let newThreadCreated = (diag?["newThreadCreated"] as? Bool) ?? false
        let signals = (diag?["signals"] as? [String]) ?? []
        let strongGenerating = signals.contains("stop_selector") || signals.contains("stop_label") || signals.contains("composer_stop_icon")
        let networkActive = signals.contains("network")

        let wvUrlStr = entry.webView.url?.absoluteString ?? ""
        let boundId = boundThreadUrl.flatMap { GroupThreadHelper.threadIdFromUrl($0) }
        let staleRecovery = GroupThreadHelper.staleBoundRecovery(
          expectedNewThread: expectedNewThread,
          boundThreadId: boundId,
          currentThreadId: jsThreadId,
          anchorConfirmed: anchorConfirmed,
          anchorEvidence: anchorEvidence,
          boundLockedOrSampled: boundLockedOrSampled
        )

        if boundThreadUrl == nil || staleRecovery {
          if let captured = GroupThreadHelper.captureThreadUrl(
            wvUrl: wvUrlStr,
            jsLocationHref: jsLocationHref,
            anchored: anchorConfirmed || staleRecovery,
            patterns: adapter.threadUrlPatterns
          ), captured != boundThreadUrl {
            boundThreadUrl = captured
            saveThreadBinding(captured)
          }
        }

        let boundIdNow = boundThreadUrl.flatMap { GroupThreadHelper.threadIdFromUrl($0) }
        let managerMismatch = GroupThreadHelper.boundThreadUrlMismatch(currentUrl: wvUrlStr, boundThreadUrl: boundThreadUrl)
        let managerMatch = boundThreadUrl != nil && !managerMismatch
        let diffFormal = boundIdNow != nil && jsThreadId != nil && boundIdNow != jsThreadId
        let anchorTrusted = anchorConfirmed && !diffFormal
        if anchorTrusted && boundIdNow != nil {
          boundLockedOrSampled = true
        }

        let mismatchBlocked = GroupThreadHelper.urlMismatchBlocked(
          managerUrlMismatch: managerMismatch,
          managerUrlMatch: managerMatch,
          jsUrlMismatch: jsUrlMismatch,
          jsUrlMatch: jsUrlMatch,
          anchorTrusted: anchorTrusted,
          boundThreadId: boundIdNow,
          currentThreadId: jsThreadId,
          staleBoundRecovery: staleRecovery
        )

        if mismatchBlocked && state != "done" {
          let nowTs = nowMs()
          if mismatchSinceMs == nil { mismatchSinceMs = nowTs }
          let mismatchMs = Int(max(0, nowTs - (mismatchSinceMs ?? nowTs)))
          if GroupThreadHelper.mismatchPreservedDone(mismatchMs: mismatchMs, candidateLen: lastRealText.count) {
            usageTracker.recordMuseTurn(accountId: member.key.id, alias: member.alias, inputText: prompts.combinedWebPrompt, outputText: lastRealText)
            updateMsg(groupId: groupId, msgId: msgId, status: "done", content: lastRealText, error: .some(nil), persist: true, expectedMsgGen: expectedMsgGen)
            return lastRealText
          }
          let action = GroupThreadHelper.mismatchAction(
            isForeground: entry.isForeground,
            mismatchMs: mismatchMs,
            returnAttempts: returnAttempts,
            navigateRecoveryDone: navigateRecoveryDone,
            hasCandidate: !lastRealText.isEmpty
          )
          if action == "return", let bu = boundThreadUrl {
            if nowTs - lastReturnAttemptMs >= 5_000 {
              returnAttempts += 1
              lastReturnAttemptMs = nowTs
              _ = await evalJsonObj(MuseScripts.buildGroupReturnToThreadJs(boundThreadUrl: bu))
            }
          } else if action == "navigate_recover", let bu = boundThreadUrl, let targetUrl = URL(string: bu) {
            navigateRecoveryDone = true
            entry.ready = false
            entry.webView.load(URLRequest(url: targetUrl))
            for _ in 0..<35 where !entry.ready {
              if isCancelled() { return nil }
              try? await Task.sleep(nanoseconds: 350_000_000)
            }
            let recJs = groupSendJs(recoverOnly: true, recoverLastText: lastRealText)
            _ = await evalJsonObj(recJs)
          } else if action == "error_foreground" || action == "error_background" {
            updateMsg(groupId: groupId, msgId: msgId, status: "error", content: lastRealText, error: .some("The member page has navigated away from the dedicated side chat; switch back and retry"), persist: true, expectedMsgGen: expectedMsgGen)
            return nil
          }
          continue
        } else {
          mismatchSinceMs = nil
        }

        let stallAct = GroupThreadHelper.sendingStallAction(
          strongDelivery: strongDelivery,
          statusSending: statusSending,
          sendingStatusMs: sendingStatusMs,
          candidateLength: candidateLength,
          assistantTurnPresent: assistantTurnPresent,
          networkActive: networkActive,
          reconcileDone: sendingStallReconcileDone
        )
        if state == "sending_stall_reconcile" || stallAct != "wait_generating" {
          if stallAct == "reconcile_reload" {
            sendingStallReconcileDone = true
            updateMsg(groupId: groupId, msgId: msgId, status: "streaming", content: "Possibly stuck sending; reloading to confirm…", expectedMsgGen: expectedMsgGen)
            entry.ready = false
            if let bu = boundThreadUrl, let targetUrl = URL(string: bu) {
              entry.webView.load(URLRequest(url: targetUrl))
            } else {
              entry.webView.reload()
            }
            for _ in 0..<35 where !entry.ready {
              if isCancelled() { return nil }
              try? await Task.sleep(nanoseconds: 350_000_000)
            }
            try? await Task.sleep(nanoseconds: 500_000_000)
            let recJs = groupSendJs(recoverOnly: true, recoverLastText: lastRealText)
            let recRes = (await evalJsonObj(recJs)) ?? [:]
            if (recRes["status"] as? String) == "recover_anchor_not_found" {
              _ = await evalJsonObj(groupSendJs())
            }
            continue
          } else if stallAct == "error_sending_stall" {
            updateMsg(groupId: groupId, msgId: msgId, status: "error", content: lastRealText, error: .some("Message remains stuck in “still sending” (sending_stall_confirmed); check the network on that account page and retry"), persist: true, expectedMsgGen: expectedMsgGen)
            return nil
          } else if state == "sending_stall_reconcile" {
            continue
          }
        }

        if state == "stalled_retry" {
          let retryAct = GroupThreadHelper.stalledRetryAction(
            strongDelivery: strongDelivery,
            anchorConfirmed: anchorConfirmed,
            strongGenerating: strongGenerating,
            stillUnsent: stillUnsent,
            composerHasPrompt: composerHasPrompt,
            candidateLength: candidateLength,
            sendRetries: sendRetries,
            expectedNewThread: expectedNewThread,
            newThreadCreated: newThreadCreated,
            statusSending: statusSending
          )
          if retryAct == "retry_send" {
            sendRetries += 1
            _ = await evalJsonObj(groupSendJs())
            continue
          } else if retryAct == "error_still_unsent" {
            updateMsg(groupId: groupId, msgId: msgId, status: "error", content: lastRealText, error: .some("The message could not be sent automatically; check the composer or network on that account page and retry"), persist: true, expectedMsgGen: expectedMsgGen)
            return nil
          }
          continue
        } else if state == "streaming" {
          if !isTransient && !txt.isEmpty {
            boundLockedOrSampled = true
            lastRealText = txt
            if txt != lastDisplayed {
              lastDisplayed = txt
              updateMsg(groupId: groupId, msgId: msgId, status: "streaming", content: txt, expectedMsgGen: expectedMsgGen)
            }
          } else if isTransient && lastRealText.isEmpty && !txt.isEmpty && txt != lastDisplayed {
            lastDisplayed = txt
            updateMsg(groupId: groupId, msgId: msgId, status: "streaming", content: txt, expectedMsgGen: expectedMsgGen)
          }
        } else if state == "done" {
          let finalReply = !txt.isEmpty ? txt : lastRealText
          usageTracker.recordMuseTurn(accountId: member.key.id, alias: member.alias, inputText: prompts.combinedWebPrompt, outputText: finalReply)
          updateMsg(groupId: groupId, msgId: msgId, status: "done", content: finalReply, error: .some(nil), persist: true, expectedMsgGen: expectedMsgGen)
          return finalReply
        } else {
          let finalSt = state == "needs_auth" ? "needs_auth" : "error"
          updateMsg(groupId: groupId, msgId: msgId, status: finalSt, content: lastRealText, error: .some((pObj["error"] as? String) ?? "Reply error"), persist: true, expectedMsgGen: expectedMsgGen)
          return nil
        }
      }

      if isCancelled() { return nil }
      if !lastRealText.isEmpty {
        updateMsg(groupId: groupId, msgId: msgId, status: "done", content: lastRealText, error: .some(nil), persist: true, expectedMsgGen: expectedMsgGen)
        return lastRealText
      }
      updateMsg(groupId: groupId, msgId: msgId, status: "error", content: "", error: .some("Timed out waiting for a reply"), persist: true, expectedMsgGen: expectedMsgGen)
      return nil
    } catch is CancellationError {
      return nil
    } catch {
      if isCancelled() { return nil }
      updateMsg(groupId: groupId, msgId: msgId, status: "error", error: .some(error.localizedDescription), persist: true, expectedMsgGen: expectedMsgGen)
      return nil
    }
  }

  // MARK: - Backup Helpers

  private func buildBackupPayload() async -> BackupPayload {
    var ckMap: [String: [CookieSpec]] = [:]
    for acc in store.accounts { ckMap[acc.id] = await readCookies(fromAccountId: acc.id) }
    return BackupPayload(
      version: 1, exportedAtMs: nowMs(), accounts: store.accounts, accountCookies: ckMap,
      groupChats: store.groupChats, externalAgents: store.externalAgents,
      museCodeProviders: store.museCodeProviders,
      quickPrompts: store.quickPrompts,
      skills: store.skills, plugins: store.plugins, siteAdapterOverrides: store.siteAdapterOverrides
    )
  }

  private func mergeBackupPayload(_ payload: BackupPayload) async -> SyncImportSummary {
    var s = SyncImportSummary(addedAccounts: 0, updatedAccounts: 0, importedCookieAccounts: 0, mergedGroups: 0, mergedExternalAgents: 0, mergedSkills: 0, mergedPlugins: 0)
    for acc in payload.accounts {
      if let idx = store.accounts.firstIndex(where: { $0.id == acc.id }) {
        store.accounts[idx].email = acc.email ?? store.accounts[idx].email
        store.accounts[idx].proxyUrl = acc.proxyUrl ?? store.accounts[idx].proxyUrl
        store.accounts[idx].timezone = acc.timezone ?? store.accounts[idx].timezone
        s.updatedAccounts += 1
      } else {
        store.accounts.append(acc)
        s.addedAccounts += 1
      }
      if let cookies = payload.accountCookies[acc.id], !cookies.isEmpty {
        let n = await writeCookies(cookies, toAccountId: acc.id)
        if n > 0 { s.importedCookieAccounts += 1 }
      }
    }
    for e in payload.externalAgents where !store.externalAgents.contains(where: { $0.id == e.id }) {
      store.externalAgents.append(e); s.mergedExternalAgents += 1
    }
    for mp in payload.museCodeProviders ?? [] where !store.museCodeProviders.contains(where: { $0.id == mp.id }) {
      store.museCodeProviders.append(mp)
    }
    for qp in payload.quickPrompts ?? [] where !store.quickPrompts.contains(where: { $0.id == qp.id }) {
      store.quickPrompts.append(qp)
    }
    for g in payload.groupChats where !store.groupChats.contains(where: { $0.id == g.id }) {
      store.groupChats.append(g); s.mergedGroups += 1
    }
    for sk in payload.skills where !store.skills.contains(where: { $0.slug == sk.slug }) {
      store.skills.append(sk); s.mergedSkills += 1
    }
    for pl in payload.plugins where !pl.builtin && !store.plugins.contains(where: { $0.id == pl.id }) {
      store.plugins.append(pl); s.mergedPlugins += 1
    }
    store.plugins = ensureBuiltinPlugins(store.plugins)
    store.skills = migrateLegacyDefaultSkills(store.skills)
    store.quickPrompts = migrateLegacyQuickPrompts(store.quickPrompts)
    if activeAccountId == nil { activeAccountId = store.accounts.first?.id }
    await syncPluginsToAllViews()
    return s
  }

  // MARK: - Mobile Relay (LAN HTTP + Remote E2EE WebSocket)

  private func resolveMobileDistDir() -> URL {
    if let resDir = Bundle.main.resourceURL?.appendingPathComponent("mobile", isDirectory: true),
       FileManager.default.fileExists(atPath: resDir.appendingPathComponent("index.html").path) {
      return resDir
    }
    let cwd = URL(fileURLWithPath: FileManager.default.currentDirectoryPath, isDirectory: true)
    let devDir = cwd.appendingPathComponent("dist-mobile", isDirectory: true)
    if FileManager.default.fileExists(atPath: devDir.appendingPathComponent("index.html").path) {
      return devDir
    }
    return cwd.appendingPathComponent("docs/mobile", isDirectory: true)
  }

  private func setupMuseCodeProxy() {
    museCodeProxy.onUsageRecorded = { [weak self] provider, model, usage in
      guard let self else { return }
      self.usageTracker.recordByok(
        source: "muse_code",
        providerId: provider.id,
        providerName: provider.name,
        model: model,
        inputTokens: usage.inputTokens,
        outputTokens: usage.outputTokens,
        totalTokens: usage.totalTokens,
        exact: usage.exact
      )
      Task { @MainActor in
        self.emitSnapshot()
      }
    }
    museCodeProxy.onStatusChanged = { [weak self] in
      Task { @MainActor in
        self?.emitSnapshot()
      }
    }
    let activeRec = store.museCodeProviders.first(where: { $0.id == store.activeMuseCodeProviderId })
    museCodeProxy.configure(
      enabled: store.museCodeProxyEnabled,
      port: store.museCodeProxyPort,
      activeProvider: activeRec
    )
    setupMcpGateway()
    registerGlobalQuickSendHotKey()
  }

  private func setupMcpGateway() {
    if store.mcpGatewayToken.trimmingCharacters(in: .whitespacesAndNewlines).count >= 12 {
      mcpGateway.configure(enabled: false, port: store.mcpGatewayPort, token: store.mcpGatewayToken)
    } else if store.mcpGatewayEnabled {
      store.mcpGatewayToken = mcpGateway.currentToken()
      _ = persistAndEmit()
    }
    mcpGateway.onToolCall = { [weak self] name, toolArgs in
      guard let self else { return ["ok": false, "error": "app unavailable"] }
      return await self.handleMcpGatewayToolCall(name: name, arguments: toolArgs)
    }
    if store.mcpGatewayEnabled {
      mcpGateway.configure(enabled: true, port: store.mcpGatewayPort, token: store.mcpGatewayToken)
    }
  }

  private func parseCarbonHotkey(_ raw: String) -> (keyCode: UInt32, modifiers: UInt32)? {
    var mods: UInt32 = 0
    var keyCode: UInt32? = nil
    let letterMap: [String: UInt32] = [
      "A": UInt32(kVK_ANSI_A), "B": UInt32(kVK_ANSI_B), "C": UInt32(kVK_ANSI_C), "D": UInt32(kVK_ANSI_D),
      "E": UInt32(kVK_ANSI_E), "F": UInt32(kVK_ANSI_F), "G": UInt32(kVK_ANSI_G), "H": UInt32(kVK_ANSI_H),
      "I": UInt32(kVK_ANSI_I), "J": UInt32(kVK_ANSI_J), "K": UInt32(kVK_ANSI_K), "L": UInt32(kVK_ANSI_L),
      "M": UInt32(kVK_ANSI_M), "N": UInt32(kVK_ANSI_N), "O": UInt32(kVK_ANSI_O), "P": UInt32(kVK_ANSI_P),
      "Q": UInt32(kVK_ANSI_Q), "R": UInt32(kVK_ANSI_R), "S": UInt32(kVK_ANSI_S), "T": UInt32(kVK_ANSI_T),
      "U": UInt32(kVK_ANSI_U), "V": UInt32(kVK_ANSI_V), "W": UInt32(kVK_ANSI_W), "X": UInt32(kVK_ANSI_X),
      "Y": UInt32(kVK_ANSI_Y), "Z": UInt32(kVK_ANSI_Z),
      "0": UInt32(kVK_ANSI_0), "1": UInt32(kVK_ANSI_1), "2": UInt32(kVK_ANSI_2), "3": UInt32(kVK_ANSI_3),
      "4": UInt32(kVK_ANSI_4), "5": UInt32(kVK_ANSI_5), "6": UInt32(kVK_ANSI_6), "7": UInt32(kVK_ANSI_7),
      "8": UInt32(kVK_ANSI_8), "9": UInt32(kVK_ANSI_9),
      "SPACE": UInt32(kVK_Space),
      "F1": UInt32(kVK_F1), "F2": UInt32(kVK_F2), "F3": UInt32(kVK_F3), "F4": UInt32(kVK_F4),
      "F5": UInt32(kVK_F5), "F6": UInt32(kVK_F6), "F7": UInt32(kVK_F7), "F8": UInt32(kVK_F8),
      "F9": UInt32(kVK_F9), "F10": UInt32(kVK_F10), "F11": UInt32(kVK_F11), "F12": UInt32(kVK_F12)
    ]
    for rawPart in raw.split(separator: "+") {
      let part = rawPart.trimmingCharacters(in: .whitespaces).uppercased()
      switch part {
      case "CTRL", "CONTROL": mods |= UInt32(controlKey)
      case "ALT", "OPTION", "OPT": mods |= UInt32(optionKey)
      case "SHIFT": mods |= UInt32(shiftKey)
      case "META", "CMD", "COMMAND", "SUPER", "WIN": mods |= UInt32(cmdKey)
      default:
        if let code = letterMap[part] { keyCode = code }
      }
    }
    guard let code = keyCode, (mods & UInt32(controlKey | optionKey | cmdKey)) != 0 else { return nil }
    return (code, mods)
  }

  private static func normalizeThreadUrl(_ raw: String) -> String {
    let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
    guard let comps = URLComponents(string: trimmed) else {
      return trimmed.lowercased()
    }
    let scheme = (comps.scheme ?? "https").lowercased()
    let host = (comps.host ?? "").lowercased()
    var path = comps.path
    while path.count > 1 && path.hasSuffix("/") { path.removeLast() }
    let query = comps.percentEncodedQuery.map { "?\($0)" } ?? ""
    return "\(scheme)://\(host)\(path)\(query)".lowercased()
  }

  @discardableResult
  private func registerGlobalQuickSendHotKey() -> Bool {
    if let old = globalQuickSendHotKeyRef {
      UnregisterEventHotKey(old)
      globalQuickSendHotKeyRef = nil
    }
    if globalHotKeyHandlerRef == nil {
      var eventType = EventTypeSpec(eventClass: OSType(kEventClassKeyboard), eventKind: UInt32(kEventHotKeyPressed))
      let selfPtr = Unmanaged.passUnretained(self).toOpaque()
      var handlerRef: EventHandlerRef?
      let status = InstallEventHandler(
        GetApplicationEventTarget(),
        { _, _, userData -> OSStatus in
          guard let userData else { return noErr }
          let ctrl = Unmanaged<AppController>.fromOpaque(userData).takeUnretainedValue()
          Task { @MainActor in
            ctrl.triggerGlobalQuickSend()
          }
          return noErr
        },
        1,
        &eventType,
        selfPtr,
        &handlerRef
      )
      if status == noErr {
        globalHotKeyHandlerRef = handlerRef
      }
    }
    guard globalHotKeyHandlerRef != nil else { return false }
    guard let parsed = parseCarbonHotkey(store.settings.quickSendHotkey) else { return false }
    let hotKeyID = EventHotKeyID(signature: OSType(0x4D535153), id: 1) // 'MSQS'
    var hkRef: EventHotKeyRef?
    if RegisterEventHotKey(parsed.keyCode, parsed.modifiers, hotKeyID, GetApplicationEventTarget(), 0, &hkRef) == noErr {
      globalQuickSendHotKeyRef = hkRef
      return true
    }
    return false
  }

  private func triggerGlobalQuickSend() {
    NSApp.activate(ignoringOtherApps: true)
    if window.isMiniaturized { window.deminiaturize(nil) }
    window.acceptsMouseMovedEvents = true
    window.makeKeyAndOrderFront(nil)
    uiWebView?.evaluateJavaScript("window.__museOpenQuickSend && window.__museOpenQuickSend();", completionHandler: nil)
  }

  private func setupRelayService() {
    let dir = resolveMobileDistDir()
    let svc = RelayService(
      mobileDistDir: dir,
      rpcHandler: { [weak self] method, params in
        guard let self else { return (false, nil, "Desktop app is shutting down") }
        return await self.handleRelayRpc(method: method, params: params)
      },
      onStateChange: { [weak self] newState in
        guard let self else { return }
        self.relayState = newState
        self.emitSnapshot()
      }
    )
    self.relayService = svc
    svc.applyConfig(store.settings.relay)

    let wsNc = NSWorkspace.shared.notificationCenter
    wsNc.addObserver(forName: NSWorkspace.willSleepNotification, object: nil, queue: .main) { [weak svc] _ in
      svc?.handleSystemSleep()
    }
    wsNc.addObserver(forName: NSWorkspace.didWakeNotification, object: nil, queue: .main) { [weak svc] _ in
      svc?.handleSystemWake()
    }
    wsNc.addObserver(forName: NSWorkspace.screensDidWakeNotification, object: nil, queue: .main) { [weak svc] _ in
      svc?.ensureConnectedOnScreenWake()
    }
  }

  private func resolveMemberDisplayName(_ key: MemberKey) -> String {
    if key.kind == "muse" {
      return store.accounts.first(where: { $0.id == key.id })?.alias ?? "Muse"
    }
    return store.externalAgents.first(where: { $0.id == key.id })?.name ?? key.id
  }

  private func markAccountRelayActive(_ accId: String, ttlMs: Int64 = 18_000) {
    relayActiveUntilMs[accId] = max(relayActiveUntilMs[accId] ?? 0, nowMs() + ttlMs)
    relayCleanupTask?.cancel()
    relayCleanupTask = Task { @MainActor [weak self] in
      try? await Task.sleep(nanoseconds: UInt64(max(1, ttlMs + 800)) * 1_000_000)
      guard let self, !Task.isCancelled, !self.isQuitting else { return }
      let now = nowMs()
      self.relayActiveUntilMs = self.relayActiveUntilMs.filter { $0.value > now }
      self.layoutWebViews()
    }
  }

  private func prepareAccountViewForRelay(_ accId: String) async throws -> WarmMuseView {
    markAccountRelayActive(accId)
    let existed = warmPool[accId] != nil
    let entry = try await ensureAccountView(accId, foreground: false)
    let wasHidden = entry.webView.isHidden
    setBackgroundSuspended(entry, false)
    layoutWebViews()
    if !entry.ready {
      for _ in 0..<24 where !entry.ready {
        try? await Task.sleep(nanoseconds: 250_000_000)
      }
    }
    if wasHidden || !existed {
      _ = try? await entry.webView.evaluateJavaScript(MuseScripts.wakeGroupWebViewJs)
      _ = try? await entry.webView.evaluateJavaScript(MuseScripts.foregroundResumeReflowJs)
      try? await Task.sleep(nanoseconds: 260_000_000)
    } else {
      _ = try? await entry.webView.evaluateJavaScript(MuseScripts.wakeGroupWebViewJs)
    }
    return entry
  }

  func handleChildSpaceBridgeMessage(_ payload: [String: Any]) {
    guard let accId = payload["accountId"] as? String, !accId.isEmpty else { return }
    let w = (payload["frameW"] as? Int) ?? (payload["frameW"] as? NSNumber)?.intValue ?? 0
    let h = (payload["frameH"] as? Int) ?? (payload["frameH"] as? NSNumber)?.intValue ?? 0
    if w > 0 && h > 0 && (w < 180 || h < 140) { return }
    let frameKey = ((payload["frameKey"] as? String) ?? (payload["url"] as? String) ?? "frame").trimmingCharacters(in: .whitespacesAndNewlines)
    var enriched = payload
    enriched["receivedAtMs"] = nowMs()
    var bucket = childSpaceFrames[accId] ?? [:]
    bucket[frameKey.isEmpty ? "frame" : frameKey] = enriched
    if bucket.count > 12 {
      let oldest = bucket.min { (($0.value["receivedAtMs"] as? Int64) ?? 0) < (($1.value["receivedAtMs"] as? Int64) ?? 0) }
      if let k = oldest?.key { bucket.removeValue(forKey: k) }
    }
    childSpaceFrames[accId] = bucket
  }

  private func bestChildSpaceFrame(accId: String, minReceivedAtMs: Int64) -> [String: Any]? {
    guard let bucket = childSpaceFrames[accId], !bucket.isEmpty else { return nil }
    var best: [String: Any]? = nil
    var bestScore: Double = -1
    for (_, item) in bucket {
      let recAt = (item["receivedAtMs"] as? Int64) ?? 0
      if recAt < minReceivedAtMs { continue }
      let htmlLen = ((item["html"] as? String) ?? "").count
      let textLen = (item["visibleTextLen"] as? Int) ?? (item["textLen"] as? Int) ?? 0
      let hasVisual = (item["hasVisual"] as? Bool) ?? false
      if textLen < 6 && !hasVisual && htmlLen < 140 { continue }
      let fw = Double((item["frameW"] as? Int) ?? (item["frameW"] as? NSNumber)?.intValue ?? 400)
      let fh = Double((item["frameH"] as? Int) ?? (item["frameH"] as? NSNumber)?.intValue ?? 400)
      let areaScore = min(fw * fh, 1_500_000) / 10_000.0
      let contentScore = Double(min(textLen, 4000)) * 0.25 + (hasVisual ? 80.0 : 0.0) + Double(min(htmlLen, 40000)) * 0.004
      let score = areaScore + contentScore
      if score > bestScore {
        bestScore = score
        best = item
      }
    }
    return best
  }

  private func collectSpaceDetailPayload(
    accId: String,
    entry: WarmMuseView,
    fallbackTitle: String?,
    startedAtMs: Int64,
    wantSnapshot: Bool,
    maxWaitAttempts: Int
  ) async -> [String: Any] {
    var htmlObj: [String: Any] = [:]
    var chosenChild: [String: Any]? = nil
    let tries = max(1, maxWaitAttempts)
    let minRecAt = startedAtMs - 2500

    for attempt in 0..<tries {
      let raw = (try? await entry.webView.evaluateJavaScript(MuseScripts.relayCaptureSpaceHtmlJs)) as? String ?? "{}"
      htmlObj = (try? JSONSerialization.jsonObject(with: Data(raw.utf8)) as? [String: Any]) ?? [:]
      if let child = bestChildSpaceFrame(accId: accId, minReceivedAtMs: minRecAt) {
        chosenChild = child
        break
      }
      let srcdocHtml = (htmlObj["srcdocHtml"] as? String) ?? ""
      if srcdocHtml.count >= 120 && attempt >= 1 {
        break
      }
      let mainVisLen = (htmlObj["visibleTextLen"] as? Int) ?? (htmlObj["textLen"] as? Int) ?? 0
      let mainHasVisual = (htmlObj["hasVisual"] as? Bool) ?? false
      let mainIsChatLike = (htmlObj["isChatLike"] as? Bool) ?? false
      let mainSource = (htmlObj["sourceKind"] as? String) ?? "main"
      let iframeCount = (htmlObj["iframeCount"] as? Int) ?? 0
      if mainSource == "child_iframe" && (mainVisLen >= 10 || mainHasVisual) {
        break
      }
      if iframeCount == 0 && !mainIsChatLike && (mainVisLen >= 40 || (mainVisLen >= 12 && mainHasVisual)) && attempt >= 2 {
        break
      }
      if attempt == 2 || attempt == 5 {
        _ = try? await entry.webView.evaluateJavaScript(MuseScripts.foregroundResumeReflowJs)
      }
      if attempt < tries - 1 {
        try? await Task.sleep(nanoseconds: 480_000_000)
      }
    }

    // Re-check child frame one last time (including slightly older cached frame if same Space didn't reload)
    if chosenChild == nil {
      chosenChild = bestChildSpaceFrame(accId: accId, minReceivedAtMs: startedAtMs - 15_000)
    }

    let viewRaw = (try? await entry.webView.evaluateJavaScript(MuseScripts.relayReadSectionViewJs)) as? String ?? "{}"
    let viewObj = (try? JSONSerialization.jsonObject(with: Data(viewRaw.utf8)) as? [String: Any]) ?? [:]
    let chatObj = await readChatWithHydrationRetry(entry, maxAttempts: 1)

    let mainHtml = (htmlObj["html"] as? String) ?? ""
    let mainCss = (htmlObj["css"] as? String) ?? ""
    let mainLinks = (htmlObj["links"] as? [String]) ?? []
    let mainBaseUrl = (htmlObj["baseUrl"] as? String) ?? (viewObj["url"] as? String) ?? (entry.webView.url?.absoluteString ?? "https://muse.ai/")
    let mainHtmlClass = (htmlObj["htmlClass"] as? String) ?? ""
    let mainHtmlTheme = (htmlObj["htmlTheme"] as? String) ?? ""
    let mainHtmlStyle = (htmlObj["htmlStyle"] as? String) ?? ""
    let mainVisTextLen = (htmlObj["visibleTextLen"] as? Int) ?? (htmlObj["textLen"] as? Int) ?? 0
    let mainIsChatLike = (htmlObj["isChatLike"] as? Bool) ?? false
    let mainSummary = (htmlObj["summaryText"] as? String) ?? ""
    let srcdocHtml = (htmlObj["srcdocHtml"] as? String) ?? ""

    let childHtml = (chosenChild?["html"] as? String) ?? ""
    let childCss = (chosenChild?["css"] as? String) ?? ""
    let childLinks = (chosenChild?["links"] as? [String]) ?? []
    let childBaseUrl = (chosenChild?["baseUrl"] as? String) ?? (chosenChild?["url"] as? String) ?? mainBaseUrl
    let childHtmlClass = (chosenChild?["htmlClass"] as? String) ?? ""
    let childHtmlTheme = (chosenChild?["htmlTheme"] as? String) ?? ""
    let childHtmlStyle = (chosenChild?["htmlStyle"] as? String) ?? ""
    let childVisTextLen = (chosenChild?["visibleTextLen"] as? Int) ?? (chosenChild?["textLen"] as? Int) ?? 0
    let childSummary = (chosenChild?["summaryText"] as? String) ?? ""

    let useChild = !childHtml.isEmpty
    let useSrcdoc = !useChild && srcdocHtml.count >= 120
    let finalHtml = useChild ? childHtml : (useSrcdoc ? srcdocHtml : (mainIsChatLike ? "" : mainHtml))
    let finalCss = useChild ? childCss : (useSrcdoc ? "" : mainCss)
    let finalLinks = useChild ? childLinks : (useSrcdoc ? [] : mainLinks)
    let finalBaseUrl = useChild ? childBaseUrl : mainBaseUrl
    let finalHtmlClass = useChild ? childHtmlClass : (useSrcdoc ? "" : mainHtmlClass)
    let finalHtmlTheme = useChild ? childHtmlTheme : (useSrcdoc ? "" : mainHtmlTheme)
    let finalHtmlStyle = useChild ? childHtmlStyle : (useSrcdoc ? "" : mainHtmlStyle)
    let finalVisTextLen = useChild ? childVisTextLen : (useSrcdoc ? srcdocHtml.count : (mainIsChatLike ? 0 : mainVisTextLen))
    let finalBg = useChild ? ((chosenChild?["bodyBg"] as? String) ?? "") : ((htmlObj["bodyBg"] as? String) ?? "")
    let finalColor = useChild ? ((chosenChild?["bodyColor"] as? String) ?? "") : ((htmlObj["bodyColor"] as? String) ?? "")
    let finalSummary = !childSummary.isEmpty ? childSummary : (!mainSummary.isEmpty ? mainSummary : ((viewObj["summaryText"] as? String) ?? ""))
    let cropDict = (htmlObj["cropRect"] as? [String: Any]) ?? (viewObj["cropRect"] as? [String: Any])

    var payload: [String: Any] = [
      "accountId": accId,
      "title": (fallbackTitle?.isEmpty == false ? fallbackTitle! : ((chosenChild?["title"] as? String).flatMap { $0.isEmpty ? nil : $0 } ?? (viewObj["title"] as? String) ?? "Spaces")),
      "url": (viewObj["url"] as? String) ?? (entry.webView.url?.absoluteString ?? "https://muse.ai/"),
      "tabs": (viewObj["tabs"] as? [[String: Any]]) ?? [],
      "items": (viewObj["items"] as? [[String: Any]]) ?? [],
      "actions": (viewObj["actions"] as? [[String: Any]]) ?? [],
      "summaryText": finalSummary,
      "spaceHtml": finalHtml,
      "spaceCss": finalCss,
      "spaceLinks": finalLinks,
      "spaceBaseUrl": finalBaseUrl,
      "spaceHtmlClass": finalHtmlClass,
      "spaceHtmlTheme": finalHtmlTheme,
      "spaceHtmlStyle": finalHtmlStyle,
      "spaceIsFullDoc": useSrcdoc,
      "visibleTextLen": finalVisTextLen,
      "spaceBg": finalBg,
      "spaceColor": finalColor,
      "spaceSource": useChild ? "child_iframe" : (useSrcdoc ? "srcdoc_iframe" : ((htmlObj["sourceKind"] as? String) ?? "main")),
      "hasIframe": ((htmlObj["iframeCount"] as? Int) ?? 0) > 0 || ((viewObj["hasIframe"] as? Bool) ?? false),
      "hasCrossOriginIframe": (viewObj["hasCrossOriginIframe"] as? Bool) ?? false,
      "hasComposer": (chatObj["hasComposer"] as? Bool) ?? false,
      "isGenerating": (chatObj["isGenerating"] as? Bool) ?? false,
      "messages": (chatObj["messages"] as? [[String: Any]]) ?? [],
      "diag": [
        "iframeCount": (htmlObj["iframeCount"] as? Int) ?? 0,
        "childFrames": childSpaceFrames[accId]?.count ?? 0,
        "hasSrcdoc": useSrcdoc,
        "mainIsChatLike": mainIsChatLike,
        "source": useChild ? "child_iframe" : (useSrcdoc ? "srcdoc_iframe" : ((htmlObj["sourceKind"] as? String) ?? "main")),
      ],
    ]
    if let cropDict {
      payload["cropRect"] = cropDict
    }
    if wantSnapshot || finalHtml.count < 80 {
      if let snap = await captureSpaceSnapshot(entry.webView, cropRectDict: cropDict) {
        payload["snapshotDataUrl"] = snap.dataUrl
        payload["cropRect"] = snap.crop
      }
    }
    return payload
  }

  private func captureSpaceSnapshot(_ webView: WKWebView, cropRectDict: [String: Any]?) async -> (dataUrl: String, crop: [String: Double])? {
    let bounds = webView.bounds
    guard bounds.width >= 100, bounds.height >= 100 else { return nil }
    var cx: CGFloat = 0
    var cy: CGFloat = 0
    var cw: CGFloat = bounds.width
    var ch: CGFloat = bounds.height
    if let dict = cropRectDict {
      let rx = CGFloat((dict["x"] as? NSNumber)?.doubleValue ?? 0)
      let ry = CGFloat((dict["y"] as? NSNumber)?.doubleValue ?? 0)
      let rw = CGFloat((dict["w"] as? NSNumber)?.doubleValue ?? Double(bounds.width))
      let rh = CGFloat((dict["h"] as? NSNumber)?.doubleValue ?? Double(bounds.height))
      if rw >= 160 && rh >= 140 {
        cx = max(0, min(bounds.width - 120, rx))
        cy = max(0, min(bounds.height - 120, ry))
        cw = max(120, min(bounds.width - cx, rw))
        ch = max(120, min(bounds.height - cy, rh))
      }
    }

    let makeSnap = { (targetWidth: Int, quality: CGFloat) async -> Data? in
      let cfg = WKSnapshotConfiguration()
      cfg.rect = CGRect(x: cx, y: cy, width: cw, height: ch)
      cfg.snapshotWidth = NSNumber(value: targetWidth)
      cfg.afterScreenUpdates = true
      guard let img = try? await webView.takeSnapshot(configuration: cfg),
            let cgImg = img.cgImage(forProposedRect: nil, context: nil, hints: nil) else {
        return nil
      }
      let rep = NSBitmapImageRep(cgImage: cgImg)
      return rep.representation(using: .jpeg, properties: [.compressionFactor: quality])
    }

    webView.isHidden = false
    webView.needsLayout = true
    webView.needsDisplay = true
    webView.layoutSubtreeIfNeeded()
    _ = try? await webView.evaluateJavaScript(MuseScripts.foregroundResumeReflowJs)
    try? await Task.sleep(nanoseconds: 140_000_000)

    let idealW = Int(min(max(cw, 380), 760))
    var jpegData = await makeSnap(idealW, 0.72)
    // Detect near-blank white snapshot (< 10KB for a full pane) and retry once after reflow
    if let d = jpegData, d.count < 10_000, cw >= 320, ch >= 320 {
      _ = try? await webView.evaluateJavaScript(MuseScripts.foregroundResumeReflowJs)
      try? await Task.sleep(nanoseconds: 720_000_000)
      if let retried = await makeSnap(idealW, 0.72), retried.count > d.count {
        jpegData = retried
      }
    }
    if let d = jpegData, d.count > 145_000 {
      if let smaller = await makeSnap(min(idealW, 640), 0.54) { jpegData = smaller }
    }
    if let d = jpegData, d.count > 195_000 {
      if let smaller = await makeSnap(min(idealW, 520), 0.44) { jpegData = smaller }
    }
    guard let finalData = jpegData, !finalData.isEmpty else { return nil }
    let b64 = finalData.base64EncodedString()
    return ("data:image/jpeg;base64,\(b64)", ["x": Double(cx), "y": Double(cy), "w": Double(cw), "h": Double(ch)])
  }

  private func dispatchNativeWebViewClick(_ webView: WKWebView, vx: Double, vy: Double) {
    guard let win = webView.window else { return }
    let localY = webView.isFlipped ? CGFloat(vy) : (webView.bounds.height - CGFloat(vy))
    let localPt = NSPoint(x: CGFloat(vx), y: localY)
    let winPt = webView.convert(localPt, to: nil)
    let ts = ProcessInfo.processInfo.systemUptime
    if let down = NSEvent.mouseEvent(
      with: .leftMouseDown,
      location: winPt,
      modifierFlags: [],
      timestamp: ts,
      windowNumber: win.windowNumber,
      context: nil,
      eventNumber: 0,
      clickCount: 1,
      pressure: 1.0
    ) {
      webView.mouseDown(with: down)
    }
    if let up = NSEvent.mouseEvent(
      with: .leftMouseUp,
      location: winPt,
      modifierFlags: [],
      timestamp: ts + 0.03,
      windowNumber: win.windowNumber,
      context: nil,
      eventNumber: 0,
      clickCount: 1,
      pressure: 0.0
    ) {
      webView.mouseUp(with: up)
    }
  }

  private func dispatchNativeWebViewScroll(_ webView: WKWebView, vx: Double, vy: Double, deltaY: Double) {
    guard let win = webView.window else { return }
    // Convert DOM deltaY (positive = scroll down) into macOS wheel delta (negative = scroll down)
    let wheelPixels = Int32(max(-600, min(600, -deltaY)))
    guard let cg = CGEvent(scrollWheelEvent2Source: nil, units: .pixel, wheelCount: 1, wheel1: wheelPixels, wheel2: 0, wheel3: 0) else { return }
    let localY = webView.isFlipped ? CGFloat(vy) : (webView.bounds.height - CGFloat(vy))
    let winPt = webView.convert(NSPoint(x: CGFloat(vx), y: localY), to: nil)
    let screenPt = win.convertPoint(toScreen: winPt)
    if let mainH = NSScreen.screens.first?.frame.height {
      cg.location = CGPoint(x: screenPt.x, y: mainH - screenPt.y)
    }
    if let ev = NSEvent(cgEvent: cg) {
      webView.scrollWheel(with: ev)
    }
  }

  private func ensureMobileMirrorView(_ accId: String) async throws -> MobileMirrorView {
    guard let acc = store.accounts.first(where: { $0.id == accId }) else {
      throw AppError("Account not found")
    }
    let mirrorW: CGFloat = 390
    let mirrorH: CGFloat = 680
    if mobileMirrorWindow == nil {
      let win = NSWindow(
        contentRect: NSRect(x: 0, y: 0, width: mirrorW, height: mirrorH),
        styleMask: [.borderless],
        backing: .buffered,
        defer: false
      )
      win.isOpaque = false
      win.backgroundColor = .white
      win.alphaValue = 0.01
      win.ignoresMouseEvents = true
      win.isExcludedFromWindowsMenu = true
      win.hasShadow = false
      win.collectionBehavior = [.canJoinAllSpaces, .ignoresCycle, .stationary]
      let cv = NSView(frame: NSRect(x: 0, y: 0, width: mirrorW, height: mirrorH))
      cv.wantsLayer = true
      win.contentView = cv
      win.orderBack(nil)
      mobileMirrorWindow = win
      mobileMirrorContainer = cv
    }

    let entry: MobileMirrorView
    if let existing = mobileMirrorPool[accId] {
      existing.lastUsedMs = nowMs()
      entry = existing
    } else {
      if mobileMirrorPool.count >= 3,
         let victim = mobileMirrorPool.values.filter({ $0.accountId != accId }).min(by: { $0.lastUsedMs < $1.lastUsedMs }) {
        victim.webView.stopLoading()
        victim.webView.removeFromSuperview()
        mobileMirrorPool.removeValue(forKey: victim.accountId)
      }
      entry = MobileMirrorView(accountId: accId, account: acc, frame: NSRect(x: 0, y: 0, width: mirrorW, height: mirrorH))
      mobileMirrorPool[accId] = entry
      mobileMirrorContainer?.addSubview(entry.webView)
    }

    activeMobileMirrorAccountId = accId
    for (id, mv) in mobileMirrorPool {
      mv.webView.isHidden = (id != accId)
    }
    mobileMirrorWindow?.orderBack(nil)

    if !entry.ready {
      for _ in 0..<24 where !entry.ready {
        try? await Task.sleep(nanoseconds: 220_000_000)
      }
      try? await Task.sleep(nanoseconds: 350_000_000)
    }
    return entry
  }

  private func fastFrameHash(_ data: Data) -> String {
    var h: UInt64 = 14695981039346656037
    let step = max(1, data.count / 512)
    var i = 0
    data.withUnsafeBytes { raw in
      guard let ptr = raw.bindMemory(to: UInt8.self).baseAddress else { return }
      while i < data.count {
        h ^= UInt64(ptr[i])
        h &*= 1099511628211
        i += step
      }
    }
    h ^= UInt64(data.count)
    h &*= 1099511628211
    return String(h, radix: 16)
  }

  private func captureMobileMirrorFrame(_ webView: WKWebView) async -> (dataUrl: String, hash: String)? {
    let bounds = webView.bounds
    guard bounds.width >= 100, bounds.height >= 100 else { return nil }
    webView.isHidden = false
    webView.needsLayout = true
    webView.needsDisplay = true
    webView.layoutSubtreeIfNeeded()

    let cfg = WKSnapshotConfiguration()
    cfg.rect = bounds
    cfg.snapshotWidth = NSNumber(value: 520)
    // afterScreenUpdates = false prevents WebKit from stalling for seconds on occluded/orderBack windows!
    cfg.afterScreenUpdates = false
    guard let img = try? await webView.takeSnapshot(configuration: cfg),
          let cgImg = img.cgImage(forProposedRect: nil, context: nil, hints: nil) else {
      return nil
    }
    let rep = NSBitmapImageRep(cgImage: cgImg)
    var jpegData = rep.representation(using: .jpeg, properties: [.compressionFactor: 0.58])
    if let d = jpegData, d.count > 85_000 {
      if let smaller = rep.representation(using: .jpeg, properties: [.compressionFactor: 0.42]) {
        jpegData = smaller
      }
    }
    if let d = jpegData, d.count > 130_000 {
      if let smaller = rep.representation(using: .jpeg, properties: [.compressionFactor: 0.32]) {
        jpegData = smaller
      }
    }
    guard let finalData = jpegData, !finalData.isEmpty else { return nil }
    let hash = fastFrameHash(finalData)
    return ("data:image/jpeg;base64,\(finalData.base64EncodedString())", hash)
  }

  private final class RelayMediaChunkedFetch: NSObject, URLSessionDataDelegate, @unchecked Sendable {
    private let maxBytes: Int
    private let lock = NSLock()
    private var continuation: CheckedContinuation<(Data, HTTPURLResponse)?, Never>?
    private var response: HTTPURLResponse?
    private var buffer = Data()
    private var aborted = false
    private var session: URLSession?

    init(maxBytes: Int) {
      self.maxBytes = maxBytes
    }

    private func finish(_ result: (Data, HTTPURLResponse)?) {
      lock.lock()
      let cont = continuation
      continuation = nil
      let sess = session
      session = nil
      lock.unlock()
      sess?.finishTasksAndInvalidate()
      cont?.resume(returning: result)
    }

    func fetch(_ request: URLRequest) async -> (Data, HTTPURLResponse)? {
      await withCheckedContinuation { cont in
        let cfg = URLSessionConfiguration.ephemeral
        cfg.httpShouldSetCookies = false
        cfg.httpCookieAcceptPolicy = .never
        cfg.timeoutIntervalForRequest = 2.5
        cfg.timeoutIntervalForResource = 5.0
        let sess = URLSession(configuration: cfg, delegate: self, delegateQueue: nil)
        lock.lock()
        self.continuation = cont
        self.session = sess
        lock.unlock()
        sess.dataTask(with: request).resume()
      }
    }

    func urlSession(
      _ session: URLSession,
      task: URLSessionTask,
      willPerformHTTPRedirection response: HTTPURLResponse,
      newRequest request: URLRequest,
      completionHandler: @escaping (URLRequest?) -> Void
    ) {
      // Block redirects so SSRF and cross-host Cookie forwarding cannot happen via 3xx
      completionHandler(nil)
    }

    func urlSession(
      _ session: URLSession,
      dataTask: URLSessionDataTask,
      didReceive response: URLResponse,
      completionHandler: @escaping (URLSession.ResponseDisposition) -> Void
    ) {
      guard let http = response as? HTTPURLResponse,
            (200...299).contains(http.statusCode),
            http.expectedContentLength <= Int64(maxBytes) else {
        lock.lock()
        aborted = true
        lock.unlock()
        completionHandler(.cancel)
        return
      }
      lock.lock()
      self.response = http
      if http.expectedContentLength > 0 {
        buffer.reserveCapacity(min(256 * 1024, Int(http.expectedContentLength)))
      }
      lock.unlock()
      completionHandler(.allow)
    }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
      lock.lock()
      if aborted || buffer.count + data.count > maxBytes {
        aborted = true
        lock.unlock()
        dataTask.cancel()
        return
      }
      buffer.append(data)
      lock.unlock()
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
      lock.lock()
      let ok = error == nil && !aborted && !buffer.isEmpty
      let http = response
      let data = ok ? buffer : Data()
      lock.unlock()
      if ok, let http {
        finish((data, http))
      } else {
        finish(nil)
      }
    }
  }

  private nonisolated static func fetchRelayMediaOffMainActor(request: URLRequest, maxBytes: Int) async -> (Data, HTTPURLResponse)? {
    let fetcher = RelayMediaChunkedFetch(maxBytes: maxBytes)
    return await fetcher.fetch(request)
  }

  private static func isPrivateOrReservedIpLiteral(_ rawHost: String) -> Bool {
    let host = rawHost.trimmingCharacters(in: CharacterSet(charactersIn: "[]"))
    var ipv4 = in_addr()
    if inet_pton(AF_INET, host, &ipv4) == 1 {
      let ip = UInt32(bigEndian: ipv4.s_addr)
      let o1 = (ip >> 24) & 0xff
      let o2 = (ip >> 16) & 0xff
      if o1 == 0 || o1 == 10 || o1 == 127 || o1 >= 224 { return true }
      if o1 == 169 && o2 == 254 { return true }
      if o1 == 172 && (o2 >= 16 && o2 <= 31) { return true }
      if o1 == 192 && o2 == 168 { return true }
      if o1 == 100 && (o2 >= 64 && o2 <= 127) { return true }
      return false
    }
    var ipv6 = in6_addr()
    if inet_pton(AF_INET6, host, &ipv6) == 1 {
      let bytes: [UInt8] = withUnsafeBytes(of: &ipv6) { Array($0) }
      let isAllZero = bytes.allSatisfy { $0 == 0 }
      let isLoopback = bytes.prefix(15).allSatisfy { $0 == 0 } && bytes[15] == 1
      let isUniqueLocal = (bytes[0] & 0xfe) == 0xfc // fc00::/7
      let isLinkLocal = bytes[0] == 0xfe && (bytes[1] & 0xc0) == 0x80 // fe80::/10
      let isMulticast = bytes[0] == 0xff
      let isV4Mapped = bytes.prefix(10).allSatisfy { $0 == 0 } && bytes[10] == 0xff && bytes[11] == 0xff
      if isAllZero || isLoopback || isUniqueLocal || isLinkLocal || isMulticast || isV4Mapped {
        return true
      }
      return false
    }
    return false
  }

  private static func isSafeRelayImageUrl(_ raw: String) -> URL? {
    guard raw.hasPrefix("https://"), let url = URL(string: raw), let host = url.host?.lowercased(), !host.isEmpty else {
      return nil
    }
    if host == "localhost" || host.hasSuffix(".localhost") || host.hasSuffix(".local") || isPrivateOrReservedIpLiteral(host) {
      return nil
    }
    return url
  }

  private func fetchRelayImageAsDataUrl(_ rawUrl: String, entry: WarmMuseView) async -> String? {
    if let cached = relayMediaDataUrlCache[rawUrl] {
      return cached
    }
    guard let url = Self.isSafeRelayImageUrl(rawUrl) else { return nil }
    var req = URLRequest(url: url, timeoutInterval: 2.5)
    req.setValue("https://muse.ai/", forHTTPHeaderField: "Referer")
    let hostLower = url.host?.lowercased() ?? ""
    if hostLower == "muse.ai" || hostLower.hasSuffix(".muse.ai") {
      let cookies = await entry.webView.configuration.websiteDataStore.httpCookieStore.allCookies()
      let matching = cookies.filter { c in
        let d = c.domain.lowercased().trimmingCharacters(in: CharacterSet(charactersIn: "."))
        return !d.isEmpty && (hostLower == d || hostLower.hasSuffix("." + d))
      }
      if !matching.isEmpty {
        let header = matching.map { "\($0.name)=\($0.value)" }.joined(separator: "; ")
        req.setValue(header, forHTTPHeaderField: "Cookie")
      }
    }
    guard let (data, http) = await Self.fetchRelayMediaOffMainActor(request: req, maxBytes: 4 * 1024 * 1024) else {
      return nil
    }
    let mime = (http.value(forHTTPHeaderField: "Content-Type") ?? "").lowercased()
    var outData: Data? = nil
    var outMime = "image/jpeg"
    if data.count <= 160_000 && (mime.hasPrefix("image/jpeg") || mime.hasPrefix("image/png") || mime.hasPrefix("image/webp") || mime.hasPrefix("image/gif")) {
      outData = data
      outMime = mime.components(separatedBy: ";").first?.trimmingCharacters(in: .whitespaces) ?? "image/jpeg"
    } else if let nsImg = NSImage(data: data) {
      let orig = nsImg.size
      if orig.width > 0 && orig.height > 0 {
        let maxSide: CGFloat = 720
        let scale = min(1.0, maxSide / max(orig.width, orig.height))
        let targetW = max(1, Int(round(orig.width * scale)))
        let targetH = max(1, Int(round(orig.height * scale)))
        if let rep = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: targetW, pixelsHigh: targetH, bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0) {
          NSGraphicsContext.saveGraphicsState()
          NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
          nsImg.draw(in: NSRect(x: 0, y: 0, width: targetW, height: targetH))
          NSGraphicsContext.restoreGraphicsState()
          if let jpg = rep.representation(using: .jpeg, properties: [.compressionFactor: 0.78]), jpg.count <= 190_000 {
            outData = jpg
            outMime = "image/jpeg"
          }
        }
      }
    }
    guard let finalBytes = outData else { return nil }
    let dataUrl = "data:\(outMime);base64,\(finalBytes.base64EncodedString())"
    if relayMediaDataUrlCache.count >= 60 {
      relayMediaDataUrlCache.removeAll()
    }
    relayMediaDataUrlCache[rawUrl] = dataUrl
    return dataUrl
  }

  private func inlineRelayMediaImages(_ obj: [String: Any], entry: WarmMuseView) async -> [String: Any] {
    guard var msgs = obj["messages"] as? [[String: Any]], !msgs.isEmpty else { return obj }
    var fetchedCount = 0
    let startIdx = max(0, msgs.count - 12)
    for i in stride(from: msgs.count - 1, through: startIdx, by: -1) {
      if var imgs = msgs[i]["images"] as? [String] {
        var changed = false
        for j in 0..<imgs.count {
          let u = imgs[j]
          if u.hasPrefix("https://") {
            if let cached = relayMediaDataUrlCache[u] {
              imgs[j] = cached
              changed = true
            } else if fetchedCount < 6 {
              fetchedCount += 1
              if let inlined = await fetchRelayImageAsDataUrl(u, entry: entry) {
                imgs[j] = inlined
                changed = true
              }
            }
          }
        }
        if changed { msgs[i]["images"] = imgs }
      }
      if var vids = msgs[i]["videos"] as? [[String: Any]] {
        var changed = false
        for j in 0..<vids.count {
          if let poster = vids[j]["poster"] as? String, poster.hasPrefix("https://") {
            if let cached = relayMediaDataUrlCache[poster] {
              vids[j]["poster"] = cached
              changed = true
            } else if fetchedCount < 6 {
              fetchedCount += 1
              if let inlined = await fetchRelayImageAsDataUrl(poster, entry: entry) {
                vids[j]["poster"] = inlined
                changed = true
              }
            }
          }
        }
        if changed { msgs[i]["videos"] = vids }
      }
    }
    var next = obj
    next["messages"] = msgs
    return next
  }

  private func readChatWithHydrationRetry(_ entry: WarmMuseView, maxAttempts: Int = 6) async -> [String: Any] {
    var lastObj: [String: Any] = [:]
    let tries = max(1, maxAttempts)
    for attempt in 0..<tries {
      let raw = (try? await entry.webView.evaluateJavaScript(MuseScripts.relayReadChatJs)) as? String ?? "{}"
      let obj = (try? JSONSerialization.jsonObject(with: Data(raw.utf8)) as? [String: Any]) ?? [:]
      lastObj = obj
      let msgs = (obj["messages"] as? [[String: Any]]) ?? []
      let hasComposer = (obj["hasComposer"] as? Bool) ?? false
      let bodyLen = (obj["bodyLen"] as? Int) ?? 0
      if !msgs.isEmpty { break }
      // If composer is ready and page body has settled after 1 extra pass, accept empty conversation
      if hasComposer && bodyLen >= 80 && attempt >= 2 { break }
      if attempt < tries - 1 {
        try? await Task.sleep(nanoseconds: 450_000_000)
      }
    }
    return await inlineRelayMediaImages(lastObj, entry: entry)
  }

  // MARK: - Mobile Relay Transfer & Skills

  /// Validates and starts a mobile-initiated chat Transfer as a background
  /// job, returning immediately with the job payload. The phone polls
  /// relay.transferStatus for stage/final updates, because the desktop
  /// flow (export generation, download, import) runs far longer than one
  /// RPC timeout. The shared transferInProgress guard is claimed here,
  /// synchronously, so desktop Transfer/Skills cannot interleave.
  private func startRelayTransfer(params: [String: Any]) -> (ok: Bool, data: Any?, error: String?) {
    let sourceId = ((params["sourceAccountId"] as? String) ?? "")
      .trimmingCharacters(in: .whitespacesAndNewlines)
    let targetId = ((params["targetAccountId"] as? String) ?? "")
      .trimmingCharacters(in: .whitespacesAndNewlines)
    guard !sourceId.isEmpty, let source = store.accounts.first(where: { $0.id == sourceId }) else {
      return (false, nil, "Transfer failed: the source account was not found on your computer. Nothing was switched.")
    }
    guard !targetId.isEmpty, let target = store.accounts.first(where: { $0.id == targetId }) else {
      return (false, nil, "Transfer failed: the target account was not found on your computer. Nothing was switched.")
    }
    guard target.id != source.id else {
      return (false, nil, "Transfer failed: choose a different account to transfer this chat to. Nothing was switched.")
    }
    guard source.authState != "logged_out" else {
      return (false, nil, "Transfer failed: account “\(source.alias)” is signed out on your computer. Sign in to it first; nothing was switched.")
    }
    guard target.authState != "logged_out" else {
      return (false, nil, "Transfer failed: target account “\(target.alias)” is signed out on your computer. Sign in to it first; nothing was switched.")
    }
    guard !transferInProgress else {
      return (false, nil, "A chat transfer is already in progress on your computer; wait for it to finish before starting another.")
    }
    guard !skillAttachInProgress else {
      return (false, nil, "Skills are being attached to a chat on your computer; wait for that to finish before starting a transfer.")
    }
    transferInProgress = true
    beginTransferJob(sourceId: source.id, targetId: target.id, targetAlias: target.alias)
    let payload = transferJobPayload()
    Task { @MainActor [weak self] in
      await self?.runRelayTransfer(sourceId: source.id, targetId: target.id)
    }
    return (true, payload, nil)
  }

  /// Background body of a relay Transfer: bring the source account to the
  /// desktop foreground first (the desktop flow operates on the active
  /// account's current chat, which is the chat the phone is showing), then
  /// run the exact desktop transfer flow with the guard already claimed.
  private func runRelayTransfer(sourceId: String, targetId: String) async {
    do {
      let sourceAlias = store.accounts.first(where: { $0.id == sourceId })?.alias ?? "the source account"
      if activeAccountId != sourceId || warmPool[sourceId] == nil {
        _ = try await selectAccount(sourceId)
      }
      transferStage("Transfer: preparing “\(sourceAlias)” on your computer…")
      // Give a cold/woken view a bounded chance to finish loading before
      // the export prompt is injected; the desktop flow's own retries and
      // errors take over after that.
      var waitedMs = 0
      while waitedMs < 10_000,
            let entry = warmPool[sourceId],
            !entry.ready || entry.webView.isLoading {
        try? await Task.sleep(nanoseconds: 250_000_000)
        waitedMs += 250
      }
      guard activeAccountId == sourceId, warmPool[sourceId] != nil else {
        throw AppError("Transfer failed: the source account view could not be opened on your computer. Nothing was switched.")
      }
      _ = try await transferChatToAccount(targetId, preclaimed: true)
    } catch {
      // transferChatToAccount releases the guard via its defer and records
      // failures via transferFailure; preparation failures land here with
      // the guard still claimed and the job still running. This catch runs
      // on the main actor with no suspension since the throw, so clearing
      // the guard here cannot race a newer transfer.
      let message = error.localizedDescription
      if transferJob?.status == "running" {
        finishTransferJob(status: "failed", message: message)
        notice = message
        emitSnapshot()
      }
      transferInProgress = false
    }
  }

  /// Skill Library summary for the phone picker. Content is deliberately
  /// not sent: attaching happens on the desktop, which already has it.
  private func relaySkillSummary(_ sk: SkillRecord) -> [String: Any] {
    [
      "id": sk.id,
      "name": sk.name,
      "slug": sk.slug,
      "description": sk.description,
      "category": sk.category,
      "enabled": sk.enabled,
      "scope": sk.scope,
    ]
  }

  private func relaySkillsPayload() -> [String: Any] {
    ["skills": store.skills.map { relaySkillSummary($0) }]
  }

  /// Imports one skill file picked on the phone into the desktop Skill
  /// Library, using the same parser and slug-upsert as the desktop
  /// "Import SKILL.md" action, then returns the refreshed library.
  private func importRelaySkill(params: [String: Any]) async throws -> [String: Any] {
    let filename = ((params["filename"] as? String) ?? "")
      .trimmingCharacters(in: .whitespacesAndNewlines)
    let content = (params["content"] as? String) ?? ""
    let lower = filename.lowercased()
    guard lower.hasSuffix(".md") || lower.hasSuffix(".markdown") || lower.hasSuffix(".txt") else {
      throw AppError("Choose a SKILL.md (or .md / .markdown / .txt) skill file to import.")
    }
    guard !content.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
      throw AppError("That skill file is empty.")
    }
    guard content.count <= 256 * 1024 else {
      throw AppError("That skill file is larger than 256 KB; trim it before importing.")
    }
    let stem = (filename as NSString).deletingPathExtension
      .components(separatedBy: CharacterSet(charactersIn: "/\\")).last ?? ""
    let fallbackName = (stem.isEmpty || stem.lowercased() == "skill") ? "Imported skill" : stem
    let rec = try parseSkillMarkdown(content, fallbackName: fallbackName, sourcePath: nil)
    if let idx = store.skills.firstIndex(where: { $0.slug == rec.slug }) {
      store.skills[idx] = rec
    } else {
      store.skills.insert(rec, at: 0)
    }
    await syncPluginsToAllViews()
    notice = "Imported SKILL.md file from mobile: “\(rec.name)”"
    _ = persistAndEmit()
    var payload = relaySkillsPayload()
    payload["ok"] = true
    payload["imported"] = 1
    payload["skill"] = relaySkillSummary(rec)
    return payload
  }

  /// Attaches library skills to the chat the phone is showing. The desktop
  /// attach flow operates on the active account, so the requested account
  /// is brought to the desktop foreground first when needed.
  private func attachRelaySkills(params: [String: Any]) async throws -> [String: Any] {
    let accountId = ((params["accountId"] as? String) ?? "")
      .trimmingCharacters(in: .whitespacesAndNewlines)
    guard let account = store.accounts.first(where: { $0.id == accountId }) else {
      throw AppError("Account not found on your computer. Refresh and try again.")
    }
    guard account.authState != "logged_out" else {
      throw AppError("Account “\(account.alias)” is signed out on your computer. Sign in to it first, then attach skills.")
    }
    let rawIds = params["skillIds"] as? [Any] ?? []
    var ids: [String] = []
    for raw in rawIds {
      guard let id = raw as? String else { throw AppError("Skill IDs must be strings.") }
      let trimmed = id.trimmingCharacters(in: .whitespacesAndNewlines)
      if !trimmed.isEmpty && !ids.contains(trimmed) { ids.append(trimmed) }
    }
    guard !ids.isEmpty else { throw AppError("Select at least one skill to attach.") }
    guard ids.count <= 8 else {
      throw AppError("Attach at most 8 skills at a time (you selected \(ids.count)).")
    }
    guard !transferInProgress else {
      throw AppError("A chat transfer is in progress on your computer; wait for it to finish before attaching skills.")
    }
    guard !skillAttachInProgress else {
      throw AppError("Skills are already being attached on your computer; wait for that to finish first.")
    }
    if activeAccountId != accountId || warmPool[accountId] == nil {
      _ = try await selectAccount(accountId)
    }
    var waitedMs = 0
    while waitedMs < 10_000,
          let entry = warmPool[accountId],
          !entry.ready || entry.webView.isLoading {
      try? await Task.sleep(nanoseconds: 250_000_000)
      waitedMs += 250
    }
    var result = try await attachSkillsToActiveChat(ids)
    result["accountId"] = accountId
    return result
  }

  private func handleRelayRpc(method: String, params: [String: Any]) async -> (ok: Bool, data: Any?, error: String?) {
    do {
      switch method {
      case "relay.snapshot":
        let accList: [[String: Any]] = store.accounts.map { acc in
          var item: [String: Any] = [
            "id": acc.id,
            "alias": acc.alias,
            "authState": acc.authState,
            "botState": accountBotStates[acc.id] ?? "idle",
            "pinned": acc.pinned,
            "tags": acc.tags,
            "warm": warmPool[acc.id]?.ready ?? false,
          ]
          if let email = acc.email { item["email"] = email }
          if let av = acc.avatarUrl { item["avatarUrl"] = av }
          if let qt = acc.quotaText { item["quotaText"] = qt }
          if let qp = acc.quotaPercent { item["quotaPercent"] = qp }
          if let qd = acc.quotaDetail, let qdObj = try? toJsonObj(qd) { item["quotaDetail"] = qdObj }
          return item
        }
        let grpList: [[String: Any]] = store.groupChats.map { g in
          let members: [[String: Any]] = g.members.map { m in
            ["kind": m.kind, "id": m.id, "name": resolveMemberDisplayName(m)]
          }
          let lastPreview = g.messages.last?.content.trimmingCharacters(in: .whitespacesAndNewlines).prefix(80) ?? ""
          return [
            "id": g.id,
            "name": g.name,
            "workflowMode": g.workflowMode,
            "members": members,
            "messageCount": g.messages.count,
            "lastPreview": String(lastPreview),
          ]
        }
        let qpList: [[String: Any]] = store.quickPrompts.map { qp in
          ["id": qp.id, "label": qp.label, "content": qp.content]
        }
        let hostName = Host.current().localizedName ?? ProcessInfo.processInfo.hostName
        let data: [String: Any] = [
          "hostName": hostName,
          "platform": "darwin",
          "appVersion": currentAppVersion(),
          "activeAccountId": activeAccountId as Any,
          "accounts": accList,
          "groups": grpList,
          "quickPrompts": qpList,
          "ts": nowMs(),
        ]
        return (true, data, nil)

      case "relay.getChat":
        guard let accId = params["accountId"] as? String,
              store.accounts.contains(where: { $0.id == accId }) else {
          return (false, nil, "Account not found")
        }
        let entry = try await prepareAccountViewForRelay(accId)
        let obj = await readChatWithHydrationRetry(entry)
        let data: [String: Any] = [
          "accountId": accId,
          "title": (obj["title"] as? String) ?? "Muse",
          "url": (obj["url"] as? String) ?? (entry.webView.url?.absoluteString ?? "https://muse.ai/"),
          "isGenerating": (obj["isGenerating"] as? Bool) ?? (accountBotStates[accId] == "working"),
          "hasPendingApproval": (obj["hasPendingApproval"] as? Bool) ?? (accountBotStates[accId] == "needs_auth"),
          "approvalDetail": (obj["approvalDetail"] as? String) ?? "",
          "messages": (obj["messages"] as? [[String: Any]]) ?? [],
        ]
        return (true, data, nil)

      case "relay.loadEarlierChat":
        guard let accId = params["accountId"] as? String,
              store.accounts.contains(where: { $0.id == accId }) else {
          return (false, nil, "Account not found")
        }
        let entry = try await prepareAccountViewForRelay(accId)
        _ = try? await entry.webView.evaluateJavaScript(MuseScripts.relayScrollEarlierJs)
        try? await Task.sleep(nanoseconds: 700_000_000)
        let obj = await readChatWithHydrationRetry(entry)
        let data: [String: Any] = [
          "accountId": accId,
          "title": (obj["title"] as? String) ?? "Muse",
          "url": (obj["url"] as? String) ?? (entry.webView.url?.absoluteString ?? "https://muse.ai/"),
          "isGenerating": (obj["isGenerating"] as? Bool) ?? (accountBotStates[accId] == "working"),
          "hasPendingApproval": (obj["hasPendingApproval"] as? Bool) ?? (accountBotStates[accId] == "needs_auth"),
          "approvalDetail": (obj["approvalDetail"] as? String) ?? "",
          "messages": (obj["messages"] as? [[String: Any]]) ?? [],
        ]
        return (true, data, nil)

      case "relay.sendChat":
        guard let accId = params["accountId"] as? String,
              store.accounts.contains(where: { $0.id == accId }) else {
          return (false, nil, "Account not found")
        }
        let text = ((params["text"] as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let rawAtts = params["attachments"] != nil ? (try? decodeArg(params["attachments"], as: [GroupChatAttachment].self)) : nil
        let attachments = validateGroupAttachments(rawAtts)
        guard !text.isEmpty || !attachments.isEmpty else { return (false, nil, "Message content must not be empty") }
        let entry = try await prepareAccountViewForRelay(accId)
        let host = entry.webView.url?.host ?? "muse.ai"
        let adapter = resolveAdapterForHost(store.siteAdapterOverrides, host: host)
        let jobId = "relay_\(UUID().uuidString.prefix(8))"
        let promptToSend = text.isEmpty ? "Please view this image." : text
        let sendJs = MuseScripts.buildGroupSendJs(adapter: adapter, jobId: jobId, promptText: promptToSend, attachments: attachments)
        var okSent = false
        var lastErr = "Failed to send; confirm the account is signed in and the page has loaded"
        for attempt in 0..<8 {
          if let raw = (try? await entry.webView.evaluateJavaScript(sendJs)) as? String,
             let obj = try? JSONSerialization.jsonObject(with: Data(raw.utf8)) as? [String: Any] {
            if (obj["ok"] as? Bool) == true {
              okSent = true
              break
            }
            let st = (obj["status"] as? String) ?? ""
            lastErr = (obj["error"] as? String) ?? lastErr
            if st != "no_composer" && st != "retry_soon" { break }
          }
          if attempt < 7 { try? await Task.sleep(nanoseconds: 450_000_000) }
        }
        if !okSent { return (false, nil, lastErr) }
        accountBotStates[accId] = "working"
        emitSnapshot()
        return (true, ["sent": true, "accountId": accId], nil)

      case "relay.newChat":
        guard let accId = params["accountId"] as? String,
              store.accounts.contains(where: { $0.id == accId }) else {
          return (false, nil, "Account not found")
        }
        let entry = try await prepareAccountViewForRelay(accId)
        entry.webView.load(URLRequest(url: URL(string: "https://muse.ai/")!))
        return (true, ["ok": true], nil)

      case "relay.listThreads":
        guard let accId = params["accountId"] as? String,
              store.accounts.contains(where: { $0.id == accId }) else {
          return (false, nil, "Account not found")
        }
        let entry = try await prepareAccountViewForRelay(accId)
        var raw = (try? await entry.webView.evaluateJavaScript(MuseScripts.relayListThreadsJs)) as? String ?? "{}"
        var obj = (try? JSONSerialization.jsonObject(with: Data(raw.utf8)) as? [String: Any]) ?? [:]
        var threads = (obj["threads"] as? [[String: Any]]) ?? []
        if threads.isEmpty || (threads.count == 1 && ((threads.first?["isSideChat"] as? Bool) != true)) {
          let openRaw = (try? await entry.webView.evaluateJavaScript(MuseScripts.relayOpenSideChatsJs)) as? String ?? "{}"
          let openObj = (try? JSONSerialization.jsonObject(with: Data(openRaw.utf8)) as? [String: Any]) ?? [:]
          if (openObj["clicked"] as? Bool) == true {
            try? await Task.sleep(nanoseconds: 550_000_000)
            raw = (try? await entry.webView.evaluateJavaScript(MuseScripts.relayListThreadsJs)) as? String ?? "{}"
            obj = (try? JSONSerialization.jsonObject(with: Data(raw.utf8)) as? [String: Any]) ?? [:]
            threads = (obj["threads"] as? [[String: Any]]) ?? []
            if threads.isEmpty {
              try? await Task.sleep(nanoseconds: 500_000_000)
              raw = (try? await entry.webView.evaluateJavaScript(MuseScripts.relayListThreadsJs)) as? String ?? "{}"
              obj = (try? JSONSerialization.jsonObject(with: Data(raw.utf8)) as? [String: Any]) ?? [:]
              threads = (obj["threads"] as? [[String: Any]]) ?? []
            }
          }
        }
        return (true, [
          "accountId": accId,
          "url": (obj["url"] as? String) ?? (entry.webView.url?.absoluteString ?? "https://muse.ai/"),
          "title": (obj["title"] as? String) ?? "Muse",
          "threads": threads,
          "sideChats": (obj["sideChats"] as? [[String: Any]]) ?? [],
          "spaces": (obj["spaces"] as? [[String: Any]]) ?? [],
          "navTabs": (obj["navTabs"] as? [[String: Any]]) ?? [],
          "newSideChatLabel": (obj["newSideChatLabel"] as? String) ?? "",
          "newSpaceLabel": (obj["newSpaceLabel"] as? String) ?? "",
        ], nil)

      case "relay.listSpaces":
        guard let accId = params["accountId"] as? String,
              store.accounts.contains(where: { $0.id == accId }) else {
          return (false, nil, "Account not found")
        }
        let entry = try await prepareAccountViewForRelay(accId)
        var raw = (try? await entry.webView.evaluateJavaScript(MuseScripts.relayListThreadsJs)) as? String ?? "{}"
        var obj = (try? JSONSerialization.jsonObject(with: Data(raw.utf8)) as? [String: Any]) ?? [:]
        var spaces = (obj["spaces"] as? [[String: Any]]) ?? []
        if spaces.isEmpty {
          let openSpRaw = (try? await entry.webView.evaluateJavaScript(MuseScripts.relayOpenSpacesJs)) as? String ?? "{}"
          let openSpObj = (try? JSONSerialization.jsonObject(with: Data(openSpRaw.utf8)) as? [String: Any]) ?? [:]
          if (openSpObj["clicked"] as? Bool) == true {
            try? await Task.sleep(nanoseconds: 550_000_000)
            raw = (try? await entry.webView.evaluateJavaScript(MuseScripts.relayListThreadsJs)) as? String ?? "{}"
            obj = (try? JSONSerialization.jsonObject(with: Data(raw.utf8)) as? [String: Any]) ?? [:]
            spaces = (obj["spaces"] as? [[String: Any]]) ?? []
          }
        }
        if spaces.isEmpty {
          let openSideRaw = (try? await entry.webView.evaluateJavaScript(MuseScripts.relayOpenSideChatsJs)) as? String ?? "{}"
          let openSideObj = (try? JSONSerialization.jsonObject(with: Data(openSideRaw.utf8)) as? [String: Any]) ?? [:]
          if (openSideObj["clicked"] as? Bool) == true {
            try? await Task.sleep(nanoseconds: 550_000_000)
            raw = (try? await entry.webView.evaluateJavaScript(MuseScripts.relayListThreadsJs)) as? String ?? "{}"
            obj = (try? JSONSerialization.jsonObject(with: Data(raw.utf8)) as? [String: Any]) ?? [:]
            spaces = (obj["spaces"] as? [[String: Any]]) ?? []
          }
        }
        let viewRaw = (try? await entry.webView.evaluateJavaScript(MuseScripts.relayReadSectionViewJs)) as? String ?? "{}"
        let viewObj = (try? JSONSerialization.jsonObject(with: Data(viewRaw.utf8)) as? [String: Any]) ?? [:]
        return (true, [
          "accountId": accId,
          "title": (obj["title"] as? String) ?? "Spaces",
          "url": (obj["url"] as? String) ?? (entry.webView.url?.absoluteString ?? "https://muse.ai/"),
          "spaces": spaces,
          "items": (viewObj["items"] as? [[String: Any]]) ?? [],
          "actions": (viewObj["actions"] as? [[String: Any]]) ?? [],
          "navTabs": (obj["navTabs"] as? [[String: Any]]) ?? (viewObj["navTabs"] as? [[String: Any]]) ?? [],
          "newSpaceLabel": (obj["newSpaceLabel"] as? String) ?? "",
          "summaryText": (viewObj["summaryText"] as? String) ?? "",
          "hasIframe": (viewObj["hasIframe"] as? Bool) ?? false,
        ], nil)

      case "relay.openSpace":
        guard let accId = params["accountId"] as? String,
              store.accounts.contains(where: { $0.id == accId }) else {
          return (false, nil, "Account not found")
        }
        let href = (params["href"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines)
        let label = (params["label"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines)
        let wantSnap = (params["wantSnapshot"] as? Bool) ?? false
        let entry = try await prepareAccountViewForRelay(accId)
        let hasTarget = (href?.isEmpty == false) || (label?.isEmpty == false)
        let startedAt = nowMs()
        if hasTarget {
          let targetKey = "\(href ?? "")|\(label ?? "")"
          if lastOpenedSpaceKey[accId] != targetKey {
            childSpaceFrames.removeValue(forKey: accId)
            lastOpenedSpaceKey[accId] = targetKey
            _ = try? await entry.webView.evaluateJavaScript("window.__museClearChildSpaces && window.__museClearChildSpaces();")
          }
          let clickJs = MuseScripts.buildRelayClickItemJs(href: href, label: label)
          var raw = (try? await entry.webView.evaluateJavaScript(clickJs)) as? String ?? "{}"
          var res = (try? JSONSerialization.jsonObject(with: Data(raw.utf8)) as? [String: Any]) ?? [:]
          if (res["ok"] as? Bool) != true {
            let openSpRaw = (try? await entry.webView.evaluateJavaScript(MuseScripts.relayOpenSpacesJs)) as? String ?? "{}"
            let openSpObj = (try? JSONSerialization.jsonObject(with: Data(openSpRaw.utf8)) as? [String: Any]) ?? [:]
            if (openSpObj["clicked"] as? Bool) != true {
              _ = try? await entry.webView.evaluateJavaScript(MuseScripts.relayOpenSideChatsJs)
            }
            try? await Task.sleep(nanoseconds: 500_000_000)
            raw = (try? await entry.webView.evaluateJavaScript(clickJs)) as? String ?? "{}"
            res = (try? JSONSerialization.jsonObject(with: Data(raw.utf8)) as? [String: Any]) ?? [:]
          }
          if (res["ok"] as? Bool) != true, let h = href, let u = URL(string: h),
             let host = u.host?.lowercased(), host == "muse.ai" || host.hasSuffix(".muse.ai") {
            entry.webView.load(URLRequest(url: u))
          }
          try? await Task.sleep(nanoseconds: 650_000_000)
        } else {
          try? await Task.sleep(nanoseconds: 200_000_000)
        }
        let payload = await collectSpaceDetailPayload(
          accId: accId,
          entry: entry,
          fallbackTitle: label,
          startedAtMs: startedAt,
          wantSnapshot: wantSnap,
          maxWaitAttempts: hasTarget ? 12 : 4
        )
        return (true, payload, nil)

      case "relay.interactSpace":
        guard let accId = params["accountId"] as? String,
              store.accounts.contains(where: { $0.id == accId }) else {
          return (false, nil, "Account not found")
        }
        let action = ((params["action"] as? String) ?? "refresh").lowercased()
        let wantSnap = (params["wantSnapshot"] as? Bool) ?? (action == "tap" || action == "scroll" || action == "snapshot")
        let entry = try await prepareAccountViewForRelay(accId)
        let cropDict = params["cropRect"] as? [String: Any]
        let cx = (cropDict?["x"] as? NSNumber)?.doubleValue ?? 0
        let cy = (cropDict?["y"] as? NSNumber)?.doubleValue ?? 0
        let cw = (cropDict?["w"] as? NSNumber)?.doubleValue ?? Double(entry.webView.bounds.width)
        let ch = (cropDict?["h"] as? NSNumber)?.doubleValue ?? Double(entry.webView.bounds.height)
        let startedAt = nowMs()

        if action == "clickact" {
          let actId = (params["actId"] as? String) ?? ""
          let actLabel = (params["label"] as? String) ?? ""
          _ = try? await entry.webView.evaluateJavaScript(MuseScripts.buildRelayClickActJs(actId: actId, label: actLabel))
          try? await Task.sleep(nanoseconds: 600_000_000)
        } else if action == "tap" {
          let rx = max(0, min(1, (params["rx"] as? NSNumber)?.doubleValue ?? 0.5))
          let ry = max(0, min(1, (params["ry"] as? NSNumber)?.doubleValue ?? 0.5))
          let vx = cx + rx * cw
          let vy = cy + ry * ch
          let tapRaw = (try? await entry.webView.evaluateJavaScript(MuseScripts.buildRelayTapPointJs(x: vx, y: vy))) as? String ?? "{}"
          let tapObj = (try? JSONSerialization.jsonObject(with: Data(tapRaw.utf8)) as? [String: Any]) ?? [:]
          if (tapObj["hitCrossOriginIframe"] as? Bool) == true {
            dispatchNativeWebViewClick(entry.webView, vx: vx, vy: vy)
          }
          try? await Task.sleep(nanoseconds: 550_000_000)
        } else if action == "scroll" {
          let dy = (params["deltaY"] as? NSNumber)?.doubleValue ?? 420
          let vx = cx + cw * 0.5
          let vy = cy + ch * 0.5
          _ = try? await entry.webView.evaluateJavaScript(MuseScripts.buildRelayScrollSpaceJs(x: vx, y: vy, deltaY: dy))
          try? await Task.sleep(nanoseconds: 350_000_000)
        } else {
          try? await Task.sleep(nanoseconds: 250_000_000)
        }

        let prevTitle = (params["title"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines)
        let payload = await collectSpaceDetailPayload(
          accId: accId,
          entry: entry,
          fallbackTitle: prevTitle,
          startedAtMs: startedAt,
          wantSnapshot: wantSnap,
          maxWaitAttempts: action == "clickact" ? 5 : 3
        )
        return (true, payload, nil)

      case "relay.selectThread":
        guard let accId = params["accountId"] as? String,
              store.accounts.contains(where: { $0.id == accId }) else {
          return (false, nil, "Account not found")
        }
        let href = (params["href"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines)
        let label = (params["label"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines)
        let entry = try await prepareAccountViewForRelay(accId)
        let prevUrl = entry.webView.url?.absoluteString ?? ""
        let clickJs = MuseScripts.buildRelayClickItemJs(href: href, label: label)
        var raw = (try? await entry.webView.evaluateJavaScript(clickJs)) as? String ?? "{}"
        var res = (try? JSONSerialization.jsonObject(with: Data(raw.utf8)) as? [String: Any]) ?? [:]
        if (res["ok"] as? Bool) != true {
          let openRaw = (try? await entry.webView.evaluateJavaScript(MuseScripts.relayOpenSideChatsJs)) as? String ?? "{}"
          let openObj = (try? JSONSerialization.jsonObject(with: Data(openRaw.utf8)) as? [String: Any]) ?? [:]
          if (openObj["clicked"] as? Bool) == true {
            try? await Task.sleep(nanoseconds: 220_000_000)
            raw = (try? await entry.webView.evaluateJavaScript(clickJs)) as? String ?? "{}"
            res = (try? JSONSerialization.jsonObject(with: Data(raw.utf8)) as? [String: Any]) ?? [:]
          }
        }
        if (res["ok"] as? Bool) != true, let h = href, let u = URL(string: h),
           let host = u.host?.lowercased(), host == "muse.ai" || host.hasSuffix(".muse.ai") {
          entry.webView.load(URLRequest(url: u))
        }
        // Adaptive fast settle: return as soon as SPA route changes (~180-300ms instead of fixed 850ms)
        try? await Task.sleep(nanoseconds: 180_000_000)
        for _ in 0..<5 {
          let curUrl = entry.webView.url?.absoluteString ?? ""
          if !curUrl.isEmpty && curUrl != prevUrl { break }
          try? await Task.sleep(nanoseconds: 120_000_000)
        }
        let chatObj = await readChatWithHydrationRetry(entry)
        return (true, [
          "accountId": accId,
          "title": (chatObj["title"] as? String) ?? "Muse",
          "url": (chatObj["url"] as? String) ?? (entry.webView.url?.absoluteString ?? "https://muse.ai/"),
          "isGenerating": (chatObj["isGenerating"] as? Bool) ?? (accountBotStates[accId] == "working"),
          "hasPendingApproval": (chatObj["hasPendingApproval"] as? Bool) ?? (accountBotStates[accId] == "needs_auth"),
          "approvalDetail": (chatObj["approvalDetail"] as? String) ?? "",
          "messages": (chatObj["messages"] as? [[String: Any]]) ?? [],
        ], nil)

      case "relay.navigateSection":
        guard let accId = params["accountId"] as? String,
              store.accounts.contains(where: { $0.id == accId }) else {
          return (false, nil, "Account not found")
        }
        let section = ((params["section"] as? String) ?? "spaces").lowercased()
        let customUrl = (params["url"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines)
        let clickLabel = (params["clickLabel"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines)

        if section == "focusdesktop" {
          activeAccountId = accId
          activeSection = "accounts"
          _ = try await ensureAccountView(accId, foreground: true)
          layoutWebViews()
          emitSnapshot()
          return (true, ["ok": true, "section": section], nil)
        }

        let entry = try await prepareAccountViewForRelay(accId)
        switch section {
        case "reload":
          entry.webView.reload()
          try? await Task.sleep(nanoseconds: 900_000_000)
        case "chat":
          _ = try? await entry.webView.evaluateJavaScript(MuseScripts.relayCloseOverlayJs)
          let curUrl = entry.webView.url?.absoluteString ?? ""
          if curUrl.contains("/spaces") || curUrl.contains("/settings") {
            entry.webView.load(URLRequest(url: URL(string: "https://muse.ai/")!))
            try? await Task.sleep(nanoseconds: 850_000_000)
          }
        case "spaces":
          _ = try? await entry.webView.evaluateJavaScript(MuseScripts.relayCloseOverlayJs)
          let curPath = entry.webView.url?.path ?? ""
          if !curPath.hasPrefix("/spaces") {
            let js = MuseScripts.buildRelayClickItemJs(href: "https://muse.ai/spaces", label: "Spaces")
            _ = try? await entry.webView.evaluateJavaScript(js)
            try? await Task.sleep(nanoseconds: 900_000_000)
          }
        case "settings":
          let openRaw = (try? await entry.webView.evaluateJavaScript(MuseScripts.relayOpenMuseSettingsJs)) as? String ?? "{}"
          let openObj = (try? JSONSerialization.jsonObject(with: Data(openRaw.utf8)) as? [String: Any]) ?? [:]
          if (openObj["needsSecondClick"] as? Bool) == true {
            try? await Task.sleep(nanoseconds: 420_000_000)
            // Match the muse.ai Settings label in English only; on a
            // non-English muse.ai UI this simply does not click (fails safe).
            _ = try? await entry.webView.evaluateJavaScript(MuseScripts.buildRelayClickItemJs(href: nil, label: "Settings"))
          }
          try? await Task.sleep(nanoseconds: 750_000_000)
        case "openitem":
          let js = MuseScripts.buildRelayClickItemJs(href: customUrl, label: clickLabel)
          _ = try? await entry.webView.evaluateJavaScript(js)
          try? await Task.sleep(nanoseconds: 700_000_000)
        default:
          if let uStr = customUrl, let u = URL(string: uStr),
             let host = u.host?.lowercased(), host == "muse.ai" || host.hasSuffix(".muse.ai") {
            entry.webView.load(URLRequest(url: u))
            try? await Task.sleep(nanoseconds: 850_000_000)
          }
        }
        let viewRaw = (try? await entry.webView.evaluateJavaScript(MuseScripts.relayReadSectionViewJs)) as? String ?? "{}"
        let viewObj = (try? JSONSerialization.jsonObject(with: Data(viewRaw.utf8)) as? [String: Any]) ?? [:]
        return (true, [
          "accountId": accId,
          "section": section,
          "isDialog": (viewObj["isDialog"] as? Bool) ?? false,
          "title": (viewObj["title"] as? String) ?? "Muse",
          "url": (viewObj["url"] as? String) ?? (entry.webView.url?.absoluteString ?? "https://muse.ai/"),
          "tabs": (viewObj["tabs"] as? [[String: Any]]) ?? [],
          "items": (viewObj["items"] as? [[String: Any]]) ?? [],
          "actions": (viewObj["actions"] as? [[String: Any]]) ?? [],
          "navTabs": (viewObj["navTabs"] as? [[String: Any]]) ?? [],
          "summaryText": (viewObj["summaryText"] as? String) ?? "",
        ], nil)

      case "relay.clickOption":
        guard let accId = params["accountId"] as? String,
              store.accounts.contains(where: { $0.id == accId }) else {
          return (false, nil, "Account does not exist")
        }
        let label = ((params["label"] as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        guard !label.isEmpty else { return (false, nil, "Missing option label") }
        let entry = try await prepareAccountViewForRelay(accId)
        let js = MuseScripts.buildRelayClickOptionJs(label: label)
        let raw = (try? await entry.webView.evaluateJavaScript(js)) as? String ?? "{}"
        let obj = (try? JSONSerialization.jsonObject(with: Data(raw.utf8)) as? [String: Any]) ?? [:]
        if (obj["clicked"] as? Bool) == true {
          accountBotStates[accId] = "working"
          emitSnapshot()
          return (true, ["clicked": true, "accountId": accId], nil)
        }
        // Fallback: send the option label text directly if button scrolled out
        let host = entry.webView.url?.host ?? "muse.ai"
        let adapter = resolveAdapterForHost(store.siteAdapterOverrides, host: host)
        let jobId = "relay_opt_\(UUID().uuidString.prefix(8))"
        let sendJs = MuseScripts.buildGroupSendJs(adapter: adapter, jobId: jobId, promptText: label, attachments: [])
        let sendRaw = (try? await entry.webView.evaluateJavaScript(sendJs)) as? String ?? "{}"
        let sendObj = (try? JSONSerialization.jsonObject(with: Data(sendRaw.utf8)) as? [String: Any]) ?? [:]
        if (sendObj["ok"] as? Bool) == true {
          accountBotStates[accId] = "working"
          emitSnapshot()
          return (true, ["clicked": false, "sent": true, "accountId": accId], nil)
        }
        return (false, nil, (sendObj["error"] as? String) ?? "Option click failed")

      case "relay.approvePending":
        guard let accId = params["accountId"] as? String,
              store.accounts.contains(where: { $0.id == accId }) else {
          return (false, nil, "Account not found")
        }
        let decision = ((params["decision"] as? String) ?? "allow").lowercased() == "deny" ? "deny" : "allow"
        let entry = try await prepareAccountViewForRelay(accId)
        let js = MuseScripts.buildRelayApprovePendingJs(decision: decision)
        let raw = (try? await entry.webView.evaluateJavaScript(js)) as? String ?? "{}"
        let obj = (try? JSONSerialization.jsonObject(with: Data(raw.utf8)) as? [String: Any]) ?? [:]
        if (obj["approved"] as? Bool) == true {
          accountBotStates[accId] = "working"
          emitSnapshot()
        } else if (obj["denied"] as? Bool) == true {
          accountBotStates[accId] = "idle"
          emitSnapshot()
        }
        return (true, obj, nil)

      case "relay.stopGeneration":
        guard let accId = params["accountId"] as? String,
              store.accounts.contains(where: { $0.id == accId }) else {
          return (false, nil, "Account not found")
        }
        if let entry = warmPool[accId] {
          let host = entry.webView.url?.host ?? "muse.ai"
          let adapter = resolveAdapterForHost(store.siteAdapterOverrides, host: host)
          let stopJs = MuseScripts.buildStopGroupWebViewJs(adapter: adapter)
          _ = try? await entry.webView.evaluateJavaScript(stopJs)
        }
        accountBotStates[accId] = "idle"
        emitSnapshot()
        return (true, ["stopped": true, "accountId": accId], nil)

      case "relay.switchBest":
        let currentId = params["currentAccountId"] as? String
        let handoff = (params["handoff"] as? Bool) ?? false
        let candidates = store.accounts.filter { $0.authState != "logged_out" && (!handoff || $0.id != currentId) }
        let ranked = candidates.sorted { (a: MuseAccountRecord, b: MuseAccountRecord) -> Bool in
          let qa = evaluateAccountQuota(a)
          let qb = evaluateAccountQuota(b)
          if qa.depleted != qb.depleted { return !qa.depleted && qb.depleted }
          if qa.tier != qb.tier { return qa.tier < qb.tier }
          return qa.effectiveUsedPercent < qb.effectiveUsedPercent
        }
        guard let best = ranked.first ?? store.accounts.first else {
          return (false, nil, "No account available")
        }
        if handoff, let srcId = currentId, let srcEntry = warmPool[srcId] {
          let raw = (try? await srcEntry.webView.evaluateJavaScript(MuseScripts.relayReadChatJs)) as? String ?? "{}"
          if let obj = try? JSONSerialization.jsonObject(with: Data(raw.utf8)) as? [String: Any],
             let msgs = obj["messages"] as? [[String: Any]], !msgs.isEmpty {
            let tail = msgs.suffix(6).map { m -> String in
              let role = (m["role"] as? String) == "user" ? "User" : "Muse"
              let txt = String(((m["content"] as? String) ?? "").prefix(600))
              return "[\(role)] \(txt)"
            }.joined(separator: "\n")
            let prompt = "Below is the background of a conversation I was in the middle of on the previous account. Please pick it up directly and continue:\n\n\(tail)\n\nPlease first confirm you understand the context and are ready for the next step."
            let destEntry = try await ensureAccountView(best.id, foreground: false)
            _ = try? await destEntry.webView.evaluateJavaScript(MuseScripts.buildInjectComposerJs(text: prompt, autoSubmit: false))
          }
        } else {
          _ = try? await ensureAccountView(best.id, foreground: false)
        }
        return (true, ["accountId": best.id, "alias": best.alias], nil)

      case "relay.getGroup":
        guard let gid = params["groupId"] as? String,
              let g = store.groupChats.first(where: { $0.id == gid }) else {
          return (false, nil, "Group chat not found")
        }
        let members: [[String: Any]] = g.members.map { ["kind": $0.kind, "id": $0.id, "name": resolveMemberDisplayName($0)] }
        let msgs: [[String: Any]] = g.messages.suffix(80).map { m in
          var item: [String: Any] = [
            "id": m.id,
            "role": m.role,
            "senderName": m.senderName,
            "content": m.content,
            "status": m.status,
            "createdAtMs": m.createdAtMs,
          ]
          if let err = m.error { item["error"] = err }
          return item
        }
        return (true, [
          "id": g.id,
          "name": g.name,
          "workflowMode": g.workflowMode,
          "members": members,
          "messageCount": g.messages.count,
          "lastPreview": "",
          "messages": msgs,
        ], nil)

      case "relay.sendGroup":
        guard let gid = params["groupId"] as? String else { return (false, nil, "Missing groupId") }
        let text = ((params["text"] as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { return (false, nil, "Message must not be empty") }
        _ = try await sendGroupMessage(groupId: gid, content: text, targetMembers: nil, autoChannels: nil)
        return (true, ["ok": true], nil)

      case "relay.mobileMirror":
        guard let accId = params["accountId"] as? String,
              store.accounts.contains(where: { $0.id == accId }) else {
          return (false, nil, "Account not found")
        }
        let action = ((params["action"] as? String) ?? "refresh").lowercased()
        let entry = try await ensureMobileMirrorView(accId)
        let mw = Double(entry.webView.bounds.width)
        let mh = Double(entry.webView.bounds.height)

        switch action {
        case "openspaces":
          if !entry.openedSpacesOnce {
            let clickRes = (try? await entry.webView.evaluateJavaScript(MuseScripts.mobileWebOpenSpacesTabJs)) as? String ?? "{}"
            let obj = (try? JSONSerialization.jsonObject(with: Data(clickRes.utf8)) as? [String: Any]) ?? [:]
            if (obj["ok"] as? Bool) == true {
              entry.openedSpacesOnce = true
              try? await Task.sleep(nanoseconds: 380_000_000)
            } else {
              try? await Task.sleep(nanoseconds: 450_000_000)
              let retryRes = (try? await entry.webView.evaluateJavaScript(MuseScripts.mobileWebOpenSpacesTabJs)) as? String ?? "{}"
              let retryObj = (try? JSONSerialization.jsonObject(with: Data(retryRes.utf8)) as? [String: Any]) ?? [:]
              if (retryObj["ok"] as? Bool) == true {
                entry.openedSpacesOnce = true
                try? await Task.sleep(nanoseconds: 380_000_000)
              }
            }
          }
        case "tap":
          let rx = max(0, min(1, (params["rx"] as? NSNumber)?.doubleValue ?? 0.5))
          let ry = max(0, min(1, (params["ry"] as? NSNumber)?.doubleValue ?? 0.5))
          let vx = rx * mw
          let vy = ry * mh
          let tapRaw = (try? await entry.webView.evaluateJavaScript(MuseScripts.buildRelayTapPointJs(x: vx, y: vy))) as? String ?? "{}"
          let tapObj = (try? JSONSerialization.jsonObject(with: Data(tapRaw.utf8)) as? [String: Any]) ?? [:]
          if (tapObj["ok"] as? Bool) != true {
            dispatchNativeWebViewClick(entry.webView, vx: vx, vy: vy)
          }
          try? await Task.sleep(nanoseconds: 260_000_000)
        case "scroll":
          let rx = max(0, min(1, (params["rx"] as? NSNumber)?.doubleValue ?? 0.5))
          let ry = max(0, min(1, (params["ry"] as? NSNumber)?.doubleValue ?? 0.5))
          let dy = (params["deltaY"] as? NSNumber)?.doubleValue ?? 360
          let vx = rx * mw
          let vy = ry * mh
          let scrRaw = (try? await entry.webView.evaluateJavaScript(MuseScripts.buildRelayScrollSpaceJs(x: vx, y: vy, deltaY: dy))) as? String ?? "{}"
          let scrObj = (try? JSONSerialization.jsonObject(with: Data(scrRaw.utf8)) as? [String: Any]) ?? [:]
          if (scrObj["ok"] as? Bool) != true {
            dispatchNativeWebViewScroll(entry.webView, vx: vx, vy: vy, deltaY: dy)
          }
          try? await Task.sleep(nanoseconds: 220_000_000)
        case "back":
          if entry.webView.canGoBack {
            entry.webView.goBack()
            try? await Task.sleep(nanoseconds: 320_000_000)
          } else {
            _ = try? await entry.webView.evaluateJavaScript(MuseScripts.mobileWebOpenSpacesTabJs)
            try? await Task.sleep(nanoseconds: 320_000_000)
          }
        case "reload":
          entry.openedSpacesOnce = false
          entry.webView.reload()
          try? await Task.sleep(nanoseconds: 900_000_000)
          _ = try? await entry.webView.evaluateJavaScript(MuseScripts.mobileWebOpenSpacesTabJs)
          entry.openedSpacesOnce = true
          try? await Task.sleep(nanoseconds: 400_000_000)
        default:
          break
        }

        let lastHash = (params["lastHash"] as? String) ?? ""
        let snap = await captureMobileMirrorFrame(entry.webView)
        let title = (entry.webView.title ?? "Muse Space").replacingOccurrences(of: " - Muse", with: "").trimmingCharacters(in: .whitespacesAndNewlines)
        var data: [String: Any] = [
          "accountId": accId,
          "title": title.isEmpty ? "Muse Space" : title,
          "url": entry.webView.url?.absoluteString ?? "https://muse.ai/",
          "width": Int(mw),
          "height": Int(mh),
        ]
        if let snap {
          data["frameHash"] = snap.hash
          if action == "refresh" && !lastHash.isEmpty && lastHash == snap.hash {
            data["unchanged"] = true
          } else {
            data["snapshotDataUrl"] = snap.dataUrl
          }
        }
        return (true, data, nil)

      case "relay.refreshQuota":
        for acc in store.accounts where warmPool[acc.id] != nil {
          await probeAccountView(acc.id, forceQuota: true)
        }
        return (true, ["ok": true], nil)

      case "relay.transferChat":
        // Starts the transfer as a background job and returns at once;
        // the phone polls relay.transferStatus (see startRelayTransfer).
        return startRelayTransfer(params: params)

      case "relay.transferStatus":
        return (true, transferJobPayload(), nil)

      case "relay.listSkills":
        return (true, relaySkillsPayload(), nil)

      case "relay.importSkill":
        return (true, try await importRelaySkill(params: params), nil)

      case "relay.attachSkills":
        return (true, try await attachRelaySkills(params: params), nil)

      case "relay.networkList":
        return (true, ["projects": store.networkProjects.map { networkSummaryPayload($0) }], nil)

      case "relay.networkGet":
        guard let pid = params["projectId"] as? String, let project = networkProject(pid) else {
          return (false, nil, "Project not found on your computer. Refresh and try again.")
        }
        return (true, ["project": try toJsonObj(project)], nil)

      case "relay.networkSave":
        guard let rawProject = params["project"] else {
          return (false, nil, "Missing project payload.")
        }
        let decoded = try decodeArg(rawProject, as: NetworkProject.self)
        let saved = try saveNetworkProject(decoded)
        return (true, ["project": try toJsonObj(saved)], nil)

      case "relay.networkDelete":
        guard let pid = params["projectId"] as? String else {
          return (false, nil, "Missing projectId.")
        }
        try deleteNetworkProject(pid)
        return (true, ["ok": true], nil)

      case "relay.networkRun":
        guard let pid = params["projectId"] as? String else {
          return (false, nil, "Missing projectId.")
        }
        let running = try startNetworkRun(pid)
        return (true, ["project": try toJsonObj(running)], nil)

      case "relay.networkPlan":
        guard let pid = params["projectId"] as? String else {
          return (false, nil, "Missing projectId.")
        }
        let planning = try startNetworkPlan(pid)
        return (true, ["project": try toJsonObj(planning)], nil)

      case "relay.networkControl":
        guard let pid = params["projectId"] as? String,
              let action = params["action"] as? String else {
          return (false, nil, "Missing projectId or action.")
        }
        let controlled = try controlNetworkProject(
          pid,
          action: action,
          taskId: (params["taskId"] as? String) ?? "",
          accountId: (params["accountId"] as? String) ?? ""
        )
        return (true, ["project": try toJsonObj(controlled)], nil)

      default:
        return (false, nil, "Unknown Relay command: \(method)")
      }
    } catch {
      return (false, nil, error.localizedDescription)
    }
  }

  // MARK: - Multi-Account Shared Relay Vault & Auto-Handoff

  private func relayVaultStorageKey(_ cfg: RelayVaultConfig) -> String {
    switch cfg.storageMode {
    case "webdav": return "webdav:\(store.settings.webdav.url):\(cfg.webdavSubdir)"
    case "google_drive": return "gdrive:\(cfg.googleDriveFolderId):\(cfg.googleDriveFolderName)"
    default: return "local:\(cfg.localFolderPath)"
    }
  }

  private func markEmergencyDispatched(_ fileName: String) {
    if !dispatchedEmergencyFiles.contains(fileName) {
      dispatchedEmergencyFiles.append(fileName)
      if dispatchedEmergencyFiles.count > 200 {
        dispatchedEmergencyFiles.removeFirst(dispatchedEmergencyFiles.count - 200)
      }
    }
  }

  private func injectTextWithWait(
    accountId: String,
    foreground: Bool,
    text: String,
    autoSubmit: Bool,
    maxWaitMs: Int64 = 12_000
  ) async -> Bool {
    guard let entry = try? await ensureAccountView(accountId, foreground: foreground) else {
      return false
    }
    let deadline = nowMs() + maxWaitMs
    let injectJs = MuseScripts.buildInjectComposerJs(text: text, autoSubmit: autoSubmit)
    while nowMs() <= deadline {
      if store.accounts.first(where: { $0.id == accountId })?.authState == "logged_out" {
        return false
      }
      if entry.ready {
        let raw = (try? await entry.webView.evaluateJavaScript(injectJs)) as? String ?? "{}"
        let ok = ((try? JSONSerialization.jsonObject(with: Data(raw.utf8)) as? [String: Any])?["ok"] as? Bool) ?? false
        if ok { return true }
      }
      try? await Task.sleep(nanoseconds: 400_000_000)
    }
    return false
  }

  private func extractConversationSummaryForAccount(_ accountId: String) async -> String {
    guard let entry = warmPool[accountId] else { return "" }
    var raw = (try? await entry.webView.evaluateJavaScript(MuseScripts.relayReadChatJs)) as? String ?? "{}"
    var obj = (try? JSONSerialization.jsonObject(with: Data(raw.utf8)) as? [String: Any]) ?? [:]
    var msgs = (obj["messages"] as? [[String: Any]]) ?? []
    if msgs.isEmpty {
      raw = (try? await entry.webView.evaluateJavaScript(MuseScripts.exportConversationJs)) as? String ?? "{}"
      obj = (try? JSONSerialization.jsonObject(with: Data(raw.utf8)) as? [String: Any]) ?? [:]
      msgs = (obj["messages"] as? [[String: Any]]) ?? []
    }
    guard !msgs.isEmpty else { return "" }
    let recent = msgs.suffix(12)
    var lines: [String] = []
    if let title = obj["title"] as? String, !title.isEmpty {
      lines.append("## \(title)")
    }
    if let url = obj["url"] as? String, !url.isEmpty {
      lines.append("> URL: \(url)")
    }
    lines.append("")
    for m in recent {
      let role = ((m["role"] as? String) ?? "msg").uppercased()
      let content = ((m["content"] as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
      if content.isEmpty { continue }
      lines.append("**\(role)**: \(String(content.prefix(1200)))")
      lines.append("")
    }
    return lines.joined(separator: "\n")
  }

  private func soulMdForAccount(_ accountId: String) -> String {
    store.settings.relayVault.accountProfiles.first(where: { $0.accountId == accountId })?.soulMd ?? ""
  }

  private func upsertProfileBackupTimestamp(_ accountId: String, ts: Int64) {
    if let idx = store.settings.relayVault.accountProfiles.firstIndex(where: { $0.accountId == accountId }) {
      store.settings.relayVault.accountProfiles[idx].lastBackupAtMs = ts
    } else {
      store.settings.relayVault.accountProfiles.append(
        RelayVaultAccountProfile(accountId: accountId, soulMd: "", lastBackupAtMs: ts)
      )
    }
  }

  private func runRelayVaultBackup(onlyAccountId: String?) async throws -> (count: Int, targetLabel: String, message: String) {
    let cfg = store.settings.relayVault
    let targets: [MuseAccountRecord]
    if let oid = onlyAccountId {
      guard let found = store.accounts.first(where: { $0.id == oid }) else {
        throw AppError("Specified account not found")
      }
      targets = [found]
    } else {
      targets = store.accounts
    }
    guard !targets.isEmpty else {
      throw AppError("No Muse accounts available to back up yet")
    }
    var lastTarget = ""
    let ts = nowMs()
    for acc in targets {
      let conv = await extractConversationSummaryForAccount(acc.id)
      let docs = RelayVaultService.buildAccountVaultDocuments(
        account: acc,
        soulMd: soulMdForAccount(acc.id),
        skills: store.skills,
        agents: store.externalAgents,
        quickPrompts: store.quickPrompts,
        recentConversationMd: conv
      )
      lastTarget = try await RelayVaultService.writeAccountDocuments(docs, cfg: cfg, webdav: store.settings.webdav)
    }
    for acc in targets {
      upsertProfileBackupTimestamp(acc.id, ts: ts)
    }
    relayVaultStatus.lastBackupAtMs = ts
    let msg = "Backed up memory and task profiles for \(targets.count) accounts to the shared vault (\(lastTarget))"
    relayVaultStatus.lastMessage = msg
    notice = msg
    return (targets.count, lastTarget, msg)
  }

  private func runEmergencyHandoff(
    sourceAccountId: String,
    explicitTargetId: String?,
    reason: String
  ) async throws -> (dispatched: Bool, targetAlias: String?, fileName: String?, message: String) {
    guard let source = store.accounts.first(where: { $0.id == sourceAccountId }) else {
      throw AppError("Source account not found")
    }
    let cfg = store.settings.relayVault
    let validChain = cfg.relayChainAccountIds.filter { cid in store.accounts.contains(where: { $0.id == cid }) }
    let chain = validChain.isEmpty ? store.accounts.map(\.id) : validChain
    let nextAcc: MuseAccountRecord? = {
      if let tid = explicitTargetId,
         let found = store.accounts.first(where: { $0.id == tid && $0.id != source.id && $0.authState != "logged_out" }) {
        return found
      }
      return RelayVaultService.pickNextRelayAccount(
        chainIds: chain,
        sourceAccountId: source.id,
        accounts: store.accounts,
        thresholdRemainingPct: cfg.relayThresholdRemainingPct
      )
    }()

    let conv = await extractConversationSummaryForAccount(source.id)
    let skillsSummary = store.skills.filter { $0.enabled }.prefix(12).map { "- \($0.name): \($0.description)" }.joined(separator: "\n")
    let ts = nowMs()
    let shortId = String(UUID().uuidString.replacingOccurrences(of: "-", with: "").prefix(8)).lowercased()
    let slug = RelayVaultService.sanitizeVaultSlug(alias: source.alias, accountId: source.id)
    let fileName = "handoff-\(ts)-\(slug)-\(shortId).md"
    let md = RelayVaultService.buildEmergencyHandoffMarkdown(
      taskId: shortId,
      sourceAccountId: source.id,
      sourceAccountAlias: source.alias,
      targetAccountId: nextAcc?.id,
      reason: reason,
      soulMd: soulMdForAccount(source.id),
      skillsSummary: skillsSummary,
      conversationContext: conv,
      createdAtMs: ts
    )
    try await RelayVaultService.writeEmergencyTask(fileName: fileName, markdown: md, cfg: cfg, webdav: store.settings.webdav)

    guard let target = nextAcc else {
      let msg = "Wrote the task handoff package for “\(source.alias)” to emergency-handoff/pending/\(fileName); no healthy receiving account is available yet, so it will be claimed automatically by a later scan"
      relayVaultStatus.lastMessage = msg
      notice = msg
      return (false, nil, fileName, msg)
    }

    activeAccountId = target.id
    store.lastActiveAccountId = target.id
    activeSection = "accounts"
    _ = try? await ensureAccountView(target.id, foreground: true)
    layoutWebViews()
    let ok = await injectTextWithWait(accountId: target.id, foreground: true, text: md, autoSubmit: true, maxWaitMs: 12_000)
    if ok {
      markEmergencyDispatched(fileName)
      var archiveWarning = ""
      do {
        try await RelayVaultService.archiveEmergencyTask(fileName: fileName, markdown: md, cfg: cfg, webdav: store.settings.webdav)
      } catch {
        archiveWarning = " (archiving to done/ will be retried later: \(error.localizedDescription))"
      }
      relayVaultStatus.lastRelayAtMs = ts
      let msg = "Automatically handed off the task from “\(source.alias)” to “\(target.alias)”\(archiveWarning.isEmpty ? " and archived it to done/" : archiveWarning)"
      relayVaultStatus.lastMessage = msg
      notice = msg
      return (true, target.alias, fileName, msg)
    } else {
      let msg = "Wrote emergency handoff package \(fileName) and switched to “\(target.alias)”; the page is not ready yet and claiming will continue on the next scan"
      relayVaultStatus.lastMessage = msg
      notice = msg
      return (false, target.alias, fileName, msg)
    }
  }

  private func runEmergencyScan(autoDispatch: Bool) async throws -> (pendingCount: Int, dispatchedCount: Int, message: String) {
    let cfg = store.settings.relayVault
    let ts = nowMs()
    relayVaultLastScanMs = ts
    let tasks = try await RelayVaultService.listPendingEmergencyTasks(cfg: cfg, webdav: store.settings.webdav)
    relayVaultStatus.lastScanAtMs = ts

    var remaining: [RelayVaultEmergencyTask] = []
    var dispatchedCount = 0
    let validChain = cfg.relayChainAccountIds.filter { cid in store.accounts.contains(where: { $0.id == cid }) }
    let chain = validChain.isEmpty ? store.accounts.map(\.id) : validChain

    for item in tasks {
      if dispatchedEmergencyFiles.contains(item.meta.fileName) {
        if (try? await RelayVaultService.archiveEmergencyTask(fileName: item.meta.fileName, markdown: item.rawMarkdown, cfg: cfg, webdav: store.settings.webdav)) == nil {
          remaining.append(item.meta)
        }
        continue
      }
      guard autoDispatch else {
        remaining.append(item.meta)
        continue
      }
      let excludeSet: Set<String> = item.meta.sourceAccountId.isEmpty ? [] : [item.meta.sourceAccountId]
      let target: MuseAccountRecord? = {
        if let tid = item.meta.targetAccountId,
           let explicit = store.accounts.first(where: { $0.id == tid && $0.authState != "logged_out" }) {
          if let rem = RelayVaultService.remainingQuotaPercent(explicit), rem <= cfg.relayThresholdRemainingPct {
            return RelayVaultService.pickNextRelayAccount(
              chainIds: chain,
              sourceAccountId: explicit.id,
              excludingIds: excludeSet,
              accounts: store.accounts,
              thresholdRemainingPct: cfg.relayThresholdRemainingPct
            )
          }
          return explicit
        }
        return RelayVaultService.pickNextRelayAccount(
          chainIds: chain,
          sourceAccountId: item.meta.sourceAccountId.isEmpty ? nil : item.meta.sourceAccountId,
          excludingIds: excludeSet,
          accounts: store.accounts,
          thresholdRemainingPct: cfg.relayThresholdRemainingPct
        )
      }()
      guard let dest = target else {
        remaining.append(item.meta)
        continue
      }
      let isFg = dest.id == activeAccountId
      let ok = await injectTextWithWait(accountId: dest.id, foreground: isFg, text: item.rawMarkdown, autoSubmit: true, maxWaitMs: 12_000)
      if ok {
        markEmergencyDispatched(item.meta.fileName)
        do {
          try await RelayVaultService.archiveEmergencyTask(fileName: item.meta.fileName, markdown: item.rawMarkdown, cfg: cfg, webdav: store.settings.webdav)
        } catch {
          remaining.append(item.meta)
        }
        dispatchedCount += 1
        relayVaultStatus.lastRelayAtMs = nowMs()
      } else {
        remaining.append(item.meta)
      }
    }

    relayVaultStatus.pendingTasks = remaining
    relayVaultStatus.pendingEmergencyCount = remaining.count
    let msg: String
    if dispatchedCount > 0 {
      msg = "Emergency folder scan complete: automatically claimed and handed off \(dispatchedCount) tasks, \(remaining.count) remaining"
    } else if remaining.isEmpty {
      msg = "Emergency folder scan complete: no pending handoff tasks"
    } else {
      msg = "Found \(remaining.count) pending handoff tasks"
    }
    relayVaultStatus.lastMessage = msg
    notice = msg
    return (remaining.count, dispatchedCount, msg)
  }

  private func maybeAutoRelayForAccount(_ acc: MuseAccountRecord) async {
    let cfg = store.settings.relayVault
    if let rem = RelayVaultService.remainingQuotaPercent(acc), rem > cfg.relayThresholdRemainingPct + 5 {
      relayVaultLatchedAccounts.remove(acc.id)
    }
    guard cfg.enabled, cfg.autoRelayEnabled, !relayVaultInFlight else { return }
    guard !relayVaultLatchedAccounts.contains(acc.id) else { return }
    let now = nowMs()
    guard RelayVaultService.shouldTriggerAutoRelay(
      account: acc,
      chainIds: cfg.relayChainAccountIds,
      thresholdRemainingPct: cfg.relayThresholdRemainingPct,
      lastTriggeredAtMs: relayVaultCooldowns[acc.id],
      now: now
    ) else { return }
    relayVaultCooldowns[acc.id] = now
    relayVaultLatchedAccounts.insert(acc.id)
    relayVaultInFlight = true
    defer { relayVaultInFlight = false }
    let rem = RelayVaultService.remainingQuotaPercent(acc) ?? 0
    do {
      _ = try await runEmergencyHandoff(
        sourceAccountId: acc.id,
        explicitTargetId: nil,
        reason: "Automatic quota monitoring: remaining quota \(rem)% ≤ threshold \(cfg.relayThresholdRemainingPct)%"
      )
    } catch {
      relayVaultLatchedAccounts.remove(acc.id)
    }
    _ = persistAndEmit()
  }

  private func tickRelayVaultAutomation() async {
    let cfg = store.settings.relayVault
    guard cfg.enabled, !relayVaultInFlight else { return }
    relayVaultInFlight = true
    defer { relayVaultInFlight = false }

    // 1. Daily scheduled backup
    if cfg.dailyBackupEnabled {
      let today = RelayVaultService.localDateString()
      let hour = Calendar.current.component(.hour, from: Date())
      let beforeKey = relayVaultStorageKey(cfg)
      if cfg.lastDailyBackupDate != today && hour >= cfg.dailyBackupHour {
        if (try? await runRelayVaultBackup(onlyAccountId: nil)) != nil {
          if relayVaultStorageKey(store.settings.relayVault) == beforeKey {
            store.settings.relayVault.lastDailyBackupDate = today
          }
          _ = persistAndEmit()
        }
      }
    }

    // 2. Periodic emergency-handoff/pending/ scan
    let intervalMs = Int64(max(5, cfg.emergencyScanIntervalMins)) * 60 * 1000
    let now = nowMs()
    if cfg.autoRelayEnabled && (now - relayVaultLastScanMs >= intervalMs) {
      relayVaultLastScanMs = now
      _ = try? await runEmergencyScan(autoDispatch: true)
      _ = persistAndEmit()
    }
  }

  private func handleMcpGatewayToolCall(name: String, arguments: [String: Any]) async -> [String: Any] {
    switch name {
    case "muse_list_accounts":
      let list: [[String: Any]] = store.accounts.map { acc in
        let remPct: Any = acc.quotaPercent.map { max(0, min(100, 100 - $0)) } ?? NSNull()
        return [
          "id": acc.id,
          "alias": acc.alias,
          "authState": acc.authState,
          "remainingPercent": remPct,
          "botState": accountBotStates[acc.id] ?? "idle",
          "isActive": acc.id == activeAccountId
        ]
      }
      return ["ok": true, "accounts": list]

    case "muse_send_prompt":
      let prompt = ((arguments["prompt"] as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
      guard !prompt.isEmpty else { return ["ok": false, "error": "prompt is required"] }
      let autoSubmit = (arguments["autoSubmit"] as? Bool) ?? true
      let requestedId = ((arguments["accountId"] as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
      let targetAcc: MuseAccountRecord?
      if !requestedId.isEmpty {
        targetAcc = store.accounts.first(where: { $0.id == requestedId })
      } else {
        targetAcc = store.accounts
          .filter { $0.authState != "logged_out" }
          .max { a, b in
            let ra = a.quotaPercent.map { 100 - $0 } ?? 50
            let rb = b.quotaPercent.map { 100 - $0 } ?? 50
            return ra < rb
          }
      }
      guard let acc = targetAcc else { return ["ok": false, "error": "No eligible Muse account found"] }
      let isFg = acc.id == activeAccountId || acc.id == splitSecondaryAccountId
      guard let entry = try? await ensureAccountView(acc.id, foreground: isFg) else {
        return ["ok": false, "error": "Failed to initialize account container"]
      }
      setBackgroundSuspended(entry, false)
      let raw = (try? await entry.webView.evaluateJavaScript(MuseScripts.buildInjectComposerJs(text: prompt, autoSubmit: autoSubmit))) as? String ?? "{\"ok\":false,\"error\":\"Injection failed\"}"
      var obj = (try? JSONSerialization.jsonObject(with: Data(raw.utf8)) as? [String: Any]) ?? ["ok": false]
      if (obj["ok"] as? Bool) == true && autoSubmit {
        usageTracker.recordMuseTurn(accountId: acc.id, alias: acc.alias, inputText: prompt, outputText: "")
      }
      obj["accountId"] = acc.id
      obj["accountAlias"] = acc.alias
      return obj

    case "muse_read_latest_output":
      let requestedId = ((arguments["accountId"] as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
      let targetId = requestedId.isEmpty ? (activeAccountId ?? "") : requestedId
      guard !targetId.isEmpty, let entry = warmPool[targetId] else {
        return ["ok": false, "error": "Account container is not warm"]
      }
      let raw = (try? await entry.webView.evaluateJavaScript(MuseScripts.relayReadChatJs)) as? String ?? "{}"
      let obj = (try? JSONSerialization.jsonObject(with: Data(raw.utf8)) as? [String: Any]) ?? [:]
      let msgs = (obj["messages"] as? [[String: Any]]) ?? []
      let startIdx = msgs.lastIndex(where: { ($0["role"] as? String) == "user" }).map { $0 + 1 }
        ?? msgs.lastIndex(where: { ($0["role"] as? String) == "assistant" })
        ?? 0
      var textParts: [String] = []
      var images: [String] = []
      var videos: [[String: Any]] = []
      if startIdx < msgs.count {
        for msg in msgs[startIdx...] {
          if let c = msg["content"] as? String {
            let t = c.trimmingCharacters(in: .whitespacesAndNewlines)
            if !t.isEmpty { textParts.append(t) }
          }
          if let imgs = msg["images"] as? [String] {
            for img in imgs where !img.isEmpty && !images.contains(img) && images.count < 4 {
              images.append(img)
            }
          }
          if let vids = msg["videos"] as? [[String: Any]] {
            for v in vids where videos.count < 2 { videos.append(v) }
          }
        }
      }
      return [
        "ok": true,
        "accountId": targetId,
        "botState": accountBotStates[targetId] ?? "idle",
        "text": textParts.joined(separator: "\n"),
        "images": images,
        "videos": videos
      ]

    case "muse_switch_account":
      let targetId = ((arguments["accountId"] as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
      guard !targetId.isEmpty, store.accounts.contains(where: { $0.id == targetId }) else {
        return ["ok": false, "error": "Account not found"]
      }
      _ = try? await selectAccount(targetId)
      return ["ok": true, "activeAccountId": targetId]

    case "muse_upload_file":
      let rawPath = ((arguments["filePath"] as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
      guard !rawPath.isEmpty else { return ["ok": false, "error": "filePath is required"] }
      let prompt = ((arguments["prompt"] as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
      let autoSubmit = (arguments["autoSubmit"] as? Bool) ?? !prompt.isEmpty
      let requestedId = ((arguments["accountId"] as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)

      guard store.settings.localBridge.enabled else {
        return ["ok": false, "error": "Enable “Local Computer Bridge” under “Muse Code → External Connections & Automation” and configure allowlisted directories first"]
      }
      let allowedDirs = store.settings.localBridge.allowedDirs
      guard !allowedDirs.isEmpty else {
        return ["ok": false, "error": "Add at least one allowlisted directory under “Local Computer Bridge” first, to protect local files"]
      }
      let resolvedUrl: URL
      switch LocalBridgeService.resolveWhitelistedUrl(rawPath: rawPath, allowedDirs: allowedDirs, allowNonExistentLeaf: false) {
      case .failure(let err):
        return ["ok": false, "error": err.message]
      case .success(let u):
        resolvedUrl = u
      }
      let maxUploadBytes = 20 * 1024 * 1024
      let readResult: Result<(String, Int), LocalBridgeService.BridgeError> = await Task.detached(priority: .userInitiated) {
        let vals = try? resolvedUrl.resourceValues(forKeys: [.isRegularFileKey, .fileSizeKey])
        guard vals?.isRegularFile == true else {
          return .failure(LocalBridgeService.BridgeError(message: "Target path is not a regular file"))
        }
        let sz = vals?.fileSize ?? -1
        guard sz > 0 else {
          return .failure(LocalBridgeService.BridgeError(message: "Target file is empty or its size cannot be read"))
        }
        guard sz <= maxUploadBytes else {
          return .failure(LocalBridgeService.BridgeError(message: "File size exceeds the 20 MB limit"))
        }
        do {
          let fh = try FileHandle(forReadingFrom: resolvedUrl)
          defer { try? fh.close() }
          guard let data = try fh.read(upToCount: maxUploadBytes + 1), !data.isEmpty else {
            return .failure(LocalBridgeService.BridgeError(message: "Could not read the target file, or the file is empty"))
          }
          if data.count > maxUploadBytes {
            return .failure(LocalBridgeService.BridgeError(message: "File size exceeds the 20 MB limit"))
          }
          return .success((data.base64EncodedString(), data.count))
        } catch {
          return .failure(LocalBridgeService.BridgeError(message: "Failed to read file: \(error.localizedDescription)"))
        }
      }.value
      let base64Data: String
      switch readResult {
      case .failure(let err):
        return ["ok": false, "error": err.message]
      case .success(let pair):
        base64Data = pair.0
      }

      let targetAcc: MuseAccountRecord?
      if !requestedId.isEmpty {
        targetAcc = store.accounts.first(where: { $0.id == requestedId })
      } else if let active = activeAccountId, let a = store.accounts.first(where: { $0.id == active && $0.authState != "logged_out" }) {
        targetAcc = a
      } else {
        targetAcc = store.accounts
          .filter { $0.authState != "logged_out" }
          .max { a, b in (a.quotaPercent.map { 100 - $0 } ?? 50) < (b.quotaPercent.map { 100 - $0 } ?? 50) }
      }
      guard let acc = targetAcc else { return ["ok": false, "error": "No eligible Muse account found"] }
      let isFg = acc.id == activeAccountId || acc.id == splitSecondaryAccountId
      guard let entry = try? await ensureAccountView(acc.id, foreground: isFg) else {
        return ["ok": false, "error": "Failed to initialize account container"]
      }
      setBackgroundSuspended(entry, false)
      // Wait up to 6s if container was cold-started
      if !entry.ready {
        for _ in 0..<15 {
          if isQuitting || entry.ready { break }
          try? await Task.sleep(nanoseconds: 400_000_000)
        }
      }
      let fileName = resolvedUrl.lastPathComponent
      let mime = guessMimeType(for: resolvedUrl.pathExtension)
      let js = MuseScripts.buildUploadLocalFileJs(
        fileName: fileName,
        mimeType: mime,
        base64Data: base64Data,
        prompt: prompt,
        autoSubmit: autoSubmit
      )
      let raw = (try? await entry.webView.evaluateJavaScript(js)) as? String ?? "{\"ok\":false,\"error\":\"Upload injection failed\"}"
      var obj = (try? JSONSerialization.jsonObject(with: Data(raw.utf8)) as? [String: Any]) ?? ["ok": false]
      obj["accountId"] = acc.id
      obj["accountAlias"] = acc.alias
      return obj

    case "muse_download_media":
      let requestedId = ((arguments["accountId"] as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
      let targetId = requestedId.isEmpty ? (activeAccountId ?? "") : requestedId
      let triggerDownload = (arguments["triggerDownload"] as? Bool) ?? true
      let preferOriginal = (arguments["preferOriginal"] as? Bool) ?? true
      let waitSeconds = max(1, min(30, (arguments["waitSeconds"] as? Int) ?? (arguments["waitSeconds"] as? NSNumber)?.intValue ?? 12))
      let maxItems = max(1, min(8, (arguments["maxItems"] as? Int) ?? (arguments["maxItems"] as? NSNumber)?.intValue ?? 4))
      guard !targetId.isEmpty, let entry = warmPool[targetId] else {
        return ["ok": false, "error": "Account container is not warm"]
      }
      let beforeDownloadIds = Set(downloadItems.map { $0.id })
      let startedAtMs = nowMs()
      let raw = (try? await entry.webView.evaluateJavaScript(MuseScripts.relayReadChatJs)) as? String ?? "{}"
      let obj = (try? JSONSerialization.jsonObject(with: Data(raw.utf8)) as? [String: Any]) ?? [:]
      let msgs = (obj["messages"] as? [[String: Any]]) ?? []
      let startIdx = msgs.lastIndex(where: { ($0["role"] as? String) == "user" }).map { $0 + 1 }
        ?? msgs.lastIndex(where: { ($0["role"] as? String) == "assistant" })
        ?? 0
      var images: [String] = []
      var videos: [[String: Any]] = []
      var candidateUrls: [String] = []
      if startIdx < msgs.count {
        for msg in msgs[startIdx...] {
          if let imgs = msg["images"] as? [String] {
            for img in imgs where !img.isEmpty && !images.contains(img) && images.count < maxItems {
              if Self.isSafeMediaDownloadUrl(img) {
                images.append(img)
                if !candidateUrls.contains(img) { candidateUrls.append(img) }
              }
            }
          }
          if let vids = msg["videos"] as? [[String: Any]] {
            for v in vids where videos.count < maxItems {
              if let u = (v["url"] as? String) ?? (v["src"] as? String), !u.isEmpty, Self.isSafeMediaDownloadUrl(u) {
                videos.append(v)
                if !candidateUrls.contains(u) { candidateUrls.append(u) }
              }
            }
          }
        }
      }
      var nativeTriggeredCount = 0
      var nativeActions: [[String: Any]] = []
      var detectedCardCount = 0
      if triggerDownload && preferOriginal {
        for cardIdx in 0..<maxItems {
          let openRaw = (try? await entry.webView.evaluateJavaScript(
            MuseScripts.buildMcpMediaCardActionJs(cardIndex: cardIdx, phase: "open_or_direct")
          )) as? String ?? "{}"
          let openObj = (try? JSONSerialization.jsonObject(with: Data(openRaw.utf8)) as? [String: Any]) ?? [:]
          if let tc = openObj["totalCards"] as? Int { detectedCardCount = tc }
          guard (openObj["hasCard"] as? Bool) == true else { break }
          let kind = (openObj["kind"] as? String) ?? "image"
          if let vSrc = openObj["videoSrc"] as? String, !vSrc.isEmpty, Self.isSafeMediaDownloadUrl(vSrc) {
            if !videos.contains(where: { (($0["url"] as? String) ?? ($0["src"] as? String)) == vSrc }) && videos.count < maxItems {
              videos.append(["url": vSrc, "kind": "video"])
            }
            if !candidateUrls.contains(vSrc) { candidateUrls.append(vSrc) }
          }
          if let iSrc = openObj["imageSrc"] as? String, !iSrc.isEmpty, Self.isSafeMediaDownloadUrl(iSrc) {
            if !images.contains(iSrc) && images.count < maxItems { images.append(iSrc) }
            if !candidateUrls.contains(iSrc) { candidateUrls.append(iSrc) }
          }
          if (openObj["directClicked"] as? Bool) == true {
            nativeTriggeredCount += 1
            nativeActions.append(["cardIndex": cardIdx, "kind": kind, "method": "direct_save_button"])
            try? await Task.sleep(nanoseconds: 250_000_000)
          } else if (openObj["menuOpened"] as? Bool) == true {
            try? await Task.sleep(nanoseconds: 320_000_000)
            let saveRaw = (try? await entry.webView.evaluateJavaScript(
              MuseScripts.buildMcpMediaCardActionJs(cardIndex: cardIdx, phase: "click_menu_save")
            )) as? String ?? "{}"
            let saveObj = (try? JSONSerialization.jsonObject(with: Data(saveRaw.utf8)) as? [String: Any]) ?? [:]
            if (saveObj["clicked"] as? Bool) == true {
              nativeTriggeredCount += 1
              nativeActions.append([
                "cardIndex": cardIdx,
                "kind": kind,
                "method": "more_options_save",
                "label": (saveObj["label"] as? String) ?? ""
              ])
              try? await Task.sleep(nanoseconds: 250_000_000)
            }
          }
        }
      }
      var triggeredUrls: [String] = []
      if triggerDownload && nativeTriggeredCount == 0 {
        for (idx, mediaUrl) in candidateUrls.prefix(maxItems).enumerated() {
          let ext = Self.inferMediaExtension(mediaUrl)
          let urlJson = String(data: (try? JSONSerialization.data(withJSONObject: [mediaUrl])) ?? Data("[\"\"]".utf8), encoding: .utf8) ?? "[\"\"]"
          let nameJson = String(data: (try? JSONSerialization.data(withJSONObject: ["muse-output-\(idx + 1).\(ext)"])) ?? Data("[\"muse-output.bin\"]".utf8), encoding: .utf8) ?? "[\"muse-output.bin\"]"
          let dlJs = """
          (() => {
            try {
              const url = (\(urlJson))[0];
              const name = (\(nameJson))[0];
              if (!url) return JSON.stringify({ ok: false });
              const a = document.createElement('a');
              a.href = url;
              a.download = name;
              a.target = '_blank';
              a.rel = 'noopener noreferrer';
              a.style.display = 'none';
              document.body.appendChild(a);
              a.click();
              setTimeout(() => a.remove(), 1200);
              return JSON.stringify({ ok: true });
            } catch (_) { return JSON.stringify({ ok: false }); }
          })();
          """
          let dlRaw = (try? await entry.webView.evaluateJavaScript(dlJs)) as? String ?? ""
          if dlRaw.contains("\"ok\":true") {
            triggeredUrls.append(mediaUrl)
          }
        }
      }
      let expectedDownloads = nativeTriggeredCount + triggeredUrls.count
      var savedFiles: [[String: Any]] = []
      if triggerDownload && expectedDownloads > 0 {
        let deadlineMs = nowMs() + Int64(waitSeconds * 1000)
        let noStartCutoffMs = nowMs() + 3500
        var lastCount = 0
        var lastArrivalMs = nowMs()
        while nowMs() < deadlineMs {
          try? await Task.sleep(nanoseconds: 350_000_000)
          let fresh = downloadItems.filter { !beforeDownloadIds.contains($0.id) }
          if fresh.count > lastCount {
            lastCount = fresh.count
            lastArrivalMs = nowMs()
          }
          let anyDownloading = fresh.contains(where: { $0.status == "downloading" })
          if fresh.count >= expectedDownloads && !anyDownloading {
            try? await Task.sleep(nanoseconds: 250_000_000)
            break
          }
          if !fresh.isEmpty && !anyDownloading && (nowMs() - lastArrivalMs) >= 2200 {
            break
          }
          if fresh.isEmpty && nowMs() >= noStartCutoffMs {
            break
          }
        }
        _ = startedAtMs
        let finalFresh = downloadItems.filter { !beforeDownloadIds.contains($0.id) }
        savedFiles = finalFresh.map { item in
          [
            "id": item.id,
            "fileName": item.filename,
            "savedPath": item.path,
            "receivedBytes": item.receivedBytes,
            "totalBytes": item.totalBytes,
            "status": item.status
          ]
        }
      }
      let mode = !triggerDownload
        ? "inspect_only"
        : (nativeTriggeredCount > 0 ? "native_save_menu" : "direct_url_fallback")
      return [
        "ok": true,
        "accountId": targetId,
        "mode": mode,
        "detectedCardCount": detectedCardCount,
        "nativeTriggeredCount": nativeTriggeredCount,
        "nativeActions": nativeActions,
        "savedFiles": savedFiles,
        "images": images,
        "videos": videos,
        "triggeredCount": nativeTriggeredCount + triggeredUrls.count,
        "downloadedUrls": triggeredUrls
      ]

    case "muse_warmup_account":
      let requestedId = ((arguments["accountId"] as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
      let warmAll = (arguments["all"] as? Bool) ?? requestedId.isEmpty
      let ids: [String]? = (!requestedId.isEmpty && !warmAll) ? [requestedId] : nil
      return await warmupAccountContainers(requestedIds: ids)

    default:
      return ["ok": false, "error": "Unknown tool: \(name)"]
    }
  }

  private static func isSafeMediaDownloadUrl(_ raw: String) -> Bool {
    let lower = raw.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    if lower.hasPrefix("data:image/png;base64,")
      || lower.hasPrefix("data:image/jpeg;base64,")
      || lower.hasPrefix("data:image/jpg;base64,")
      || lower.hasPrefix("data:image/webp;base64,")
      || lower.hasPrefix("data:image/gif;base64,") {
      return true
    }
    guard lower.hasPrefix("https://"), let u = URL(string: raw), let rawHost = u.host?.lowercased(), !rawHost.isEmpty else {
      return false
    }
    let host = rawHost.trimmingCharacters(in: CharacterSet(charactersIn: "[]"))
    if host == "localhost"
      || host.hasSuffix(".localhost")
      || host.hasSuffix(".local")
      || host == "0.0.0.0"
      || host == "::1"
      || host == "::"
      || host.hasPrefix("127.")
      || host.hasPrefix("10.")
      || host.hasPrefix("192.168.")
      || host.hasPrefix("169.254.")
      || host.hasPrefix("fc")
      || host.hasPrefix("fd")
      || host.hasPrefix("fe80:") {
      return false
    }
    if host.hasPrefix("172.") {
      let parts = host.split(separator: ".")
      if parts.count == 4, let oct2 = Int(parts[1]), (16...31).contains(oct2) {
        return false
      }
    }
    return true
  }

  private static func inferMediaExtension(_ raw: String) -> String {
    let lower = raw.lowercased()
    if lower.hasPrefix("data:image/png") { return "png" }
    if lower.hasPrefix("data:image/jpeg") || lower.hasPrefix("data:image/jpg") { return "jpg" }
    if lower.hasPrefix("data:image/webp") { return "webp" }
    if lower.hasPrefix("data:image/gif") { return "gif" }
    if let path = URL(string: raw)?.path.lowercased() {
      for ext in ["mp4", "webm", "mov", "png", "jpg", "jpeg", "webp", "gif"] {
        if path.hasSuffix(".\(ext)") { return ext == "jpeg" ? "jpg" : ext }
      }
    }
    return "png"
  }

  private func guessMimeType(for ext: String) -> String {
    switch ext.lowercased() {
    case "png": return "image/png"
    case "jpg", "jpeg": return "image/jpeg"
    case "webp": return "image/webp"
    case "gif": return "image/gif"
    case "mp4": return "video/mp4"
    case "mov": return "video/quicktime"
    case "webm": return "video/webm"
    case "mp3": return "audio/mpeg"
    case "wav": return "audio/wav"
    case "pdf": return "application/pdf"
    case "json": return "application/json"
    case "md", "markdown": return "text/markdown"
    case "csv": return "text/csv"
    case "txt", "log": return "text/plain"
    case "zip": return "application/zip"
    default: return "application/octet-stream"
    }
  }

  private func warmupAccountContainers(requestedIds: [String]?) async -> [String: Any] {
    if warmupInflight {
      return ["ok": true, "warmedCount": warmPool.count, "accounts": [], "inProgress": true]
    }
    warmupInflight = true
    defer { warmupInflight = false }

    let targets: [MuseAccountRecord]
    if let ids = requestedIds, !ids.isEmpty {
      let idSet = Set(ids.map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }.filter { !$0.isEmpty })
      targets = store.accounts.filter { idSet.contains($0.id) }
    } else {
      targets = Array(store.accounts.filter { $0.authState != "logged_out" }.prefix(MAX_WARM_VIEWS))
    }
    var skippedSameProxy: [String] = []
    for (idx, acc) in targets.enumerated() {
      if isQuitting { break }
      if warmPool[acc.id] != nil { continue }
      if warmPool.count >= MAX_WARM_VIEWS { break }
      if hasSameProxyWarmConflict(for: acc) {
        skippedSameProxy.append(acc.alias)
        continue
      }
      let isFg = acc.id == activeAccountId || acc.id == splitSecondaryAccountId
      if let entry = try? await ensureAccountView(acc.id, foreground: isFg) {
        setBackgroundSuspended(entry, false)
      }
      if idx + 1 < targets.count {
        try? await Task.sleep(nanoseconds: 650_000_000)
      }
    }
    let warmed: [[String: Any]] = targets.compactMap { acc -> [String: Any]? in
      guard let entry = warmPool[acc.id] else { return nil }
      return [
        "id": acc.id,
        "alias": acc.alias,
        "ready": entry.ready,
        "botState": accountBotStates[acc.id] ?? "idle"
      ]
    }
    emitSnapshot()
    return [
      "ok": true,
      "warmedCount": warmed.count,
      "accounts": warmed,
      "skippedSameProxy": skippedSameProxy
    ]
  }

  private func detectMuseLinkStatus() async -> [String: Any] {
    return await withCheckedContinuation { cont in
      DispatchQueue.global(qos: .utility).async {
        let fm = FileManager.default
        let homeApps = (NSHomeDirectory() as NSString).appendingPathComponent("Applications/MuseLink.app")
        let candidates = ["/Applications/MuseLink.app", homeApps]
        let appPath = candidates.first(where: { fm.fileExists(atPath: $0) })
        var running = false
        for procName in ["MuseLink", "muse-connector"] {
          let proc = Process()
          proc.executableURL = URL(fileURLWithPath: "/usr/bin/pgrep")
          proc.arguments = ["-x", procName]
          proc.standardOutput = Pipe()
          proc.standardError = Pipe()
          if (try? proc.run()) != nil {
            proc.waitUntilExit()
            if proc.terminationStatus == 0 {
              running = true
              break
            }
          }
        }
        var out: [String: Any] = [
          "installed": appPath != nil || running,
          "running": running,
          "repoUrl": "https://github.com/Aenvo/MuseLink"
        ]
        if let appPath { out["appPath"] = appPath }
        cont.resume(returning: out)
      }
    }
  }

  private func captureScreenRegionToDataUrl() async -> [String: Any] {
    let tmpUrl = FileManager.default.temporaryDirectory
      .appendingPathComponent("muse-snip-\(UUID().uuidString).png")
    let path = tmpUrl.path
    return await withCheckedContinuation { cont in
      DispatchQueue.global(qos: .userInitiated).async {
        let proc = Process()
        proc.executableURL = URL(fileURLWithPath: "/usr/sbin/screencapture")
        proc.arguments = ["-i", "-x", path]
        do {
          try proc.run()
          proc.waitUntilExit()
          defer { try? FileManager.default.removeItem(at: tmpUrl) }
          guard proc.terminationStatus == 0,
                FileManager.default.fileExists(atPath: path),
                let data = try? Data(contentsOf: tmpUrl),
                !data.isEmpty else {
            cont.resume(returning: ["ok": false, "cancelled": true])
            return
          }
          let b64 = data.base64EncodedString()
          cont.resume(returning: ["ok": true, "dataUrl": "data:image/png;base64,\(b64)"])
        } catch {
          cont.resume(returning: ["ok": false, "error": error.localizedDescription])
        }
      }
    }
  }
}
