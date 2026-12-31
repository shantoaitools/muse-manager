package org.museswitcher.android.data

import org.museswitcher.android.ui.AppLang
import org.museswitcher.android.ui.UiLocale
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import okhttp3.Credentials
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import java.util.concurrent.TimeUnit

/**
 * WebDAV sync client (compatible with desktop `muse-switcher-sync.musebackup`)
 * and trusted-host GitHub Release checker.
 */
object WebDavSync {
    private val httpClient: OkHttpClient = OkHttpClient.Builder()
        .connectTimeout(15, TimeUnit.SECONDS)
        .readTimeout(25, TimeUnit.SECONDS)
        .writeTimeout(25, TimeUnit.SECONDS)
        .followRedirects(false)
        .followSslRedirects(false)
        .build()

    private val TRUSTED_RELEASE_HOSTS = setOf(
        "github.com",
        "api.github.com",
        "objects.githubusercontent.com",
        "release-assets.githubusercontent.com",
    )

    private const val MAX_BACKUP_BYTES = 32 * 1024 * 1024

    fun readBoundedBytes(stream: java.io.InputStream, maxBytes: Int = MAX_BACKUP_BYTES, locale: UiLocale = AppLang.resolve("system")): ByteArray {
        val out = java.io.ByteArrayOutputStream()
        val buf = ByteArray(16 * 1024)
        var total = 0
        while (true) {
            val n = stream.read(buf)
            if (n <= 0) break
            total += n
            require(total <= maxBytes) {
                val limitLabel = if (maxBytes >= 1024 * 1024) {
                    "${maxBytes / (1024 * 1024)}MB"
                } else {
                    "${(maxBytes / 1024).coerceAtLeast(1)}KB"
                }
                "File too large (exceeds the $limitLabel safety limit)"
            }
            out.write(buf, 0, n)
        }
        return out.toByteArray()
    }

    fun resolveRemoteUrl(cfg: WebDavConfig, locale: UiLocale = AppLang.resolve("system")): HttpUrl {
        val base = cfg.url.trim().trimEnd('/')
        require(base.isNotEmpty()) { "Enter the WebDAV server URL first" }
        val parsed = base.toHttpUrlOrNull() ?: throw IllegalArgumentException("Invalid WebDAV URL")
        require(parsed.scheme == "https" || (parsed.scheme == "http" && isLocalOrLanHost(parsed.host))) {
            "Only HTTPS WebDAV (or local/LAN HTTP) is supported"
        }
        val rawName = cfg.filename.trim().ifEmpty { "muse-switcher-sync.musebackup" }
        require(
            rawName != "." &&
                !rawName.contains("..") &&
                !rawName.contains('/') &&
                !rawName.contains('\\') &&
                !rawName.contains('?') &&
                !rawName.contains('#')
        ) {
            "Invalid sync filename"
        }
        return parsed.newBuilder()
            .query(null)
            .fragment(null)
            .addPathSegment(rawName)
            .build()
    }

    private fun isLocalOrLanHost(host: String): Boolean {
        val h = host.trim('[', ']').lowercase()
        if (h == "localhost" || h == "::1" || h.endsWith(".local")) return true
        val parts = h.split('.')
        if (parts.size != 4) return false
        val octets = parts.map { it.toIntOrNull() ?: return false }
        if (octets.any { it !in 0..255 }) return false
        if (octets.joinToString(".") != h) return false
        val (a, b) = octets[0] to octets[1]
        return a == 127 || a == 10 || (a == 192 && b == 168) || (a == 172 && b in 16..31) || (a == 100 && b in 64..127)
    }

    private fun authHeader(cfg: WebDavConfig): String? {
        if (cfg.username.isBlank() && cfg.password.isBlank()) return null
        return Credentials.basic(cfg.username, cfg.password, Charsets.UTF_8)
    }

