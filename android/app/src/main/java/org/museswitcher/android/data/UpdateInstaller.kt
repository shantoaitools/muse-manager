package org.museswitcher.android.data

import org.museswitcher.android.ui.AppLang
import org.museswitcher.android.ui.UiLocale
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.core.content.FileProvider
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import org.museswitcher.android.BuildConfig
import java.io.File
import java.io.FileOutputStream
import java.security.MessageDigest
import java.util.concurrent.TimeUnit

/**
 * In-app APK updater with per-hop trusted host validation, mandatory SHA-256 verification
 * (preferring GitHub Releases' native `asset.digest` field with `.sha256` fallback),
 * and FileProvider system package installer launch.
 */
object UpdateInstaller {
    private const val MAX_REDIRECTS = 5
    private const val MAX_APK_BYTES = 100L * 1024L * 1024L
    private const val MAX_SHA_BYTES = 4096
    private val REDIRECT_CODES = setOf(301, 302, 303, 307, 308)

    enum class InstallOutcome {
        INSTALLER_LAUNCHED,
        PERMISSION_REQUIRED,
    }

    private val client: OkHttpClient = OkHttpClient.Builder()
        .connectTimeout(20, TimeUnit.SECONDS)
        .readTimeout(60, TimeUnit.SECONDS)
        .followRedirects(false)
        .followSslRedirects(false)
        .build()

    private fun executeTrustedGet(initialUrl: String, locale: UiLocale): Response {
        var currentUrl = initialUrl
        for (hop in 0..MAX_REDIRECTS) {
            require(WebDavSync.isTrustedReleaseDownloadUrl(currentUrl)) {
                "Untrusted update host blocked"
            }
            val req = Request.Builder()
                .url(currentUrl)
                .header("User-Agent", "MuseManagerAndroid/${BuildConfig.VERSION_NAME}")
                .build()
            val resp = client.newCall(req).execute()
            if (resp.code in REDIRECT_CODES) {
                val loc = resp.header("Location")?.trim().orEmpty()
                resp.close()
                if (loc.isEmpty()) {
                    throw IllegalStateException("Missing redirect location")
                }
                val resolved = resp.request.url.resolve(loc)?.toString()
                    ?: throw IllegalStateException("Invalid redirect URL")
                currentUrl = resolved
                continue
            }
            return resp
        }
        throw IllegalStateException("Too many redirects")
    }

    private fun resolveExpectedSha256(info: ReleaseUpdateInfo, locale: UiLocale): String {
        WebDavSync.parseGithubSha256Digest(info.apkSha256)?.let { return it }
        val shaUrl = info.apkSha256Url
            ?: throw IllegalStateException("Missing official SHA-256 digest; automatic installation stopped")
        executeTrustedGet(shaUrl, locale).use { resp ->
            if (!resp.isSuccessful) {
                throw IllegalStateException("Failed to fetch SHA-256 (HTTP ${resp.code})")
            }
            val stream = resp.body?.byteStream()
                ?: throw IllegalStateException("Empty SHA-256 file")
            val body = String(WebDavSync.readBoundedBytes(stream, MAX_SHA_BYTES, locale), Charsets.UTF_8)
            val first = body.trim().split(Regex("\\s+")).firstOrNull()
            return WebDavSync.parseGithubSha256Digest(first)
                ?: throw IllegalStateException("Invalid SHA-256 checksum format")
        }
    }

    /**
     * Downloads the APK to app cache, verifies its SHA-256 checksum, and returns the verified File.
     */
    suspend fun downloadAndVerifyApk(
        context: Context,
        info: ReleaseUpdateInfo,
        locale: UiLocale = AppLang.resolve("system"),
        onProgress: (Float) -> Unit,
    ): File = withContext(Dispatchers.IO) {
        val downloadUrl = info.apkDownloadUrl
            ?: throw IllegalStateException("No Android APK in this release")
        require(WebDavSync.isTrustedReleaseDownloadUrl(downloadUrl)) {
            "Untrusted APK download URL"
        }

        val expectedSha256 = resolveExpectedSha256(info, locale)

        val updatesDir = File(context.cacheDir, "updates").apply { mkdirs() }
        val finalApk = File(updatesDir, "muse-manager-update.apk")
        val tmpApk = File(updatesDir, "muse-manager-update.apk.tmp")
        tmpApk.delete()

        val md = MessageDigest.getInstance("SHA-256")
        try {
            executeTrustedGet(downloadUrl, locale).use { resp ->
                if (!resp.isSuccessful) {
                    throw IllegalStateException("APK download failed (HTTP ${resp.code})")
                }
                val body = resp.body ?: throw IllegalStateException("Empty download response")
                val expectedTotal = maxOf(body.contentLength(), info.apkSizeBytes)
                if (expectedTotal > MAX_APK_BYTES) {
                    throw IllegalStateException("APK exceeds 100MB safety limit")
                }
                var downloaded = 0L
                var lastProgressAtMs = 0L
                var lastProgressPct = 0f
                val buf = ByteArray(32 * 1024)
                body.byteStream().use { input ->
                    FileOutputStream(tmpApk).use { out ->
                        while (true) {
                            val n = input.read(buf)
                            if (n <= 0) break
                            downloaded += n
                            if (downloaded > MAX_APK_BYTES) {
                                throw IllegalStateException("APK exceeds 100MB safety limit")
                            }
                            out.write(buf, 0, n)
                            md.update(buf, 0, n)
                            if (expectedTotal > 0L) {
                                val pct = (downloaded.toFloat() / expectedTotal.toFloat()).coerceIn(0.02f, 0.98f)
                                val now = System.currentTimeMillis()
                                if (now - lastProgressAtMs >= 100L || pct - lastProgressPct >= 0.02f) {
                                    lastProgressAtMs = now
                                    lastProgressPct = pct
                                    onProgress(pct)
                                }
                            }
                        }
                    }
                }
            }
            val actualSha256 = md.digest().joinToString("") { "%02x".format(it) }
            if (!actualSha256.equals(expectedSha256, ignoreCase = true)) {
                tmpApk.delete()
                throw IllegalStateException("APK SHA-256 verification failed; corrupted file deleted")
            }
            finalApk.delete()
            if (!tmpApk.renameTo(finalApk)) {
                tmpApk.copyTo(finalApk, overwrite = true)
                tmpApk.delete()
            }
            onProgress(1f)
            finalApk
        } catch (e: Exception) {
            tmpApk.delete()
            throw e
        }
    }

    fun createUnknownSourcesIntent(context: Context): Intent = Intent(
        Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
        Uri.parse("package:${context.packageName}"),
    )

    /**
     * Launches the Android package installer for a verified APK, or signals that
     * the caller should request "Install unknown apps" permission first.
     */
    fun launchApkInstaller(context: Context, apkFile: File): InstallOutcome {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && !context.packageManager.canRequestPackageInstalls()) {
            return InstallOutcome.PERMISSION_REQUIRED
        }
        val contentUri = FileProvider.getUriForFile(
            context,
            "${context.packageName}.fileprovider",
            apkFile,
        )
        val installIntent = Intent(Intent.ACTION_VIEW).apply {
            setDataAndType(contentUri, "application/vnd.android.package-archive")
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        context.startActivity(installIntent)
        return InstallOutcome.INSTALLER_LAUNCHED
    }
}
