package org.museswitcher.android.webview

import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.museswitcher.android.data.MuseJson

/**
 * Detection + recovery decision for the exact muse.ai error-boundary page:
 * a red (!) icon and "Something went wrong" (or "Application Error"), with
 * no composer, no chat, and NO retry button. It replaces the whole app, so
 * a short page whose own line is the error heading, with no composer and no
 * chat content, is that page even without a retry control. A healthy chat
 * merely containing the phrase keeps its composer/chat and never matches.
 *
 * Mirrors the desktop restore health probes (Windows RESTORE_HEALTH_PROBE_JS,
 * macOS restoreHealthProbeJs) and their bounded recovery policy: switch-back
 * recovery is immediate, the foreground watchdog requires a grace period of
 * repeated sightings, reloads are bounded with backoff, and an exhausted
 * sequence cools down before another may start. A draft / auth page /
 * page with a live composer or chat is never reloaded; working /
 * needs-auth / busy flags on the exact error page (no composer, no chat)
 * are stale by construction and age out instead of blocking forever.
 */
object ErrorPageRecovery {

    /** Foreground watchdog grace before reloading a newly seen error page. */
    const val GRACE_MS: Long = 4_500L

    /**
     * How long a working / needs-auth flag may veto recovery of the exact
     * error page. That page has no composer and no chat, so the flag is
     * necessarily stale (leftover aria-busy shell, stop button, approval
     * helper, or a stuck native bot-state) and must not block forever.
     * The probe already clears these flags on the exact page; this is the
     * native backstop.
     */
    const val STUCK_WORKING_MS: Long = 15_000L

    /** Same backstop for native busy flags (Transfer / Skills / Network). */
    const val STUCK_BUSY_MS: Long = 60_000L

    /** Consecutive unanswered watchdog probes before bounded recovery. */
    const val PROBE_FAILURE_LIMIT: Int = 3

    /** Cooldown after a bounded recovery sequence exhausts its attempts. */
    const val EXHAUSTED_COOLDOWN_MS: Long = 90_000L

    /** Watchdog probe cadence while an account is in the foreground. */
    const val WATCHDOG_INTERVAL_MS: Long = 5_000L

    /** Settle delay after a page load / switch-back before probing. */
    const val SETTLE_MS: Long = 1_200L

    enum class Trigger {
        /** Account just became foreground: recover immediately. */
        SWITCH_BACK,

        /** Periodic foreground watchdog: require the grace period. */
        WATCHDOG,

        /** Re-check after a recovery reload's backoff: no extra grace. */
        RETRY,

        /** First probe after a load finished: require the grace period. */
        PAGE_LOADED,
    }

    enum class Decision {
        /** Not the error-boundary page (healthy chat, loading, other page). */
        IGNORE,

        /** Error page, but protected (draft/auth, or soft flags not yet aged out). */
        PROTECTED,

        /** Error page seen; waiting out the grace period. */
        WAIT,

        /** A bounded sequence exhausted recently; cooling down. */
        COOLDOWN,

        RELOAD,
    }

    data class Probe(
        val errorBoundary: Boolean = false,
        val hasComposer: Boolean = false,
        val hasChat: Boolean = false,
        val working: Boolean = false,
        val needsAuth: Boolean = false,
        val draft: Boolean = false,
        val isAuthPage: Boolean = false,
        val readyState: String = "",
        val href: String = "",
    ) {
        val isProtected: Boolean
            get() = working || needsAuth || draft || isAuthPage

        /** Composer or chat present: the app shell is alive. */
        val isHealthy: Boolean
            get() = !errorBoundary && (hasComposer || hasChat)
    }