    suspend fun testConnection(cfg: WebDavConfig, locale: UiLocale = AppLang.resolve("system")): String = withContext(Dispatchers.IO) {
        val rawBase = cfg.url.trim()
        val initial = rawBase.toHttpUrlOrNull() ?: throw IllegalArgumentException("Invalid WebDAV URL")
        require(initial.scheme == "https" || (initial.scheme == "http" && isLocalOrLanHost(initial.host))) {
            "Only HTTPS WebDAV (or local/LAN HTTP) is supported"
        }
        val builder = initial.newBuilder().query(null).fragment(null)
        if (initial.pathSegments.lastOrNull()?.isNotEmpty() == true) {
            builder.addPathSegment("")
        }
        val parsed = builder.build()
        val reqBuilder = Request.Builder()
            .url(parsed)
            .method("OPTIONS", null)
            .header("User-Agent", "MuseManagerAndroid/1.0")
        authHeader(cfg)?.let { reqBuilder.header("Authorization", it) }

        httpClient.newCall(reqBuilder.build()).execute().use { resp ->
            if (resp.code in 200..299 || resp.code == 207) {
                "WebDAV connection successful (HTTP ${resp.code})"
            } else if (resp.code == 401 || resp.code == 403) {
                throw IllegalStateException("Authentication failed (HTTP ${resp.code}); check the username and app password")
            } else {
                throw IllegalStateException("Server returned HTTP ${resp.code}")
            }
        }
    }

    // Create missing parent collections (MKCOL) so a first upload to a
    // nested WebDAV path does not fail with HTTP 409/404.
    private fun ensureParentDirs(fileUrl: HttpUrl, cfg: WebDavConfig) {
        val segs = fileUrl.pathSegments.filter { it.isNotEmpty() }
        if (segs.size < 2) return
        val dirSegs = segs.dropLast(1)
        val startIdx = if (dirSegs.firstOrNull()?.equals("dav", ignoreCase = true) == true && dirSegs.size >= 2) 1 else 0
        for (endIdx in startIdx until dirSegs.size) {
            val builder = fileUrl.newBuilder().encodedPath("/")
            for (i in 0..endIdx) {
                builder.addPathSegment(dirSegs[i])
            }
            builder.addPathSegment("")
            val reqBuilder = Request.Builder()
                .url(builder.build())
                .method("MKCOL", ByteArray(0).toRequestBody(null))
                .header("User-Agent", "MuseManagerAndroid/1.0")
            authHeader(cfg)?.let { reqBuilder.header("Authorization", it) }
            runCatching { httpClient.newCall(reqBuilder.build()).execute().close() }
        }
    }

    suspend fun pushBackup(cfg: WebDavConfig, envelopeJson: String, locale: UiLocale = AppLang.resolve("system")): String = withContext(Dispatchers.IO) {
        val url = resolveRemoteUrl(cfg, locale)
        fun buildPut(): Request {
            val reqBuilder = Request.Builder()
                .url(url)
                .put(envelopeJson.toRequestBody("application/json; charset=utf-8".toMediaType()))
                .header("User-Agent", "MuseManagerAndroid/1.0")
            authHeader(cfg)?.let { reqBuilder.header("Authorization", it) }
            return reqBuilder.build()
        }

        var code = httpClient.newCall(buildPut()).execute().use { it.code }
        if (code == 409 || code == 404) {
            ensureParentDirs(url, cfg)
            code = httpClient.newCall(buildPut()).execute().use { it.code }
        }
        if (code in 200..299) {
            "Encrypted backup uploaded to WebDAV (${cfg.filename.ifBlank { "muse-switcher-sync.musebackup" }})"
        } else {
            throw IllegalStateException("Upload failed (HTTP $code)")
        }
    }

    suspend fun pullBackupBytes(cfg: WebDavConfig, locale: UiLocale = AppLang.resolve("system")): ByteArray = withContext(Dispatchers.IO) {
        val url = resolveRemoteUrl(cfg, locale)
        val reqBuilder = Request.Builder()
            .url(url)
            .get()
            .header("User-Agent", "MuseManagerAndroid/1.0")
        authHeader(cfg)?.let { reqBuilder.header("Authorization", it) }

        httpClient.newCall(reqBuilder.build()).execute().use { resp ->
            if (resp.code == 404) {
                throw IllegalStateException("No backup file found on server; upload from desktop or this device first")
            }
            if (resp.code !in 200..299) {
                throw IllegalStateException("Download failed (HTTP ${resp.code})")
            }
            val contentLen = resp.body?.contentLength() ?: -1L
            require(contentLen <= MAX_BACKUP_BYTES) { "Backup file exceeds the 32MB safety limit" }
            val stream = resp.body?.byteStream() ?: throw IllegalStateException("Empty server response")
            stream.use { readBoundedBytes(it, MAX_BACKUP_BYTES, locale) }
        }
    }

