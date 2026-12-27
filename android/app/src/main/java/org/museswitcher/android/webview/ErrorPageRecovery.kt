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
 * sequence cools down before another may start. Working / needs-auth /
 * draft / busy (Transfer, Skills attach, Muse Network) pages are protected
 * and never reloaded.
 */
object ErrorPageRecovery {

    /** Foreground watchdog grace before reloading a newly seen error page. */
    const val GRACE_MS: Long = 8_000L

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

        /** Error page, but working / needs-auth / draft / busy: never reload. */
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
        if (probe.isProtected || busy) return Decision.PROTECTED
        if (probe.readyState == "loading") return Decision.IGNORE
        if (exhaustedUntilMs > nowMs) return Decision.COOLDOWN
        return when (trigger) {
            Trigger.SWITCH_BACK, Trigger.RETRY -> Decision.RELOAD
            Trigger.WATCHDOG, Trigger.PAGE_LOADED ->
                if (firstSeenMs != null && nowMs - firstSeenMs >= GRACE_MS) {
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
          return type !== 'email' && type !== 'password' && type !== 'search';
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
        out.hasChat = Array.from(
          document.querySelectorAll('[data-message-author-role], article, [data-testid*="message" i]')
        ).some((el) => ((el.innerText || el.textContent || '').trim().length >= 2));
        try {
          out.needsAuth = Boolean(
            (typeof window.__museHasPendingApproval === 'function' && window.__museHasPendingApproval()) ||
            (typeof window.__museFindAuthPrompt === 'function' && window.__museFindAuthPrompt())
          );
        } catch (_) {}
        if (!out.needsAuth) {
          out.working = Array.from(
            document.querySelectorAll('button[aria-label*="Stop" i], button[data-testid*="stop" i], [aria-busy="true"]')
          ).some((el) => isVisible(el));
        }
        out.isAuthPage = !isMuse || /^\/(login|signin|signup|auth|blocked)\b/.test(path) ||
          (!out.hasComposer &&
            Boolean(document.querySelector('input[type="email"], input[name="email"], input[autocomplete="email"], input[autocomplete="username"], input[autocomplete="one-time-code"]')) &&
            /log in|sign in|continue with/i.test(bodyText.slice(0, 2000)));
        out.errorBoundary = isMuse && !out.hasComposer && !out.hasChat &&
          bodyText.length > 0 && bodyText.length <= 300 &&
          /(?:^|\n)\s*(?:Something went wrong|Application Error)\s*[.!?]?\s*(?:\n|$)/i.test(bodyText);
      } catch (_) {}
      return JSON.stringify(out);
    })();
    """
}
