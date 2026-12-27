package org.museswitcher.android

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.museswitcher.android.data.BackupCrypto
import org.museswitcher.android.data.CookieParser
import org.museswitcher.android.data.DEFAULT_QUICK_PROMPTS
import org.museswitcher.android.data.QuickPromptRecord
import org.museswitcher.android.data.SkillRecord
import org.museswitcher.android.data.localizedFor
import org.museswitcher.android.data.migrateLegacyDefaultSkills
import org.museswitcher.android.data.migrateLegacyQuickPrompts
import org.museswitcher.android.data.WebDavConfig
import org.museswitcher.android.data.WebDavSync
import org.museswitcher.android.net.AccountProxyManager
import org.museswitcher.android.ui.AppLang
import org.museswitcher.android.ui.UiLocale
import java.util.Locale

class AppLangTest {
    @Test
    fun everyStoredPreferenceAndSystemLanguageNormalizesToEnglish() {
        // Legacy persisted values must still decode, but the UI is English-only.
        assertEquals(UiLocale.ENGLISH, AppLang.resolve("ko-KR", Locale.US))
        assertEquals(UiLocale.ENGLISH, AppLang.resolve("zh-CN", Locale.KOREA))
        assertEquals(UiLocale.ENGLISH, AppLang.resolve("en-US", Locale.KOREA))
        assertEquals(UiLocale.ENGLISH, AppLang.resolve("system", Locale.KOREA))
        assertEquals(UiLocale.ENGLISH, AppLang.resolve("system", Locale.CHINA))
        assertEquals(UiLocale.ENGLISH, AppLang.resolve("system", Locale.US))
        assertEquals(UiLocale.ENGLISH, AppLang.resolve("system", Locale.JAPAN))
        assertEquals(UiLocale.ENGLISH, AppLang.resolve("anything-else", Locale.CHINA))
    }

    @Test
    fun builtInQuickPromptsAreEnglishAndUnmodified() {
        val builtIn = DEFAULT_QUICK_PROMPTS.first()
        assertEquals("Summarize", builtIn.label)
        assertTrue(builtIn.content.contains("3-5"))
        assertEquals(builtIn, builtIn.localizedFor(UiLocale.ENGLISH))
        val customized = builtIn.copy(content = "My custom text")
        assertEquals(customized, customized.localizedFor(UiLocale.ENGLISH))
        // Unmodified built-in persisted by an older version migrates to English.
        val legacy = builtIn.copy(label = "Legacy / Summarize", content = "legacy content")
        assertEquals(builtIn, legacy.localizedFor(UiLocale.ENGLISH))
    }

    @Test
    fun legacyChineseDefaultsMigrateCustomUntouched() {
        // Legacy copy built from escapes so this file stays free of Han/Hangul.
        val zh = "\u6df1\u5ea6"
        val prompts = migrateLegacyQuickPrompts(
            listOf(
                QuickPromptRecord("qp-summary", zh, zh),
                QuickPromptRecord("qp-table", zh, zh),
                QuickPromptRecord("custom-1", zh, zh),
            ),
        )
        assertEquals("Summarize", prompts[0].label)
        assertEquals("Convert to a table", prompts[1].label)
        assertEquals(zh, prompts[2].label)
        val skills = migrateLegacyDefaultSkills(
            listOf(
                SkillRecord("skill-concise-cn", zh, "concise-cn", zh, zh, zh, enabled = false),
                SkillRecord("my-skill", zh, "my", zh, zh, zh),
            ),
        )
        assertEquals("concise-expression", skills[0].slug)
        assertEquals(false, skills[0].enabled)
        assertEquals(zh, skills[1].name)
    }

    @Test
    fun validationErrorsAreEnglish() {
        fun message(block: () -> Unit) = runCatching(block).exceptionOrNull()?.message.orEmpty()
        assertEquals("Cookie contents are empty", message { CookieParser.parseCookieInput("", UiLocale.ENGLISH) })
        assertTrue(message { AccountProxyManager.parseProxySpec("ftp://127.0.0.1:21", UiLocale.ENGLISH) }.contains("proxies"))
        assertTrue(message { BackupCrypto.decryptEnvelopeBytes(byteArrayOf(), "", UiLocale.ENGLISH) }.contains("decryption passphrase"))
        assertTrue(message { WebDavSync.resolveRemoteUrl(WebDavConfig(), UiLocale.ENGLISH) }.contains("server URL"))
    }
}
