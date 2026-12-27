package org.museswitcher.android.ui

import java.util.Locale

/** The app UI is English-only. */
enum class UiLocale { ENGLISH }

/**
 * English-only locale resolution. The persisted settings.language value is
 * still decoded for backward compatibility, but every stored value
 * (including legacy non-English preferences) and every system locale
 * normalize to English.
 */
object AppLang {
    @Suppress("UNUSED_PARAMETER")
    fun resolve(languagePref: String, systemLocale: Locale = Locale.getDefault()): UiLocale =
        UiLocale.ENGLISH
}