    /**
     * Pure recovery decision for one probe result. [attempt] is how many
     * recovery reloads this episode has already used; the caller bounds it
     * with its backoff table and reports exhaustion separately.
     */
    fun decide(
        probe: Probe,
        isActive: Boolean,
        busy: Boolean,
        firstSeenMs: Long?,
        exhaustedUntilMs: Long,
        nowMs: Long,
        trigger: Trigger,
    ): Decision {
        if (!isActive) return Decision.IGNORE
        if (!probe.errorBoundary) return Decision.IGNORE
        // Hard protection never expires: a typed draft, an auth/blocked
        // page, or a page whose composer/chat is still alive (a real
        // working chat merely containing the phrase).
        if (probe.draft || probe.isAuthPage || probe.hasComposer || probe.hasChat) {
            return Decision.PROTECTED
        }
        val episodeAgeMs = firstSeenMs?.let { nowMs - it }
        // Soft protection expires: working / needs-auth / busy on a page
        // with no composer and no chat cannot describe real work there.
        // The caller keeps firstSeenMs across Protected sightings so the
        // episode ages against it.
        if (probe.working || probe.needsAuth || busy) {
            val limit = if (busy) STUCK_BUSY_MS else STUCK_WORKING_MS
            if (episodeAgeMs == null || episodeAgeMs < limit) {
                return Decision.PROTECTED
            }
        }
        if (probe.readyState == "loading") {
            // Wait out the grace period with the episode clock running, so
            // a document stuck in "loading" on the error page reloads
            // instead of being ignored forever.
            if (episodeAgeMs == null || episodeAgeMs < GRACE_MS) {
                return Decision.WAIT
            }
        }
        if (exhaustedUntilMs > nowMs) return Decision.COOLDOWN
        return when (trigger) {
            Trigger.SWITCH_BACK, Trigger.RETRY -> Decision.RELOAD
            Trigger.WATCHDOG, Trigger.PAGE_LOADED ->
                if (episodeAgeMs != null && episodeAgeMs >= GRACE_MS) {
                    Decision.RELOAD
                } else {
                    Decision.WAIT
                }
        }
    }

    /** Parses the probe JS JSON string; null when unparseable. */
    fun parseProbe(raw: String?): Probe? {
        if (raw.isNullOrBlank() || raw == "null") return null
        return try {
            val inner = MuseJson.parseToJsonElement(raw).jsonPrimitive.content
            val obj = MuseJson.parseToJsonElement(inner).jsonObject
            fun flag(name: String): Boolean =
                obj[name]?.jsonPrimitive?.booleanOrNull == true
            fun text(name: String): String =
                obj[name]?.jsonPrimitive?.content ?: ""
            Probe(
                errorBoundary = flag("errorBoundary"),
                hasComposer = flag("hasComposer"),
                hasChat = flag("hasChat"),
                working = flag("working"),
                needsAuth = flag("needsAuth"),
                draft = flag("draft"),
                isAuthPage = flag("isAuthPage"),
                readyState = text("readyState"),
                href = text("href"),
            )
        } catch (_: Exception) {
            null
        }
    }