    suspend fun fetchLatestRelease(currentVersion: String, locale: UiLocale = AppLang.resolve("system")): ReleaseUpdateInfo = withContext(Dispatchers.IO) {
        // Primary: GitHub REST API. Unauthenticated quota is 60 requests/hour
        // per IP, so a shared NAT/proxy IP can exhaust it and get HTTP 403.
        var apiCode: Int? = null
        try {
            val req = Request.Builder()
                .url("https://api.github.com/repos/shantoaitools/muse-manager/releases/latest")
                .header("Accept", "application/vnd.github+json")
                .header("X-GitHub-Api-Version", "2022-11-28")
                .header("User-Agent", "MuseManagerAndroid/$currentVersion (+https://github.com/shantoaitools/muse-manager)")
                .build()
            httpClient.newCall(req).execute().use { resp ->
                apiCode = resp.code
                if (resp.isSuccessful) {
                    val text = resp.body?.string().orEmpty()
                    val dto = MuseJson.decodeFromString(GitHubReleaseDto.serializer(), text)
                    val remoteVer = dto.tagName.trimStart('v', 'V')
                    val apkAsset = dto.assets
                        .filter {
                            it.name.endsWith(".apk", ignoreCase = true) && isTrustedReleaseDownloadUrl(it.browserDownloadUrl)
                        }
                        .minByOrNull { updateAssetRank(it.name) }
                    val exactShaName = apkAsset?.name?.let { "$it.sha256" }
                    val shaAsset = dto.assets.firstOrNull {
                        exactShaName != null &&
                            it.name.equals(exactShaName, ignoreCase = true) &&
                            isTrustedReleaseDownloadUrl(it.browserDownloadUrl)
                    } ?: dto.assets.firstOrNull {
                        it.name.endsWith(".apk.sha256", ignoreCase = true) && isTrustedReleaseDownloadUrl(it.browserDownloadUrl)
                    }
                    val safeHtmlUrl = if (isTrustedUrl(dto.htmlUrl)) {
                        dto.htmlUrl
                    } else {
                        "https://github.com/shantoaitools/muse-manager/releases"
                    }
                    return@withContext ReleaseUpdateInfo(
                        tagName = dto.tagName,
                        version = remoteVer,
                        releaseNotes = extractSectionNotes(dto.body, "English"),
                        htmlUrl = safeHtmlUrl,
                        apkDownloadUrl = apkAsset?.browserDownloadUrl,
                        apkSha256 = parseGithubSha256Digest(apkAsset?.digest),
                        apkSha256Url = shaAsset?.browserDownloadUrl,
                        apkSizeBytes = apkAsset?.size ?: 0L,
                        hasUpdate = compareSemver(remoteVer, currentVersion) > 0,
                    )
                }
            }
        } catch (_: Exception) {
            // fall through to the redirect fallback below
        }

        // Fallback: github.com latest-release redirect (no REST API quota).
        // Redirects are not followed by httpClient, so read Location directly
        // and build the deterministic APK asset URL. SHA-256 still verified.
        val pageReq = Request.Builder()
            .url("https://github.com/shantoaitools/muse-manager/releases/latest")
            .header("User-Agent", "MuseManagerAndroid/$currentVersion (+https://github.com/shantoaitools/muse-manager)")
            .build()
        httpClient.newCall(pageReq).execute().use { resp ->
            val location = resp.header("Location").orEmpty()
            val tag = parseTagFromReleaseUrl(location)
            if (tag != null) {
                val remoteVer = tag.trimStart('v', 'V')
                val apkName = "Muse-Manager-$remoteVer-Android.apk"
                val apkUrl = "https://github.com/shantoaitools/muse-manager/releases/download/v$remoteVer/$apkName"
                return@withContext ReleaseUpdateInfo(
                    tagName = tag,
                    version = remoteVer,
                    releaseNotes = "",
                    htmlUrl = "https://github.com/shantoaitools/muse-manager/releases/tag/v$remoteVer",
                    apkDownloadUrl = apkUrl,
                    apkSha256 = null,
                    apkSha256Url = "$apkUrl.sha256",
                    apkSizeBytes = 0L,
                    hasUpdate = compareSemver(remoteVer, currentVersion) > 0,
                )
            }
        }
        throw IllegalStateException(
            if (apiCode == 403 || apiCode == 429) {
                "GitHub rate-limited the update check (HTTP $apiCode). Please retry in a few minutes, or download the latest version manually from GitHub Releases."
            } else {
                "Update check failed${apiCode?.let { " (HTTP $it)" } ?: ""}. Please retry, or download the latest version manually from GitHub Releases."
            }
        )
    }

