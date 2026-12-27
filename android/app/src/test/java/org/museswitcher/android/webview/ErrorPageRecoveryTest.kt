package org.museswitcher.android.webview

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.museswitcher.android.webview.ErrorPageRecovery.Decision
import org.museswitcher.android.webview.ErrorPageRecovery.Probe
import org.museswitcher.android.webview.ErrorPageRecovery.Trigger

class ErrorPageRecoveryTest {

    // Screenshot DOM: body is exactly "Something went wrong", no composer,
    // no chat, no retry button.
    private val screenshotProbe = Probe(
        errorBoundary = true,
        hasComposer = false,
        hasChat = false,
        readyState = "complete",
        href = "https://muse.ai/",
    )

    private fun decide(
        probe: Probe = screenshotProbe,
        isActive: Boolean = true,
        busy: Boolean = false,
        firstSeenMs: Long? = null,
        exhaustedUntilMs: Long = 0L,
        nowMs: Long = 100_000L,
        trigger: Trigger = Trigger.SWITCH_BACK,
    ): Decision = ErrorPageRecovery.decide(
        probe, isActive, busy, firstSeenMs, exhaustedUntilMs, nowMs, trigger,
    )

    @Test
    fun screenshotPageReloadsImmediatelyOnSwitchBack() {
        assertEquals(Decision.RELOAD, decide())
        assertEquals(Decision.RELOAD, decide(trigger = Trigger.RETRY))
    }

    @Test
    fun watchdogWaitsOutGracePeriod() {
        assertEquals(Decision.WAIT, decide(trigger = Trigger.WATCHDOG))
        assertEquals(
            Decision.WAIT,
            decide(
                trigger = Trigger.WATCHDOG,
                firstSeenMs = 100_000L,
                nowMs = 100_000L + ErrorPageRecovery.GRACE_MS - 1,
            ),
        )
        assertEquals(
            Decision.RELOAD,
            decide(
                trigger = Trigger.WATCHDOG,
                firstSeenMs = 100_000L,
                nowMs = 100_000L + ErrorPageRecovery.GRACE_MS,
            ),
        )
        assertEquals(Decision.WAIT, decide(trigger = Trigger.PAGE_LOADED))
    }

    @Test
    fun healthyChatContainingPhraseIsIgnored() {
        // A chat merely containing the phrase keeps its composer and chat
        // nodes, so the probe never flags the error boundary.
        val healthy = Probe(
            errorBoundary = false,
            hasComposer = true,
            hasChat = true,
            readyState = "complete",
            href = "https://muse.ai/chat/1",
        )
        assertTrue(healthy.isHealthy)
        assertEquals(Decision.IGNORE, decide(probe = healthy))
        assertEquals(Decision.IGNORE, decide(probe = healthy, trigger = Trigger.WATCHDOG))
    }

    @Test
    fun protectedAndBusyPagesAreNeverReloaded() {
        assertEquals(Decision.PROTECTED, decide(busy = true))
        assertEquals(Decision.PROTECTED, decide(probe = screenshotProbe.copy(working = true)))
        assertEquals(Decision.PROTECTED, decide(probe = screenshotProbe.copy(needsAuth = true)))
        assertEquals(Decision.PROTECTED, decide(probe = screenshotProbe.copy(draft = true)))
        assertEquals(Decision.PROTECTED, decide(probe = screenshotProbe.copy(isAuthPage = true)))
    }

    @Test
    fun cooldownAndBackgroundAndLoadingSuppressReload() {
        assertEquals(Decision.COOLDOWN, decide(exhaustedUntilMs = 200_000L))
        assertEquals(Decision.IGNORE, decide(isActive = false))
        assertEquals(
            Decision.IGNORE,
            decide(probe = screenshotProbe.copy(readyState = "loading")),
        )
    }

    @Test
    fun parseProbeRoundTripsScreenshotJson() {
        // evaluateJavascript delivers the JS string JSON-encoded.
        val raw = "\"{\\\"errorBoundary\\\":true,\\\"hasComposer\\\":false," +
            "\\\"hasChat\\\":false,\\\"working\\\":false,\\\"needsAuth\\\":false," +
            "\\\"draft\\\":false,\\\"isAuthPage\\\":false," +
            "\\\"readyState\\\":\\\"complete\\\",\\\"href\\\":\\\"https://muse.ai/\\\"}\""
        val probe = ErrorPageRecovery.parseProbe(raw)
        assertNotNull(probe)
        assertTrue(probe!!.errorBoundary)
        assertFalse(probe.hasComposer)
        assertEquals("complete", probe.readyState)
        assertEquals(Decision.RELOAD, decide(probe = probe))
        assertNull(ErrorPageRecovery.parseProbe(null))
        assertNull(ErrorPageRecovery.parseProbe("null"))
        assertNull(ErrorPageRecovery.parseProbe("not json"))
    }

    @Test
    fun probeJsClassifiesErrorBoundaryWithoutRetryButton() {
        val js = ErrorPageRecovery.PROBE_JS
        assertTrue(js.contains("Something went wrong"))
        assertTrue(js.contains("Application Error"))
        assertTrue(js.contains("errorBoundary"))
        // No retry-button corroboration may gate the classification.
        assertFalse(js.contains("Try again"))
        assertFalse(js.contains("hasRetryBtn"))
    }
}
