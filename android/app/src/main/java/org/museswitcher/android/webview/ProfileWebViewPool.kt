package org.museswitcher.android.webview

import android.annotation.SuppressLint
import android.app.Dialog
import android.content.Context
import android.content.Intent
import android.content.res.Configuration
import android.graphics.Bitmap
import android.graphics.Color
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.os.Message
import android.view.View
import android.view.ViewGroup
import android.webkit.CookieManager
import android.webkit.PermissionRequest
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebStorage
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import androidx.webkit.Profile
import androidx.webkit.ProfileStore
import androidx.webkit.WebSettingsCompat
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonPrimitive
import org.museswitcher.android.data.AccountRecord
import org.museswitcher.android.data.AppSettings
import org.museswitcher.android.data.CookieParser
import org.museswitcher.android.data.CookieSpec
import java.io.File
import org.museswitcher.android.data.MuseJson
import org.museswitcher.android.data.QuotaInfo
import org.museswitcher.android.net.AccountProxyManager
import org.museswitcher.android.ui.AppLang
import org.museswitcher.android.ui.UiLocale

/**
 * Manages isolated multi-account WebViews backed by AndroidX WebKit `ProfileStore`,
 * with an LRU hot-swap pool so switching between active accounts is instantaneous.
 */
class ProfileWebViewPool(
    private val context: Context,
    private val getLatestAccount: (String) -> AccountRecord? = { null },
    private val onFileChooserRequest: (
        callback: ValueCallback<Array<Uri>>,
        params: WebChromeClient.FileChooserParams,
    ) -> Unit,
    private val onAudioPermissionRequest: (request: PermissionRequest) -> Unit = { it.deny() },
    private val onAudioPermissionCanceled: (request: PermissionRequest) -> Unit = {},
    private val onStatusUpdate: (accountId: String, authState: String, botState: String) -> Unit,
    private val onQuotaUpdate: (accountId: String, quota: QuotaInfo) -> Unit,
    private val onAutoApproved: (accountId: String, label: String) -> Unit,
    private val onPageProgress: (accountId: String, progress: Int) -> Unit,
    private val onToast: (String) -> Unit,
    /** True while a Transfer or Skills attach is driving the active chat. */
    private val isTransferOrSkillsBusy: () -> Boolean = { false },
    /** False while the app is backgrounded; the watchdog stays idle then. */
    private val isAppForeground: () -> Boolean = { true },
    private val onDownloadProgress: (DownloadProgressState?) -> Unit = {},
) {
    companion object {
        const val MUSE_HOME_URL = "https://muse.ai/"
        private const val DESKTOP_CHROME_UA =
            "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36"

        // Bounded backoff for main-frame network failures: at most three
        // automatic retries per failure episode, then the error page stays
        // put until the user switches back or taps reload (no reload loop).
        private val NETWORK_RETRY_DELAYS_MS = longArrayOf(2_000L, 5_000L, 10_000L)
        private val RETRYABLE_NETWORK_ERRORS = setOf(
            WebViewClient.ERROR_HOST_LOOKUP,
            WebViewClient.ERROR_CONNECT,
            WebViewClient.ERROR_IO,
            WebViewClient.ERROR_TIMEOUT,
            WebViewClient.ERROR_TOO_MANY_REQUESTS,
            WebViewClient.ERROR_UNKNOWN,
        )
    }

    /**
     * Per-account page state that must survive LRU eviction of the WebView
     * itself: where the account was (so a recreated view reopens the same
     * chat instead of the home page) and whether its last main-frame load
     * failed (so a stale error page is retried on switch-back instead of
     * being shown forever).
     */
    private class PageRecoveryState {
        var lastMuseUrl: String? = null
        var failedUrl: String? = null
        var errorInCurrentLoad: Boolean = false
        var retryAttempt: Int = 0
        var pendingRetry: Runnable? = null
        var errorToastShown: Boolean = false

        // Exact error-boundary page ("Something went wrong") episode state:
        // bounded reload attempts, watchdog grace clock, exhausted cooldown.
        var errorBoundaryAttempt: Int = 0
        var errorBoundaryFirstSeenMs: Long? = null
        var errorBoundaryExhaustedUntilMs: Long = 0L
        var errorBoundaryToastShown: Boolean = false
        var pendingErrorBoundaryRecheck: Runnable? = null
        var errorBoundaryProbeFailures: Int = 0
    }

    private val pageRecoveryByAccount = HashMap<String, PageRecoveryState>()

    private fun recoveryState(accountId: String): PageRecoveryState =
        pageRecoveryByAccount.getOrPut(accountId) { PageRecoveryState() }

    private fun rememberMuseUrl(accountId: String, url: String?) {
        // Only muse.ai pages are restorable; an external or auth-provider
        // URL must not replace the account's last chat location.
        if (isMuseOrigin(url)) {
            recoveryState(accountId).lastMuseUrl = url
        }
    }

    private fun cancelPendingRetry(state: PageRecoveryState) {
        state.pendingRetry?.let { mainHandler.removeCallbacks(it) }
        state.pendingRetry = null
    }

    private fun performRetryLoad(accountId: String, wv: WebView) {
        val state = recoveryState(accountId)
        state.errorInCurrentLoad = false
        // Load the failed URL explicitly: reload() on a WebView error page
        // can just re-show the error instead of retrying the navigation.
        val targetUrl = state.failedUrl?.takeIf { it.startsWith("https://") }
            ?: state.lastMuseUrl
        if (targetUrl != null) {
            wv.loadUrl(targetUrl)
        } else {
            wv.reload()
        }
    }

    private fun scheduleNetworkRetry(accountId: String, wv: WebView) {
        val state = recoveryState(accountId)
        // Duplicate error callbacks for one load must not burn the budget.
        if (state.pendingRetry != null) return
        if (state.retryAttempt >= NETWORK_RETRY_DELAYS_MS.size) {
            if (accountId == activeAccountId && !state.errorToastShown) {
                state.errorToastShown = true
                onToast("Network error. Check your connection, then tap reload to try again.")
            }
            return
        }
        val delayMs = NETWORK_RETRY_DELAYS_MS[state.retryAttempt]
        state.retryAttempt += 1
        val retry = Runnable {
            state.pendingRetry = null
            if (warmViews[accountId] !== wv) return@Runnable
            // A background account stays on its error page until switch-back
            // (mountAndShowAccountView retries it then); do not reload a
            // paused page the user is not looking at.
            if (accountId != activeAccountId) return@Runnable
            performRetryLoad(accountId, wv)
        }
        state.pendingRetry = retry
        mainHandler.postDelayed(retry, delayMs)
    }

    /** Switch-back recovery: retry a stale error page now, with a fresh budget. */
    private fun retryFailedPageNow(accountId: String, wv: WebView) {
        val state = recoveryState(accountId)
        if (state.failedUrl == null) return
        cancelPendingRetry(state)
        state.retryAttempt = 0
        state.errorToastShown = false
        performRetryLoad(accountId, wv)
    }

    private fun cancelErrorBoundaryRecheck(state: PageRecoveryState) {
        state.pendingErrorBoundaryRecheck?.let { mainHandler.removeCallbacks(it) }
        state.pendingErrorBoundaryRecheck = null
    }

    /** Another flow is driving this account's page; never reload under it. */
    private fun isBusyForErrorRecovery(accountId: String): Boolean {
        if (accountId in networkPinnedAccountIds) return true
        if (transferCapture?.accountId == accountId) return true
        if (accountId == activeAccountId && isTransferOrSkillsBusy()) return true
        val botState = getLatestAccount(accountId)?.botState
        return botState == "working" || botState == "needs_auth"
    }

    private var errorWatchdogScheduled = false

    private val errorWatchdogRunnable = Runnable {
        errorWatchdogScheduled = false
        val accountId = activeAccountId ?: return@Runnable
        val wv = warmViews[accountId] ?: return@Runnable
        if (isAppForeground()) {
            probeErrorBoundary(accountId, wv, ErrorPageRecovery.Trigger.WATCHDOG)
        }
        scheduleErrorWatchdog()
    }

    private fun scheduleErrorWatchdog() {
        if (errorWatchdogScheduled) return
        errorWatchdogScheduled = true
        mainHandler.postDelayed(errorWatchdogRunnable, ErrorPageRecovery.WATCHDOG_INTERVAL_MS)
    }

    /**
     * App returned to the foreground: recover the exact error-boundary page
     * on the shown account immediately, however long the app was away, and
     * restart the foreground watchdog.
     */
    fun onAppForeground() {
        scheduleErrorWatchdog()
        val accountId = activeAccountId ?: return
        val wv = warmViews[accountId] ?: return
        mainHandler.postDelayed(
            { probeErrorBoundary(accountId, wv, ErrorPageRecovery.Trigger.SWITCH_BACK) },
            ErrorPageRecovery.SETTLE_MS,
        )
    }

    private fun probeErrorBoundaryDelayed(
        accountId: String,
        wv: WebView,
        trigger: ErrorPageRecovery.Trigger,
    ) {
        mainHandler.postDelayed(
            { probeErrorBoundary(accountId, wv, trigger) },
            ErrorPageRecovery.SETTLE_MS,
        )
    }

    /**
     * Probe the shown account for the exact error-boundary page and act on
     * the pure decision in [ErrorPageRecovery]: switch-back/retry reloads
     * immediately, the watchdog/page-loaded paths require the grace period,
     * protected/busy pages are never reloaded, and a healthy page clears
     * the episode (attempts, grace clock, cooldown, stale toast flag).
     */
    private fun probeErrorBoundary(
        accountId: String,
        wv: WebView,
        trigger: ErrorPageRecovery.Trigger,
    ) {
        if (accountId != activeAccountId || warmViews[accountId] !== wv) return
        if (!isMuseOrigin(wv.url)) return
        wv.evaluateJavascript(ErrorPageRecovery.PROBE_JS) { raw ->
            if (accountId != activeAccountId || warmViews[accountId] !== wv) return@evaluateJavascript
            val state = recoveryState(accountId)
            val probe = ErrorPageRecovery.parseProbe(raw)
            if (probe == null) {
                // The page did not answer the probe at all. A few
                // consecutive failures on the shown account mean dead JS,
                // not a healthy page: start bounded recovery (attempts +
                // cooldown still apply; never while a flow is busy).
                state.errorBoundaryProbeFailures += 1
                if (state.errorBoundaryProbeFailures >=
                    ErrorPageRecovery.PROBE_FAILURE_LIMIT &&
                    !isBusyForErrorRecovery(accountId) &&
                    state.errorBoundaryExhaustedUntilMs <= System.currentTimeMillis()
                ) {
                    state.errorBoundaryProbeFailures = 0
                    reloadErrorBoundaryPage(accountId, wv)
                }
                return@evaluateJavascript
            }
            state.errorBoundaryProbeFailures = 0
            if (probe.isHealthy) {
                state.errorBoundaryAttempt = 0
                state.errorBoundaryFirstSeenMs = null
                state.errorBoundaryExhaustedUntilMs = 0L
                state.errorBoundaryToastShown = false
                cancelErrorBoundaryRecheck(state)
                return@evaluateJavascript
            }
            val now = System.currentTimeMillis()
            val decision = ErrorPageRecovery.decide(
                probe = probe,
                isActive = true,
                busy = isBusyForErrorRecovery(accountId),
                firstSeenMs = state.errorBoundaryFirstSeenMs,
                exhaustedUntilMs = state.errorBoundaryExhaustedUntilMs,
                nowMs = now,
                trigger = trigger,
            )
            when (decision) {
                ErrorPageRecovery.Decision.WAIT,
                ErrorPageRecovery.Decision.PROTECTED,
                ErrorPageRecovery.Decision.COOLDOWN,
                ErrorPageRecovery.Decision.RELOAD -> {
                    // Keep the episode clock running across protected /
                    // cooldown sightings: stuck soft-protection flags age
                    // out against it, and a page still on the error
                    // boundary when a cooldown ends reloads promptly with
                    // a fresh attempt budget. Healthy clears it above.
                    if (state.errorBoundaryFirstSeenMs == null) {
                        state.errorBoundaryFirstSeenMs = now
                    }
                    if (decision == ErrorPageRecovery.Decision.RELOAD) {
                        reloadErrorBoundaryPage(accountId, wv)
                    }
                }
                ErrorPageRecovery.Decision.IGNORE -> {
                    // Healthy/other-page sightings end the episode.
                    state.errorBoundaryFirstSeenMs = null
                }
            }
        }
    }

    /**
     * One bounded recovery reload of the remembered chat URL, then a
     * re-check after the backoff for this attempt. After the attempt budget
     * is spent, surface a clear error once and cool down; the watchdog may
     * start a fresh bounded sequence only after the cooldown.
     */
    private fun reloadErrorBoundaryPage(accountId: String, wv: WebView) {
        val state = recoveryState(accountId)
        if (state.errorBoundaryAttempt >= NETWORK_RETRY_DELAYS_MS.size) {
            state.errorBoundaryAttempt = 0
            state.errorBoundaryExhaustedUntilMs =
                System.currentTimeMillis() + ErrorPageRecovery.EXHAUSTED_COOLDOWN_MS
            if (accountId == activeAccountId && !state.errorBoundaryToastShown) {
                state.errorBoundaryToastShown = true
                onToast(
                    "This account's page showed \"Something went wrong\" and could not " +
                        "recover after several tries. Check your connection, then tap reload."
                )
            }
            return
        }
        val delayMs = NETWORK_RETRY_DELAYS_MS[state.errorBoundaryAttempt]
        state.errorBoundaryAttempt += 1
        val target = state.lastMuseUrl
            ?: wv.url?.takeIf { isMuseOrigin(it) }
            ?: MUSE_HOME_URL
        wv.loadUrl(target)
        cancelErrorBoundaryRecheck(state)
        val recheck = Runnable {
            state.pendingErrorBoundaryRecheck = null
            probeErrorBoundary(accountId, wv, ErrorPageRecovery.Trigger.RETRY)
        }
        state.pendingErrorBoundaryRecheck = recheck
        mainHandler.postDelayed(recheck, delayMs + ErrorPageRecovery.SETTLE_MS)
    }

    val isMultiProfileSupported: Boolean =
        WebViewFeature.isFeatureSupported(WebViewFeature.MULTI_PROFILE)

    private val proxyManager = AccountProxyManager()
    private val downloadHelper = MediaDownloadHelper(context, proxyManager, onDownloadProgress)

    private fun uiLocale(): UiLocale = AppLang.resolve(currentSettings.language)

    val systemWebViewVersion: String
        get() = WebViewCompat.getCurrentWebViewPackage(context)?.versionName
            ?: "Unknown"

    // Fallback cookie vault when system WebView < 119 lacks native MULTI_PROFILE
    private val fallbackCookiesByAccount = HashMap<String, List<CookieSpec>>()
    private val activePopupDialogs = LinkedHashSet<Dialog>()
    private val recentDownloadUrls = HashMap<String, Long>()
    private var switchGeneration = 0L
    private val mainHandler = Handler(Looper.getMainLooper())
    private var injectGeneration = 0L

    /**
     * Armed Transfer download capture: while set, the next eligible download
     * started in [accountId]'s page (https via the profile's cookies/proxy,
     * or blob/data via the chunked bridge) is saved into [dir] in app
     * storage and reported through the callbacks instead of public storage.
     * The caller disarms it when the Transfer download stage ends.
     */
    private class TransferCapture(
        val accountId: String,
        val dir: File,
        val maxBytes: Long,
        val onCaptured: (File, String) -> Unit,
        val onFailed: (String) -> Unit,
    )

    private var transferCapture: TransferCapture? = null

    fun armTransferCapture(
        accountId: String,
        dir: File,
        maxBytes: Long,
        onCaptured: (File, String) -> Unit,
        onFailed: (String) -> Unit,
    ) {
        transferCapture = TransferCapture(accountId, dir, maxBytes, onCaptured, onFailed)
    }

    fun disarmTransferCapture() {
        transferCapture = null
    }

    /**
     * Accounts Muse Network is actively dispatching to. Pinned views are
     * exempt from LRU eviction and from background pausing, and stay
     * INVISIBLE (laid out, JS timers alive) instead of GONE while they work
     * in the background. The engine bounds how many accounts it pins by the
     * warm-view limit, so the pool only exceeds that limit by the active
     * account plus pinned network members.
     */
    private var networkPinnedAccountIds: Set<String> = emptySet()

    fun setNetworkPinnedAccountIds(ids: Set<String>) {
        networkPinnedAccountIds = ids
        for (id in ids) {
            if (id == activeAccountId) continue
            val wv = warmViews[id] ?: continue
            wv.visibility = View.INVISIBLE
            wv.onResume()
        }
    }

    fun warmAccountIds(): Set<String> = warmViews.keys.toSet()

    private val hostContainer = FrameLayout(context).apply {
        layoutParams = FrameLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.MATCH_PARENT,
        )
    }

    // LinkedHashMap in access-order gives clean LRU eviction
    private val warmViews = LinkedHashMap<String, WebView>(8, 0.75f, true)
    private var activeAccountId: String? = null
    private var currentSettings: AppSettings = AppSettings()
    private val bridgeScript: String by lazy {
        context.assets.open("muse_bridge.js").bufferedReader().use { it.readText() }
    }

    fun containerView(): FrameLayout = hostContainer

    fun updateSettings(settings: AppSettings) {
        val uaChanged = currentSettings.desktopUserAgent != settings.desktopUserAgent
        val darkChanged = currentSettings.darkMode != settings.darkMode
        currentSettings = settings
        val dark = isDarkModeEnabled()
        hostContainer.setBackgroundColor(if (dark) Color.parseColor("#141518") else Color.parseColor("#FAF8F4"))
        for ((_, wv) in warmViews) {
            pushAutoApproveFlags(wv)
            if (darkChanged) {
                applyDarkMode(wv, dark)
            }
            if (uaChanged) {
                applyUserAgent(wv, settings.desktopUserAgent)
                wv.reload()
            }
        }
        evictExcessWarmViews()
    }

    private fun isDarkModeEnabled(): Boolean = when (currentSettings.darkMode) {
        "dark" -> true
        "light" -> false
        else -> (context.resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES
    }

    @Suppress("DEPRECATION")
    private fun applyDarkMode(wv: WebView, dark: Boolean) {
        wv.setBackgroundColor(if (dark) Color.parseColor("#141518") else Color.parseColor("#FAF8F4"))
        runCatching {
            if (WebViewFeature.isFeatureSupported(WebViewFeature.ALGORITHMIC_DARKENING)) {
                WebSettingsCompat.setAlgorithmicDarkeningAllowed(wv.settings, dark)
            } else if (WebViewFeature.isFeatureSupported(WebViewFeature.FORCE_DARK)) {
                WebSettingsCompat.setForceDark(
                    wv.settings,
                    if (dark) WebSettingsCompat.FORCE_DARK_ON else WebSettingsCompat.FORCE_DARK_OFF,
                )
            }
        }
        wv.evaluateJavascript(
            "window.__museDarkModeEnabled = $dark; if (typeof window.__museApplyDarkTheme === 'function') { window.__museApplyDarkTheme($dark); }",
            null,
        )
    }

    fun showAccount(account: AccountRecord, reloadIfExisting: Boolean = false) {
        val prevId = activeAccountId
        if (prevId != account.id) {
            ++injectGeneration
        }
        if (!isMultiProfileSupported && prevId != account.id) {
            // Snapshot previous account's cookies (if any) and swap global CookieManager asynchronously
            // INSIDE removeAllCookies callback (also handles prevId == null on fresh import/delete).
            if (prevId != null) {
                val prevStub = AccountRecord(id = prevId, alias = "")
                fallbackCookiesByAccount[prevId] = exportCookiesFromProfile(prevStub)
                destroyWebView(prevId)
            }
            destroyWebView(account.id)
            activeAccountId = account.id
            val gen = ++switchGeneration
            val cm = CookieManager.getInstance()
            WebStorage.getInstance().deleteAllData()
            cm.removeAllCookies {
                if (gen != switchGeneration || activeAccountId != account.id) return@removeAllCookies
                val saved = fallbackCookiesByAccount[account.id].orEmpty()
                for (c in saved) {
                    val (url, header) = CookieParser.toSetCookiePair(c) ?: continue
                    cm.setCookie(url, header)
                }
                cm.flush()
                proxyManager.applyProxy(account.proxyUrl, uiLocale()) { ok, warning ->
                    if (!warning.isNullOrBlank()) onToast(warning)
                    if (!ok && !account.proxyUrl.isNullOrBlank()) return@applyProxy
                    if (gen != switchGeneration || activeAccountId != account.id) return@applyProxy
                    mountAndShowAccountView(account, reloadIfExisting)
                }
            }
            return
        }

        activeAccountId = account.id
        val gen = ++switchGeneration
        proxyManager.applyProxy(account.proxyUrl, uiLocale()) { ok, warning ->
            if (!warning.isNullOrBlank()) onToast(warning)
            if (!ok && !account.proxyUrl.isNullOrBlank()) return@applyProxy
            if (gen != switchGeneration || activeAccountId != account.id) return@applyProxy
            mountAndShowAccountView(account, reloadIfExisting)
        }
    }

    private fun mountAndShowAccountView(account: AccountRecord, reloadIfExisting: Boolean = false) {
        val existed = warmViews.containsKey(account.id)
        val target = warmViews[account.id] ?: createWebViewForAccount(account).also { wv ->
            warmViews[account.id] = wv
            hostContainer.addView(
                wv,
                FrameLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT,
                    ViewGroup.LayoutParams.MATCH_PARENT,
                ),
            )
            // A recreated (previously evicted) view reopens the account's
            // last muse.ai page, not the home page, so returning to an
            // idle account lands back in the same chat.
            val state = recoveryState(account.id)
            cancelPendingRetry(state)
            cancelErrorBoundaryRecheck(state)
            state.failedUrl = null
            state.errorInCurrentLoad = false
            state.retryAttempt = 0
            state.errorToastShown = false
            state.errorBoundaryAttempt = 0
            state.errorBoundaryFirstSeenMs = null
            state.errorBoundaryExhaustedUntilMs = 0L
            state.errorBoundaryToastShown = false
            state.errorBoundaryProbeFailures = 0
            wv.loadUrl(state.lastMuseUrl ?: MUSE_HOME_URL)
        }
        if (existed && reloadIfExisting) {
            val state = recoveryState(account.id)
            if (state.failedUrl != null) {
                retryFailedPageNow(account.id, target)
            } else {
                target.reload()
            }
        } else if (existed) {
            // Healthy warm pages (and any draft in them) are left untouched;
            // only a page stuck on a network error is retried on switch-back,
            // and the exact error-boundary page is recovered on switch-back
            // regardless of how long the account was away.
            retryFailedPageNow(account.id, target)
            probeErrorBoundaryDelayed(
                account.id, target, ErrorPageRecovery.Trigger.SWITCH_BACK,
            )
        }
        scheduleErrorWatchdog()

        for ((id, wv) in warmViews) {
            if (id == account.id) {
                wv.visibility = View.VISIBLE
                wv.onResume()
            } else {
                val bgAcc = getLatestAccount(id)
                // Keep JS timers and layout metrics alive for background accounts actively generating
                // so completion/approval notifications fire; pause immediately once idle.
                // Muse Network pinned accounts stay alive the same way while
                // their dispatched task runs, even between generations.
                if (bgAcc?.botState == "working" || id in networkPinnedAccountIds) {
                    wv.visibility = View.INVISIBLE
                    wv.onResume()
                } else {
                    wv.visibility = View.GONE
                    wv.onPause()
                }
            }
        }
        evictExcessWarmViews()
        pushAutoApproveFlags(target)
    }

    fun pauseIfBackgroundIdle(accountId: String) {
        if (accountId == activeAccountId) return
        // A Muse Network member mid-task must not be paused between polls.
        if (accountId in networkPinnedAccountIds) return
        val wv = warmViews[accountId] ?: return
        wv.visibility = View.GONE
        wv.onPause()
    }

    private fun isMuseOrigin(url: String?): Boolean {
        if (url.isNullOrBlank()) return false
        val uri = try {
            Uri.parse(url)
        } catch (_: Exception) {
            return false
        }
        val host = uri.host?.lowercase() ?: ""
        return uri.scheme == "https" && (host == "muse.ai" || host.endsWith(".muse.ai"))
    }

    /**
     * Extracts recent visible chat messages from the currently active Muse WebView
     * for Cross-Account Continue Handoff (strictly origin-locked to HTTPS muse.ai).
     */
    fun extractActiveTranscript(onResult: (String) -> Unit) {
        val wv = activeWebView()
        if (wv == null || !isMuseOrigin(wv.url)) {
            onResult("")
            return
        }
        wv.evaluateJavascript(
            "(function(){ try { return typeof window.__museExtractTranscript === 'function' ? window.__museExtractTranscript() : ''; } catch(_) { return ''; } })()"
        ) { raw ->
            val decoded = decodeJsStringResult(raw)
            onResult(decoded)
        }
    }

    /**
     * Inserts prompt text into the specified account's Muse composer (switching to it if needed),
     * retrying briefly while a freshly loaded WebView finishes hydrating. Strictly origin-locked to HTTPS muse.ai.
     */
    fun injectTextToAccount(account: AccountRecord, text: String, onDone: (Boolean) -> Unit) {
        if (activeAccountId != account.id) {
            showAccount(account)
        }
        val gen = ++injectGeneration
        val encodedArg = JsonPrimitive(text)
            .toString()
            .replace("\u2028", "\\u2028")
            .replace("\u2029", "\\u2029")
        val js = "(function(){ try { return typeof window.__museFillComposer === 'function' ? window.__museFillComposer($encodedArg) : false; } catch(_) { return false; } })()"

        fun attempt(remaining: Int) {
            if (gen != injectGeneration) return
            val wv = warmViews[account.id]
            if (wv == null) {
                if (remaining > 0) {
                    mainHandler.postDelayed({ attempt(remaining - 1) }, 450L)
                } else {
                    onDone(false)
                }
                return
            }
            if (!isMuseOrigin(wv.url)) {
                val curUrl = wv.url
                if (remaining > 0 && (curUrl.isNullOrBlank() || curUrl == "about:blank")) {
                    mainHandler.postDelayed({ attempt(remaining - 1) }, 450L)
                } else {
                    onDone(false)
                }
                return
            }
            wv.evaluateJavascript(js) { res ->
                if (gen != injectGeneration) return@evaluateJavascript
                if (res?.trim() == "true") {
                    onDone(true)
                } else if (remaining > 0) {
                    mainHandler.postDelayed({ attempt(remaining - 1) }, 500L)
                } else {
                    onDone(false)
                }
            }
        }

        mainHandler.postDelayed({ attempt(10) }, if (warmViews.containsKey(account.id)) 120L else 850L)
    }

    /**
     * Evaluates [js] in [accountId]'s warm WebView (strictly origin-locked
     * to HTTPS muse.ai) and reports the decoded string result, or null when
     * the view is missing, off-origin, or the script returned nothing.
     * Scripts used with this helper return a JSON string.
     */
    fun evaluateJsForAccount(accountId: String, js: String, onResult: (String?) -> Unit) {
        val wv = warmViews[accountId]
        if (wv == null || !isMuseOrigin(wv.url)) {
            onResult(null)
            return
        }
        wv.evaluateJavascript(js) { raw ->
            if (raw.isNullOrBlank() || raw == "null") {
                onResult(null)
            } else {
                onResult(decodeJsStringResult(raw))
            }
        }
    }

    fun isAccountActive(accountId: String): Boolean = activeAccountId == accountId

    fun hasWarmView(accountId: String): Boolean = warmViews.containsKey(accountId)

    fun accountPageUrl(accountId: String): String? = warmViews[accountId]?.url

    /**
     * Opens a fresh chat in [account] by navigating its page to the Muse
     * home URL (the new-chat composer), mirroring desktop Transfer. Returns
     * false while the account's WebView has not been created yet (proxy /
     * profile switch still in flight); callers poll and retry.
     */
    fun openNewChat(account: AccountRecord): Boolean {
        if (activeAccountId != account.id) {
            showAccount(account)
        }
        val wv = warmViews[account.id] ?: return false
        val state = recoveryState(account.id)
        cancelPendingRetry(state)
        state.failedUrl = null
        state.lastMuseUrl = MUSE_HOME_URL
        wv.loadUrl(MUSE_HOME_URL)
        return true
    }

    /**
     * Makes sure [account] has a warm WebView without switching the active
     * account, for Muse Network background dispatch. The view stays
     * INVISIBLE but resumed, so JS evaluation, composer injection, and
     * generation polling keep working while another account is on screen.
     * Returns false when background accounts cannot exist: without native
     * multi-profile support only the active account has a page (cookie
     * snapshot isolation), so callers must dispatch in the foreground.
     * Note the process-wide proxy override still reflects the active
     * account; the engine only background-dispatches accounts whose proxy
     * matches the active account's.
     */
    fun ensureBackgroundAccount(account: AccountRecord): Boolean {
        if (account.id == activeAccountId) {
            return warmViews.containsKey(account.id)
        }
        if (!isMultiProfileSupported) return false
        val existing = warmViews[account.id]
        if (existing != null) {
            existing.visibility = View.INVISIBLE
            existing.onResume()
            // A page stuck on a network error is retried, like switch-back.
            retryFailedPageNow(account.id, existing)
            return true
        }
        val wv = createWebViewForAccount(account)
        warmViews[account.id] = wv
        hostContainer.addView(
            wv,
            FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT,
            ),
        )
        wv.visibility = View.INVISIBLE
        wv.onResume()
        val state = recoveryState(account.id)
        cancelPendingRetry(state)
        state.failedUrl = null
        state.errorInCurrentLoad = false
        state.retryAttempt = 0
        state.errorToastShown = false
        wv.loadUrl(state.lastMuseUrl ?: MUSE_HOME_URL)
        evictExcessWarmViews()
        pushAutoApproveFlags(wv)
        return true
    }

    /**
     * Navigates [account]'s page to its dedicated Muse Network chat:
     * [chatUrl] when a previous dispatch recorded one (and it is still a
     * muse.ai URL), otherwise a fresh chat at the Muse home URL. Works for
     * the active account and for warm background accounts; returns false
     * when the account has no page and cannot get one in the background.
     * Navigating an already-open dedicated chat to itself is a no-op so a
     * member's accumulated project context is never reloaded away.
     */
    fun openNetworkChat(account: AccountRecord, chatUrl: String?): Boolean {
        if (account.id != activeAccountId && !ensureBackgroundAccount(account)) {
            return false
        }
        val wv = warmViews[account.id] ?: return false
        val target = chatUrl?.takeIf { isMuseOrigin(it) } ?: MUSE_HOME_URL
        val current = wv.url.orEmpty()
        val samePage = current.removeSuffix("/") == target.removeSuffix("/")
        if (!samePage) {
            val state = recoveryState(account.id)
            cancelPendingRetry(state)
            state.failedUrl = null
            state.lastMuseUrl = target
            wv.loadUrl(target)
        }
        return true
    }

    private fun decodeJsStringResult(raw: String?): String {
        if (raw.isNullOrBlank() || raw == "null") return ""
        return try {
            MuseJson.parseToJsonElement(raw).jsonPrimitive.content
        } catch (_: Exception) {
            raw.trim('"')
        }
    }

    fun reloadActive() {
        val accountId = activeAccountId ?: return
        val wv = activeWebView() ?: return
        // A manual reload earns a fresh recovery budget and clears any
        // exhausted cooldown/toast from the previous episode.
        recoveryState(accountId).apply {
            errorBoundaryAttempt = 0
            errorBoundaryFirstSeenMs = null
            errorBoundaryExhaustedUntilMs = 0L
            errorBoundaryToastShown = false
            errorBoundaryProbeFailures = 0
            cancelErrorBoundaryRecheck(this)
        }
        if (recoveryState(accountId).failedUrl != null) {
            retryFailedPageNow(accountId, wv)
        } else {
            wv.reload()
        }
    }

    fun goHomeActive() {
        val accountId = activeAccountId ?: return
        val wv = activeWebView() ?: return
        // Record home immediately so an eviction before the navigation
        // finishes does not resurrect the previous chat on return, and drop
        // any pending error retry aimed at the page being left.
        val state = recoveryState(accountId)
        cancelPendingRetry(state)
        state.failedUrl = null
        state.lastMuseUrl = MUSE_HOME_URL
        wv.loadUrl(MUSE_HOME_URL)
    }

    fun canActiveGoBack(): Boolean = activeWebView()?.canGoBack() == true

    fun goBackActive(): Boolean {
        val wv = activeWebView() ?: return false
        if (wv.canGoBack()) {
            wv.goBack()
            return true
        }
        return false
    }

    fun activeWebView(): WebView? = activeAccountId?.let { warmViews[it] }

    fun importCookiesToProfile(account: AccountRecord, cookies: List<CookieSpec>): Int {
        if (!isMultiProfileSupported) {
            fallbackCookiesByAccount[account.id] = cookies
            if (activeAccountId != account.id) {
                return cookies.count { CookieParser.toSetCookiePair(it) != null }
            }
        }
        val cm = cookieManagerFor(account)
        cm.setAcceptCookie(true)
        var written = 0
        for (c in cookies) {
            val (url, header) = CookieParser.toSetCookiePair(c) ?: continue
            cm.setCookie(url, header)
            written += 1
        }
        cm.flush()
        warmViews[account.id]?.reload()
        return written
    }

    fun exportCookiesFromProfile(account: AccountRecord): List<CookieSpec> {
        if (!isMultiProfileSupported && activeAccountId != account.id) {
            return fallbackCookiesByAccount[account.id].orEmpty()
        }
        val cm = cookieManagerFor(account)
        val dedup = LinkedHashMap<String, CookieSpec>()
        val seenMetaNames = HashSet<String>()
        for (url in CookieParser.EXPORT_URLS) {
            val host = Uri.parse(url).host ?: continue
            val domain = if (host.startsWith("www.")) ".${host.removePrefix("www.")}" else ".$host"
            val header = cm.getCookie(url) ?: continue
            for (spec in CookieParser.fromCookieHeaderForDomain(header, domain)) {
                if (domain == ".meta.com") {
                    seenMetaNames.add(spec.name)
                } else if (domain == ".auth.meta.com" && seenMetaNames.contains(spec.name)) {
                    continue
                }
                dedup["${spec.domain}|${spec.name}"] = spec
            }
        }
        return dedup.values.toList()
    }

    fun clearAccountSession(account: AccountRecord) {
        // A cleared session must restart at home, not restore the old chat:
        // cancel any pending retry now, forget the page state on destroy.
        pageRecoveryByAccount[account.id]?.let { cancelPendingRetry(it) }
        if (!isMultiProfileSupported) {
            fallbackCookiesByAccount.remove(account.id)
            destroyWebView(account.id, forgetPageState = true)
            if (activeAccountId == account.id) {
                val cm = CookieManager.getInstance()
                WebStorage.getInstance().deleteAllData()
                cm.removeAllCookies {
                    cm.flush()
                    if (activeAccountId == account.id) {
                        mountAndShowAccountView(account)
                    }
                }
            }
            return
        }
        val profile = ProfileStore.getInstance().getOrCreateProfile(account.profileName())
        profile.webStorage.deleteAllData()
        val cm = profile.cookieManager
        cm.removeAllCookies {
            cm.flush()
            destroyWebView(account.id, forgetPageState = true)
            if (activeAccountId == account.id) {
                mountAndShowAccountView(account)
            }
        }
    }

    fun deleteAccountProfile(account: AccountRecord) {
        destroyWebView(account.id, forgetPageState = true)
        val wasActive = activeAccountId == account.id
        if (wasActive) activeAccountId = null
        fallbackCookiesByAccount.remove(account.id)
        if (isMultiProfileSupported) {
            try {
                ProfileStore.getInstance().deleteProfile(account.profileName())
            } catch (_: Exception) {
                // Profile may not exist yet on disk
            }
        } else if (wasActive) {
            val cm = CookieManager.getInstance()
            WebStorage.getInstance().deleteAllData()
            cm.removeAllCookies(null)
            cm.flush()
        }
    }

    fun destroyAll() {
        errorWatchdogScheduled = false
        transferCapture = null
        networkPinnedAccountIds = emptySet()
        injectGeneration += 1
        mainHandler.removeCallbacksAndMessages(null)
        downloadHelper.cancelAll()
        proxyManager.shutdown()
        for (dlg in activePopupDialogs.toList()) {
            try {
                dlg.dismiss()
            } catch (_: Exception) {
            }
        }
        activePopupDialogs.clear()
        val ids = warmViews.keys.toList()
        for (id in ids) destroyWebView(id)
        pageRecoveryByAccount.clear()
        activeAccountId = null
    }

    private fun cookieManagerFor(account: AccountRecord): CookieManager {
        if (isMultiProfileSupported) {
            val profile: Profile = ProfileStore.getInstance().getOrCreateProfile(account.profileName())
            return profile.cookieManager
        }
        return CookieManager.getInstance()
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun createWebViewForAccount(account: AccountRecord): WebView {
        val wv = WebView(context)
        if (isMultiProfileSupported) {
            ProfileStore.getInstance().getOrCreateProfile(account.profileName())
            WebViewCompat.setProfile(wv, account.profileName())
        }

        configureWebViewSettings(wv, currentSettings.desktopUserAgent)

        val cm = cookieManagerFor(account)
        cm.setAcceptCookie(true)
        cm.setAcceptThirdPartyCookies(wv, true)

        MuseJsBridge(
            accountId = account.id,
            webView = wv,
            onStatusUpdate = onStatusUpdate,
            onQuotaUpdate = onQuotaUpdate,
            onAutoApproved = onAutoApproved,
            onDownloadChunk = { transferId, chunk ->
                downloadHelper.appendBlobChunk(transferId, chunk)
            },
            onDownloadEnd = { transferId, fileName, mimeType ->
                downloadHelper.finishBlobTransfer(transferId, fileName, mimeType, uiLocale(), onToast)
            },
            onDownloadError = { transferId, msg ->
                downloadHelper.failBlobTransfer(transferId, msg, uiLocale(), onToast)
            },
            onDownloadRequest = { url, fileName, mimeType ->
                val cd = fileName?.takeIf { it.isNotBlank() }?.let {
                    val safe = MediaDownloadHelper.sanitizeFileName(it)
                    "attachment; filename=\"$safe\""
                }
                enqueueDownload(wv, account, url, wv.settings.userAgentString, cd, mimeType)
            },
        ).attachTo(wv)

        wv.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView?, request: WebResourceRequest?): Boolean {
                val req = request ?: return false
                // Never block subframe (iframe) navigations such as embedded Muse Spaces or sandboxed previews
                if (!req.isForMainFrame) {
                    return false
                }
                val uri = req.url ?: return false
                val scheme = uri.scheme?.lowercase() ?: ""
                if (scheme == "http" || scheme == "https" || scheme == "about") {
                    return false
                }
                // Route blob:/data: link navigations directly into MediaDownloadHelper instead of swallowing them
                if (scheme == "blob" || scheme == "data") {
                    val target = view ?: wv
                    enqueueDownload(target, account, uri.toString(), target.settings.userAgentString, null, null)
                    return true
                }
                // Only allow explicit user-gesture mailto: links; block arbitrary intent:// / tel: / custom schemes
                if (req.hasGesture() && scheme == "mailto") {
                    return try {
                        context.startActivity(Intent(Intent.ACTION_VIEW, uri).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
                        true
                    } catch (_: Exception) {
                        true
                    }
                }
                return true
            }

            override fun onPageStarted(view: WebView?, url: String?, favicon: Bitmap?) {
                super.onPageStarted(view, url, favicon)
                val state = recoveryState(account.id)
                state.errorInCurrentLoad = false
                // A fresh navigation elsewhere (back, home, a link) supersedes
                // a pending retry of the previously failed page.
                if (url != null && url != state.failedUrl) {
                    cancelPendingRetry(state)
                }
                rememberMuseUrl(account.id, url)
            }

            override fun doUpdateVisitedHistory(view: WebView?, url: String?, isReload: Boolean) {
                super.doUpdateVisitedHistory(view, url, isReload)
                // Catches in-page (SPA) chat navigation, which never fires
                // onPageStarted, so eviction still restores the open chat.
                rememberMuseUrl(account.id, url)
            }

            override fun onReceivedError(
                view: WebView?,
                request: WebResourceRequest?,
                error: WebResourceError?,
            ) {
                super.onReceivedError(view, request, error)
                val target = view ?: return
                val req = request ?: return
                // Subresource failures (images, scripts, API calls) must
                // never trigger a page reload.
                if (!req.isForMainFrame) return
                val state = recoveryState(account.id)
                state.errorInCurrentLoad = true
                val failingUrl = req.url?.toString()
                if (!failingUrl.isNullOrBlank()) {
                    state.failedUrl = failingUrl
                    rememberMuseUrl(account.id, failingUrl)
                }
                val errorCode = error?.errorCode ?: WebViewClient.ERROR_UNKNOWN
                if (errorCode in RETRYABLE_NETWORK_ERRORS) {
                    scheduleNetworkRetry(account.id, target)
                } else if (account.id == activeAccountId && !state.errorToastShown) {
                    // Non-retryable main-frame failures (SSL, bad URL, ...)
                    // are surfaced once instead of retrying into a loop.
                    state.errorToastShown = true
                    onToast("Could not load this account's page. Tap reload to try again.")
                }
            }

            override fun onReceivedHttpError(
                view: WebView?,
                request: WebResourceRequest?,
                errorResponse: WebResourceResponse?,
            ) {
                super.onReceivedHttpError(view, request, errorResponse)
                val target = view ?: return
                val req = request ?: return
                if (!req.isForMainFrame) return
                // Only transient gateway/rate-limit statuses are retried;
                // other HTTP errors (401/403/404, ...) are left as served.
                val status = errorResponse?.statusCode ?: return
                if (status != 429 && status != 502 && status != 503 && status != 504) return
                val state = recoveryState(account.id)
                state.errorInCurrentLoad = true
                val failingUrl = req.url?.toString()
                if (!failingUrl.isNullOrBlank()) {
                    state.failedUrl = failingUrl
                    rememberMuseUrl(account.id, failingUrl)
                }
                scheduleNetworkRetry(account.id, target)
            }

            override fun onPageFinished(view: WebView?, url: String?) {
                super.onPageFinished(view, url)
                val target = view ?: return
                val state = recoveryState(account.id)
                if (!state.errorInCurrentLoad) {
                    // A successful main-frame load clears any stale error
                    // state and resets the retry budget for the next episode.
                    cancelPendingRetry(state)
                    state.failedUrl = null
                    state.retryAttempt = 0
                    state.errorToastShown = false
                    rememberMuseUrl(account.id, url)
                }
                if (url != null && url.startsWith("https://")) {
                    val host = Uri.parse(url).host?.lowercase() ?: ""
                    if (host == "muse.ai" || host.endsWith(".muse.ai")) {
                        val fresh = getLatestAccount(account.id) ?: account
                        injectTimezoneAndBridge(target, fresh)
                        // A load can "succeed" and still land on the
                        // error-boundary page; probe after a settle delay
                        // (grace-gated, so hydration is never raced).
                        if (account.id == activeAccountId) {
                            scheduleErrorWatchdog()
                            probeErrorBoundaryDelayed(
                                account.id, target,
                                ErrorPageRecovery.Trigger.PAGE_LOADED,
                            )
                        }
                    }
                }
            }
        }

        wv.webChromeClient = object : WebChromeClient() {
            override fun onProgressChanged(view: WebView?, newProgress: Int) {
                onPageProgress(account.id, newProgress)
            }

            override fun onShowFileChooser(
                webView: WebView?,
                filePathCallback: ValueCallback<Array<Uri>>,
                fileChooserParams: FileChooserParams,
            ): Boolean {
                onFileChooserRequest(filePathCallback, fileChooserParams)
                return true
            }

            override fun onPermissionRequest(request: PermissionRequest?) {
                val req = request ?: return
                val origin = req.origin
                val host = origin?.host?.lowercase() ?: ""
                val isMuseOrigin = origin?.scheme == "https" && (host == "muse.ai" || host.endsWith(".muse.ai"))
                val wantsAudio = req.resources?.contains(PermissionRequest.RESOURCE_AUDIO_CAPTURE) == true
                if (!isMuseOrigin || !wantsAudio) {
                    runCatching { req.deny() }
                    return
                }
                mainHandler.post { onAudioPermissionRequest(req) }
            }

            override fun onPermissionRequestCanceled(request: PermissionRequest?) {
                val req = request ?: return
                mainHandler.post { onAudioPermissionCanceled(req) }
            }

            override fun onCreateWindow(
                view: WebView?,
                isDialog: Boolean,
                isUserGesture: Boolean,
                resultMsg: Message?,
            ): Boolean {
                val transport = resultMsg?.obj as? WebView.WebViewTransport ?: return false
                val popup = createOAuthPopupWebView(account, view ?: wv)
                transport.webView = popup
                resultMsg.sendToTarget()
                return true
            }
        }

        wv.setDownloadListener { url, userAgent, contentDisposition, mimetype, _ ->
            enqueueDownload(wv, account, url, userAgent, contentDisposition, mimetype)
        }

        return wv
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun createOAuthPopupWebView(account: AccountRecord, hostWebView: WebView): WebView {
        val dialog = Dialog(context, android.R.style.Theme_DeviceDefault_Light_NoActionBar_Fullscreen)
        val popup = WebView(context)
        if (isMultiProfileSupported) {
            ProfileStore.getInstance().getOrCreateProfile(account.profileName())
            WebViewCompat.setProfile(popup, account.profileName())
        }
        configureWebViewSettings(popup, currentSettings.desktopUserAgent)
        val cm = cookieManagerFor(account)
        cm.setAcceptCookie(true)
        cm.setAcceptThirdPartyCookies(popup, true)

        popup.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView?, request: WebResourceRequest?): Boolean {
                val req = request ?: return false
                if (!req.isForMainFrame) return false
                val uri = req.url ?: return false
                val host = uri.host?.lowercase() ?: ""
                val path = uri.path?.lowercase() ?: ""
                val isMuseSpaceOrApp = uri.scheme == "https" &&
                    (host == "muse.ai" || host.endsWith(".muse.ai")) &&
                    !path.startsWith("/login") &&
                    !path.startsWith("/auth") &&
                    !path.startsWith("/oauth") &&
                    !path.startsWith("/api/auth") &&
                    !path.contains("/callback")
                if (isMuseSpaceOrApp) {
                    hostWebView.loadUrl(uri.toString())
                    runCatching { dialog.dismiss() }
                    return true
                }
                return false
            }
        }
        popup.webChromeClient = object : WebChromeClient() {
            override fun onCloseWindow(window: WebView?) {
                dialog.dismiss()
                popup.destroy()
            }
        }
        popup.setDownloadListener { url, userAgent, contentDisposition, mimetype, _ ->
            enqueueDownload(hostWebView, account, url, userAgent, contentDisposition, mimetype)
            runCatching { dialog.dismiss() }
        }
        dialog.setContentView(popup)
        activePopupDialogs.add(dialog)
        dialog.setOnDismissListener {
            activePopupDialogs.remove(dialog)
            try {
                popup.stopLoading()
                popup.destroy()
            } catch (_: Exception) {
            }
        }
        dialog.show()
        return popup
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun configureWebViewSettings(wv: WebView, desktopUa: Boolean) {
        wv.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            databaseEnabled = true
            setSupportMultipleWindows(true)
            javaScriptCanOpenWindowsAutomatically = true
            allowFileAccess = false
            allowContentAccess = false
            mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
            mediaPlaybackRequiresUserGesture = false
            loadWithOverviewMode = true
            useWideViewPort = true
            builtInZoomControls = false
            displayZoomControls = false
        }
        applyUserAgent(wv, desktopUa)
        applyDarkMode(wv, isDarkModeEnabled())
    }

    private fun applyUserAgent(wv: WebView, desktopUa: Boolean) {
        if (desktopUa) {
            wv.settings.userAgentString = DESKTOP_CHROME_UA
        } else {
            val defaultUa = WebSettings.getDefaultUserAgent(context)
            // Remove `; wv` token so Meta / Google OAuth does not reject Android WebView sign-in
            wv.settings.userAgentString = defaultUa.replace("; wv)", ")").replace("Version/4.0 ", "")
        }
    }

    private fun injectTimezoneAndBridge(wv: WebView, account: AccountRecord) {
        pushAutoApproveFlags(wv)
        applyDarkMode(wv, isDarkModeEnabled())
        val tz = account.timezone?.trim().orEmpty()
        if (tz.isNotEmpty() && tz.matches(Regex("^[A-Za-z0-9_+\\-/]{1,64}$"))) {
            val tzJs = """
                (function(){
                  try {
                    const orig = Intl.DateTimeFormat.prototype.resolvedOptions;
                    Intl.DateTimeFormat.prototype.resolvedOptions = function() {
                      const r = orig.apply(this, arguments);
                      r.timeZone = "$tz";
                      return r;
                    };
                  } catch(_) {}
                })();
            """.trimIndent()
            wv.evaluateJavascript(tzJs, null)
        }
        wv.evaluateJavascript(bridgeScript, null)
    }

    private fun pushAutoApproveFlags(wv: WebView) {
        val js = """
            window.__museAutoApproveEnabled = ${currentSettings.autoApproveEnabled};
            window.__museAutoApprovePreferAlways = ${currentSettings.autoApprovePreferAlways};
            window.__museAutoApproveAllTools = ${currentSettings.autoApproveAllTools};
        """.trimIndent()
        wv.evaluateJavascript(js, null)
    }

    private fun enqueueDownload(
        wv: WebView,
        account: AccountRecord,
        url: String,
        userAgent: String,
        contentDisposition: String?,
        mimetype: String?,
    ) {
        val now = System.currentTimeMillis()
        recentDownloadUrls.entries.removeAll { now - it.value > 5_000L }
        val prevAt = recentDownloadUrls[url]
        if (prevAt != null && now - prevAt < 2_500L) {
            return
        }
        recentDownloadUrls[url] = now

        val fresh = getLatestAccount(account.id) ?: account
        val locale = uiLocale()
        // Transfer capture claims only downloads that could be the export
        // file: a known file name must end in .zip/.md; an unknown name
        // (preview download controls often carry none) is still captured.
        val knownName = MediaDownloadHelper.parseFilenameFromContentDisposition(contentDisposition)
        val capture = transferCapture?.takeIf { cap ->
            cap.accountId == account.id &&
                (knownName == null ||
                    knownName.endsWith(".zip", ignoreCase = true) ||
                    knownName.endsWith(".md", ignoreCase = true))
        }
        when {
            url.startsWith("https://") -> {
                val cm = cookieManagerFor(fresh)
                downloadHelper.downloadHttpsUrl(
                    url = url,
                    proxyUrl = fresh.proxyUrl,
                    cookieProvider = { targetUrl -> cm.getCookie(targetUrl) },
                    userAgent = userAgent,
                    contentDisposition = contentDisposition,
                    declaredMime = mimetype,
                    locale = locale,
                    onToast = onToast,
                    captureDir = capture?.dir,
                    maxBytes = capture?.maxBytes ?: Long.MAX_VALUE,
                    onCaptured = capture?.onCaptured,
                    onCaptureFailed = capture?.onFailed,
                )
            }
            url.startsWith("blob:") || url.startsWith("data:") -> {
                val pageUri = runCatching { Uri.parse(wv.url ?: "") }.getOrNull()
                val pageHost = pageUri?.host?.lowercase() ?: ""
                if (pageUri?.scheme != "https" || (pageHost != "muse.ai" && !pageHost.endsWith(".muse.ai"))) {
                    if (capture != null) {
                        capture.onFailed("Blob downloads are only supported on muse.ai pages")
                    } else {
                        onToast(
                            "Blob downloads are only supported on muse.ai pages"
                        )
                    }
                    return
                }
                val suggestedName = MediaDownloadHelper.parseFilenameFromContentDisposition(contentDisposition)
                val transferId = downloadHelper.registerBlobTransfer(
                    suggestedName,
                    mimetype,
                    locale,
                    onToast,
                    captureDir = capture?.dir,
                    maxBytes = capture?.maxBytes ?: Long.MAX_VALUE,
                    onCaptured = capture?.onCaptured,
                    onCaptureFailed = capture?.onFailed,
                )
                val argsJson = listOf(
                    JsonPrimitive(transferId).toString(),
                    JsonPrimitive(url).toString(),
                    JsonPrimitive(suggestedName ?: "").toString(),
                    JsonPrimitive(mimetype ?: "").toString(),
                ).joinToString(", ")
                val js = """
                    (function(){
                      if (typeof window.__museExportBlobDownload === "function") {
                        window.__museExportBlobDownload($argsJson);
                      } else if (window.MuseAndroidBridge && typeof window.MuseAndroidBridge.postMessage === "function") {
                        window.MuseAndroidBridge.postMessage(JSON.stringify({ type: "download_error", transferId: ${JsonPrimitive(transferId)}, message: "Page bridge not ready, please retry" }));
                      } else if (window.MuseAndroid && typeof window.MuseAndroid.reportDownloadError === "function") {
                        window.MuseAndroid.reportDownloadError(${JsonPrimitive(transferId)}, "Page bridge not ready, please retry");
                      }
                    })();
                """.trimIndent()
                wv.evaluateJavascript(js, null)
            }
            else -> {
                if (capture != null) {
                    capture.onFailed("Unsupported download link scheme")
                } else {
                    onToast(
                        "Unsupported download link scheme"
                    )
                }
            }
        }
    }

    private fun evictExcessWarmViews() {
        val limit = currentSettings.maxWarmWebViews.coerceIn(1, 8)
        while (warmViews.size > limit) {
            // Never evict the active account or a Muse Network member with
            // a task in flight; if everything warm is protected the pool
            // temporarily exceeds the limit (bounded by network concurrency).
            val victimId = warmViews.keys.firstOrNull {
                it != activeAccountId && it !in networkPinnedAccountIds
            } ?: break
            destroyWebView(victimId)
        }
    }

    private fun destroyWebView(accountId: String, forgetPageState: Boolean = false) {
        val wv = warmViews.remove(accountId)
        if (forgetPageState) {
            pageRecoveryByAccount.remove(accountId)?.let {
                cancelPendingRetry(it)
                cancelErrorBoundaryRecheck(it)
            }
        } else if (wv != null) {
            // Eviction must not lose the account's place: remember the
            // current muse.ai page (the open chat) for the recreated view,
            // and drop any retry aimed at the view being destroyed. A
            // recorded failedUrl survives, so switch-back still recovers.
            rememberMuseUrl(accountId, wv.url)
            pageRecoveryByAccount[accountId]?.let {
                cancelPendingRetry(it)
                cancelErrorBoundaryRecheck(it)
                it.errorBoundaryFirstSeenMs = null
            }
        }
        if (wv == null) return
        try {
            wv.onPause()
            wv.stopLoading()
            hostContainer.removeView(wv)
            if (WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
                WebViewCompat.removeWebMessageListener(wv, MuseJsBridge.WEB_MESSAGE_OBJ)
            } else {
                wv.removeJavascriptInterface(MuseJsBridge.LEGACY_JS_OBJ)
            }
            wv.destroy()
        } catch (_: Exception) {
        }
    }
}