    fun parseTagFromReleaseUrl(raw: String): String? {
        val u = raw.toHttpUrlOrNull() ?: return null
        if (u.scheme != "https" || u.host.lowercase() != "github.com") return null
        val prefix = "/shantoaitools/muse-manager/releases/tag/"
        if (!u.encodedPath.startsWith(prefix)) return null
        val tag = u.encodedPath.removePrefix(prefix).trim('/')
        return tag.takeIf { it.isNotEmpty() && !it.contains('/') }
    }

    fun parseGithubSha256Digest(raw: String?): String? {
        val trimmed = raw?.trim()?.lowercase() ?: return null
        val hex = if (trimmed.startsWith("sha256:")) trimmed.removePrefix("sha256:") else trimmed
        return if (hex.length == 64 && hex.all { it in '0'..'9' || it in 'a'..'f' }) hex else null
    }

    fun isTrustedUrl(raw: String): Boolean {
        val u = raw.toHttpUrlOrNull() ?: return false
        if (u.scheme != "https") return false
        val host = u.host.lowercase()
        if (!TRUSTED_RELEASE_HOSTS.contains(host)) return false
        val p = u.encodedPath
        return when (host) {
            "github.com" -> p == "/shantoaitools/muse-manager" || p.startsWith("/shantoaitools/muse-manager/")
            "api.github.com" -> p.startsWith("/repos/shantoaitools/muse-manager/")
            else -> true
        }
    }

    fun isTrustedReleaseDownloadUrl(raw: String): Boolean {
        val u = raw.toHttpUrlOrNull() ?: return false
        if (u.scheme != "https") return false
        val host = u.host.lowercase()
        return when (host) {
            "github.com" -> u.encodedPath.startsWith("/shantoaitools/muse-manager/releases/download/")
            "objects.githubusercontent.com", "release-assets.githubusercontent.com" -> true
            else -> false
        }
    }

    // Version scheme (see UPDATING.md): "<upstream core>.<n>", e.g. 1.9.11.1, 1.9.11.2,
    // then 1.9.12.1. Ordering: 1.9.11 < 1.9.11.1 < 1.9.11.2 < 1.9.12.1.
    // Plain core = revision 0. Legacy "<core>-custom.<n>" still parses.
    // Mirrored in macOS Updater.swift, Windows updater.rs and src/shared/version.ts.
    fun parseVersionParts(raw: String): Pair<List<Int>, Int> {
        val cleaned = raw.trim().trimStart('v', 'V')
        val noBuild = cleaned.substringBefore('+')
        val nums = noBuild.substringBefore('-').split('.').map { it.toIntOrNull() ?: 0 }
        val core = nums.take(3)
        val suffix = noBuild.substringAfter('-', "").lowercase()
        val revision = if (suffix.startsWith("custom.")) {
            maxOf(0, suffix.removePrefix("custom.").toIntOrNull() ?: 0)
        } else {
            nums.getOrElse(3) { 0 }
        }
        return core to revision
    }

    fun compareSemver(a: String, b: String): Int {
        val (pa, ra) = parseVersionParts(a)
        val (pb, rb) = parseVersionParts(b)
        for (i in 0 until maxOf(pa.size, pb.size)) {
            val va = pa.getOrElse(i) { 0 }
            val vb = pb.getOrElse(i) { 0 }
            if (va != vb) return va.compareTo(vb)
        }
        return ra.compareTo(rb)
    }

    // Accept both pre-rename (Muse-Switcher-*) and post-rename (Muse-Manager-*) asset
    // names so the app rename (Change #7) cannot break in-app updates; prefer Manager.
    fun updateAssetRank(name: String): Int {
        val n = name.lowercase()
        return when {
            n.startsWith("muse-manager-") -> 0
            n.startsWith("muse-switcher-") -> 1
            else -> 2
        }
    }

    private fun extractOptionalSectionNotes(body: String, heading: String): String {
        val escaped = Regex.escape(heading)
        val regex = Regex("""(?:^|\n)#{1,3}\s*$escaped\s*\n([\s\S]*?)(?=\n#{1,3}\s|$)""", RegexOption.IGNORE_CASE)
        return regex.find(body)?.groupValues?.getOrNull(1)?.trim().orEmpty()
    }

    private fun extractSectionNotes(body: String, heading: String): String {
        return extractOptionalSectionNotes(body, heading).ifEmpty { body.trim() }
    }
}
