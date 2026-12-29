package org.museswitcher.android.data

import org.museswitcher.android.ui.UiLocale

import kotlinx.serialization.ExperimentalSerializationApi
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNames

val MuseJson = Json {
    ignoreUnknownKeys = true
    encodeDefaults = true
    prettyPrint = false
    coerceInputValues = true
}

@Serializable
data class QuotaInfo(
    val usedPercent: Int? = null,
    val remainingPercent: Int? = null,
    val resetText: String? = null,
    val planName: String? = null,
    val extraRemainingPercent: Int? = null,
    val updatedAtMs: Long = 0L,
)

@Serializable
data class AccountRecord(
    val id: String,
    val alias: String,
    val email: String? = null,
    val note: String = "",
    val tags: List<String> = emptyList(),
    val pinned: Boolean = false,
    val timezone: String? = null,
    val proxyUrl: String? = null,
    val avatarColor: String = "#0064E0",
    val createdAtMs: Long = System.currentTimeMillis(),
    val authState: String = "unknown", // "authenticated" | "ok" | "logged_out" | "unknown"
    val botState: String = "idle", // "idle" | "working" | "needs_auth"
    val quota: QuotaInfo? = null,
    val cookieExpiryMs: Long? = null,
) {
    /** Stable, filesystem-safe AndroidX WebView ProfileStore key */
    fun profileName(): String {
        val clean = id.replace(Regex("[^a-zA-Z0-9_-]"), "_")
        return "muse_acc_$clean"
    }
}

@OptIn(ExperimentalSerializationApi::class)
@Serializable
data class QuickPromptRecord(
    val id: String,
    val label: String,
    @JsonNames("text") val content: String = "",
)

val DEFAULT_QUICK_PROMPTS = listOf(
    QuickPromptRecord(
        id = "qp-summary",
        label = "Summarize",
        content = "Distill the above into 3-5 key conclusions and next action items.",
    ),
    QuickPromptRecord(
        id = "qp-polish",
        label = "Polish",
        content = "Rewrite the following text to be clearer, more natural, and more concise:",
    ),
    QuickPromptRecord(
        id = "qp-translate",
        label = "Translate",
        content = "Translate the following into natural, idiomatic English:",
    ),
    QuickPromptRecord(
        id = "qp-review",
        label = "Code Review",
        content = "Review the following plan or code as a senior engineer; list only high-priority risks and minimal-change suggestions:",
    ),
)

/** True when text contains Han or Hangul (legacy pre-English-only copy). */
fun containsCjk(text: String): Boolean = text.any { c ->
    c in '\u4e00'..'\u9fff' || c in '\u3400'..'\u4dbf' || c in '\uac00'..'\ud7a3'
}

/** English replacements for every quick-prompt id ever seeded by default. */
val LEGACY_QUICK_PROMPT_REPLACEMENTS: List<QuickPromptRecord> = DEFAULT_QUICK_PROMPTS + listOf(
    QuickPromptRecord("qp-verify", "Verify sources", "Verify the key facts and data sources in the above conclusions one by one, and flag anything uncertain:"),
    QuickPromptRecord("qp-table", "Convert to a table", "Organize the above information into a structured Markdown comparison table highlighting the differences and conclusions:"),
    QuickPromptRecord("qp-continue", "Go deeper", "Continue developing the current line of thinking in detail, adding an actionable plan and potential risks:"),
    QuickPromptRecord("qp-deep", "Go deeper", "Based on the conclusion just reached, analyze the underlying causes, potential risks, and actionable options in greater depth."),
)

// English-only UI: user-created prompts are used exactly as stored and
// backups stay portable. Built-in prompts persisted by older versions
// (bilingual labels, or Chinese/Korean copy under a known default id) are
// migrated to the current English defaults; custom prompts never change.
@Suppress("UNUSED_PARAMETER")
fun QuickPromptRecord.localizedFor(locale: UiLocale): QuickPromptRecord {
    val englishDefault = LEGACY_QUICK_PROMPT_REPLACEMENTS.firstOrNull { it.id == id } ?: return this
    return if (label.endsWith(" / ${englishDefault.label}") || containsCjk(label) || containsCjk(content)) {
        englishDefault
    } else {
        this
    }
}

/** Migrates legacy seeded quick prompts to English; custom ones untouched. */
fun migrateLegacyQuickPrompts(prompts: List<QuickPromptRecord>): List<QuickPromptRecord> =
    prompts.map { it.localizedFor(UiLocale.ENGLISH) }

@Serializable
data class CookieSpec(
    val name: String,
    val value: String,
    val domain: String = ".muse.ai",
    val path: String = "/",
    val secure: Boolean = true,
    val httpOnly: Boolean = false,
    val sameSite: String? = null,
    val expirationDate: Double? = null,
    val hostOnly: Boolean? = null,
    val session: Boolean? = null,
)

