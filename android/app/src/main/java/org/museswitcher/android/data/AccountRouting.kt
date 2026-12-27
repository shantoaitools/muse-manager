package org.museswitcher.android.data

import org.museswitcher.android.ui.UiLocale

/**
 * Smart quota routing and cross-account Continue handoff helpers (pure Kotlin, JUnit-testable).
 */
object AccountRouting {
    private const val MAX_TRANSCRIPT_CHARS = 3600

    fun remainingQuotaPercent(account: AccountRecord): Int? {
        val q = account.quota ?: return null
        val direct = q.remainingPercent?.coerceIn(0, 100)
        if (direct != null) return direct
        val used = q.usedPercent?.coerceIn(0, 100)
        return used?.let { (100 - it).coerceIn(0, 100) }
    }

    /**
     * Picks the healthiest candidate account with the highest remaining quota,
     * skipping logged-out accounts and optionally the current account.
     */
    fun pickBestQuotaAccount(
        accounts: List<AccountRecord>,
        excludeId: String? = null,
    ): AccountRecord? {
        val candidates = accounts.filter { acc ->
            acc.id != excludeId && acc.authState != "logged_out"
        }
        if (candidates.isEmpty()) return null

        return candidates.maxWithOrNull(
            compareBy<AccountRecord>(
                { acc ->
                    val rem = remainingQuotaPercent(acc)
                    when {
                        rem != null && rem > 0 -> 2
                        rem == null -> 1
                        else -> 0
                    }
                },
                { acc -> remainingQuotaPercent(acc) ?: -1 },
                { acc -> if (acc.pinned) 1 else 0 },
                { acc -> -acc.createdAtMs },
            )
        )
    }

    /**
     * Wraps recent conversation context extracted from the source Muse WebView
     * into a concise handoff prompt ready for injection into the target account.
     */
    fun buildContinueHandoffPrompt(
        rawTranscript: String,
        sourceAlias: String,
        locale: UiLocale,
    ): String {
        val cleaned = rawTranscript
            .replace("\r\n", "\n")
            .replace(Regex("\n{3,}"), "\n\n")
            .trim()
        val clipped = if (cleaned.length > MAX_TRANSCRIPT_CHARS) {
            "…\n" + cleaned.takeLast(MAX_TRANSCRIPT_CHARS)
        } else {
            cleaned
        }
        val safeAlias = sourceAlias.trim().ifEmpty { "Muse" }
        return buildString {
            appendLine("[Continue Handoff from \"$safeAlias\"]")
            appendLine("Please pick up right where we left off based on the recent conversation context below:")
            appendLine()
            appendLine(clipped.ifEmpty {
                "(No recent messages captured — please continue my previous task.)"
            })
            appendLine()
            append("Please confirm you have the context and continue the next step directly.")
        }
    }
}