    /**
     * Health probe mirroring the desktop restore probes. Returns a JSON
     * string. Composer detection requires a visible, chat-sized textbox so
     * search/email fields cannot mask the error page; chat detection
     * requires real message nodes with text.
     */
    const val PROBE_JS: String = """
    (() => {
      const out = {
        href: '', readyState: '', errorBoundary: false, hasComposer: false,
        hasChat: false, working: false, needsAuth: false, draft: false,
        isAuthPage: false
      };
      try {
        out.href = location.href || '';
        out.readyState = document.readyState || '';
        const host = (location.hostname || '').toLowerCase();
        const path = (location.pathname || '').toLowerCase();
        const isMuse = host === 'muse.ai' || host.endsWith('.muse.ai');
        const bodyText = ((document.body && document.body.innerText) || '').trim();
        const isVisible = (el) => {
          try {
            if (!el || el.disabled) return false;
            const r = el.getBoundingClientRect();
            if (!r || r.width < 12 || r.height < 10) return false;
            if (typeof getComputedStyle === 'function') {
              const cs = getComputedStyle(el);
              if (cs.display === 'none' || cs.visibility === 'hidden') return false;
            }
            return true;
          } catch (_) { return false; }
        };
        const composers = Array.from(
          document.querySelectorAll('textarea, [contenteditable="true"], [role="textbox"]')
        ).filter((el) => {
          if (!isVisible(el)) return false;
          const r = el.getBoundingClientRect();
          if (r.width < 80 || r.height < 14) return false;
          if (el.closest && el.closest('header, nav')) return false;
          const type = ((el.getAttribute && el.getAttribute('type')) || '').toLowerCase();
          if (type === 'email' || type === 'password' || type === 'search') return false;
          const label = (((el.getAttribute &&
            (el.getAttribute('aria-label') || el.getAttribute('placeholder') ||
             el.getAttribute('aria-placeholder'))) || '') + '').toLowerCase();
          return !/\b(search|find|filter)\b/.test(label);
        });
        out.hasComposer = composers.length > 0;
        out.draft = composers.some((el) => {
          const raw = typeof el.value === 'string' ? el.value : (el.innerText || el.textContent || '');
          const text = String(raw).trim();
          if (!text) return false;
          const placeholder = ((el.getAttribute &&
            (el.getAttribute('aria-placeholder') || el.getAttribute('data-placeholder'))) || '').trim();
          return text !== placeholder;
        });
        const errorHeadingRe =
          /(?:^|\n)\s*(?:Something went wrong|Application Error)\b[^.!?\n]{0,80}[.!?]?\s*(?:\n|$)/i;
        // An <article> wrapping the error card itself is not chat content.
        out.hasChat = Array.from(
          document.querySelectorAll('[data-message-author-role], article, [data-testid*="message" i]')
        ).some((el) => {
          const text = ((el.innerText || el.textContent || '') + '').trim();
          return text.length >= 2 && !(text.length <= 300 && errorHeadingRe.test(text));
        });
        const hasAppChrome = Boolean(document.querySelector(
          '[data-hatch-avatar-host], nav a[href*="/settings"], a[href*="/spaces"], ' +
          'button[aria-label*="New chat" i]'));
        try {
          out.needsAuth = Boolean(
            (typeof window.__museHasPendingApproval === 'function' && window.__museHasPendingApproval()) ||
            (typeof window.__museFindAuthPrompt === 'function' && window.__museFindAuthPrompt())
          );
        } catch (_) {}
        if (!out.needsAuth) {
          out.working = Array.from(
            document.querySelectorAll('button[aria-label*="Stop" i], button[data-testid*="stop" i], [aria-busy="true"]')
          ).some((el) => {
            if (!isVisible(el)) return false;
            // A viewport-sized aria-busy shell left busy by the crash is
            // not a generation in progress.
            try {
              const r = el.getBoundingClientRect();
              const vw = window.innerWidth || 0;
              const vh = window.innerHeight || 0;
              if (vw > 0 && vh > 0 && r.width >= vw * 0.9 && r.height >= vh * 0.9) {
                return false;
              }
            } catch (_) {}
            return true;
          });
        }
        out.isAuthPage = !isMuse || /^\/(login|signin|signup|auth|blocked)\b/.test(path) ||
          (!out.hasComposer &&
            Boolean(document.querySelector('input[type="email"], input[name="email"], input[autocomplete="email"], input[autocomplete="username"], input[autocomplete="one-time-code"]')) &&
            /log in|sign in|continue with/i.test(bodyText.slice(0, 2000)));
        const headingText = Array.from(
          document.querySelectorAll('h1, h2, [role="heading"], [role="alert"]')
        ).map((el) => ((el.innerText || el.textContent || '') + '').trim())
          .filter(Boolean)
          .join('\n');
        const pageTextLen = Math.max(bodyText.length, headingText.length);
        out.errorBoundary = isMuse && !out.hasComposer && !out.hasChat &&
          pageTextLen > 0 &&
          (pageTextLen <= 300 || (pageTextLen <= 1000 && !hasAppChrome)) &&
          (errorHeadingRe.test(bodyText) || errorHeadingRe.test(headingText));
        if (out.errorBoundary) {
          // No composer and no chat: working/needs-auth flags are stale
          // leftovers and must not veto recovery. Draft is left as-is.
          out.working = false;
          out.needsAuth = false;
        }
      } catch (_) {}
      return JSON.stringify(out);
    })();
    """
}