@Serializable
data class BackupSummary(
    val accountCount: Int = 0,
    val cookieAccountCount: Int = 0,
    val groupCount: Int = 0,
    val skillCount: Int = 0,
    val pluginCount: Int = 0,
)

@Serializable
data class BackupEnvelope(
    val format: String = BackupCrypto.BACKUP_FORMAT,
    val version: Int = 1,
    val kdf: String = "pbkdf2-sha256",
    val iterations: Int = BackupCrypto.PBKDF2_ITERATIONS,
    val cipher: String = "AES-256-GCM",
    val salt: String,
    val iv: String,
    val tag: String,
    val ciphertext: String,
    val exportedAtMs: Long = System.currentTimeMillis(),
    val summary: BackupSummary = BackupSummary(),
)

/**
 * Mirrors desktop BackupPayload (camelCase). Desktop-only collections
 * (groupChats / externalAgents / skills / plugins) are preserved as raw JSON
 * elements when present or ignored safely on Android.
 */
@Serializable
data class BackupPayload(
    val version: Int = 1,
    val exportedAtMs: Long = System.currentTimeMillis(),
    val accounts: List<BackupAccountDto> = emptyList(),
    val accountCookies: Map<String, List<CookieSpec>> = emptyMap(),
    val quickPrompts: List<QuickPromptRecord> = emptyList(),
    val groupChats: List<JsonElement> = emptyList(),
    val externalAgents: List<JsonElement> = emptyList(),
    val museCodeProviders: List<JsonElement> = emptyList(),
    val skills: List<JsonElement> = emptyList(),
    val plugins: List<JsonElement> = emptyList(),
    val siteAdapterOverrides: List<JsonElement> = emptyList(),
)

@Serializable
data class BackupAccountDto(
    val id: String,
    val alias: String,
    val email: String? = null,
    val note: String = "",
    val tags: List<String> = emptyList(),
    val pinned: Boolean = false,
    val timezone: String? = null,
    val proxyUrl: String? = null,
    val createdAtMs: Long = System.currentTimeMillis(),
    val authState: String = "unknown",
)

@Serializable
data class WebDavConfig(
    val url: String = "",
    val username: String = "",
    val password: String = "",
    val filename: String = "muse-switcher-sync.musebackup",
)

@Serializable
data class AppSettings(
    val autoApproveEnabled: Boolean = false,
    val autoApprovePreferAlways: Boolean = true,
    val autoApproveAllTools: Boolean = false,
    val maxWarmWebViews: Int = 4,
    val desktopUserAgent: Boolean = false,
    val showBottomAccountBar: Boolean = false,
    val darkMode: String = "system", // "system" | "light" | "dark"
    val language: String = "en-US", // legacy persisted value; UI is English-only, any stored value decodes and normalizes to English
    val notificationsEnabled: Boolean = true,
    val autoCheckUpdates: Boolean = true,
    val quickPrompts: List<QuickPromptRecord> = DEFAULT_QUICK_PROMPTS,
    val webDav: WebDavConfig = WebDavConfig(),
)

@Serializable
data class DesktopBackupCollections(
    val groupChats: List<JsonElement> = emptyList(),
    val externalAgents: List<JsonElement> = emptyList(),
    val museCodeProviders: List<JsonElement> = emptyList(),
    val skills: List<JsonElement> = emptyList(),
    val plugins: List<JsonElement> = emptyList(),
    val siteAdapterOverrides: List<JsonElement> = emptyList(),
)

@Serializable
data class PersistedAppState(
    val activeAccountId: String? = null,
    val accounts: List<AccountRecord> = emptyList(),
    val settings: AppSettings = AppSettings(),
    val desktopCollections: DesktopBackupCollections = DesktopBackupCollections(),
    // On-device Skill Library, shared across account profiles. Mirrored into
    // desktopCollections.skills (raw JSON) on every change so .musebackup /
    // WebDAV sync keeps round-tripping with desktop.
    val skills: List<SkillRecord> = emptyList(),
    // Muse Network projects (account teams + task boards), persisted
    // on-device across restarts. Not part of the .musebackup payload yet.
    val networkProjects: List<NetworkProject> = emptyList(),
)

data class ReleaseUpdateInfo(
    val tagName: String,
    val version: String,
    val releaseNotes: String,
    val htmlUrl: String,
    val apkDownloadUrl: String?,
    val apkSha256: String?,
    val apkSha256Url: String?,
    val apkSizeBytes: Long = 0L,
    val hasUpdate: Boolean,
) {
    fun notes(): String = releaseNotes
}

@Serializable
internal data class GitHubReleaseDto(
    @SerialName("tag_name") val tagName: String = "",
    val body: String = "",
    @SerialName("html_url") val htmlUrl: String = "",
    val assets: List<GitHubAssetDto> = emptyList(),
)

@Serializable
internal data class GitHubAssetDto(
    val name: String = "",
    val size: Long = 0L,
    val digest: String? = null,
    @SerialName("browser_download_url") val browserDownloadUrl: String = "",
)
