package io.github.sillybunnyteam.sillybunny.update

import io.github.sillybunnyteam.sillybunny.BuildConfig
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URI
import java.net.URISyntaxException
import java.net.URL
import java.net.URLConnection
import java.nio.ByteBuffer
import java.nio.charset.CodingErrorAction
import java.security.MessageDigest

/** The server refused the request because of a rate limit, so trying again later can work. */
internal class UpdateRateLimitedException : IOException()

class UpdateHttpClient internal constructor(
    private val allowDebugLoopback: Boolean,
    private val connectTimeoutMillis: Int,
    private val readTimeoutMillis: Int,
    private val maxRedirects: Int,
    private val openConnection: (URL) -> URLConnection,
) {
    constructor(
        allowDebugLoopback: Boolean = BuildConfig.DEBUG,
        connectTimeoutMillis: Int = 15_000,
        readTimeoutMillis: Int = 30_000,
        maxRedirects: Int = 5,
    ) : this(allowDebugLoopback, connectTimeoutMillis, readTimeoutMillis, maxRedirects, URL::openConnection)

    init {
        require(connectTimeoutMillis > 0 && readTimeoutMillis > 0 && maxRedirects in 0..10)
    }

    fun fetchJson(url: String): String = fetchJson(url, null)

    /** Like [fetchJson]; [onRedirect] receives each accepted redirect target in order. */
    internal fun fetchJson(url: String, onRedirect: ((String) -> Unit)?): String = withResponse(
        url,
        "application/json",
        onRedirect,
    ) { connection ->
        val length = contentLength(connection)
        if (length != null && length > UpdateJson.MAX_BYTES) throw IOException()
        val output = ByteArrayOutputStream()
        connection.inputStream.use { input ->
            val buffer = ByteArray(8_192)
            while (true) {
                val count = input.read(buffer, 0, minOf(buffer.size, UpdateJson.MAX_BYTES + 1 - output.size()))
                if (count < 0) break
                output.write(buffer, 0, count)
                if (output.size() > UpdateJson.MAX_BYTES) throw IOException()
            }
        }
        if (length != null && output.size().toLong() != length) throw IOException()
        Charsets.UTF_8.newDecoder()
            .onMalformedInput(CodingErrorAction.REPORT)
            .onUnmappableCharacter(CodingErrorAction.REPORT)
            .decode(ByteBuffer.wrap(output.toByteArray())).toString()
    }

    fun download(
        url: String,
        destination: File,
        expectedSize: Long,
        expectedSha256: String,
        onProgress: (Long, Long) -> Unit = { _, _ -> },
    ) {
        var complete = false
        try {
            if (expectedSize !in 1..UpdateManifestParser.MAX_APK_BYTES ||
                !UpdateManifestParser.isSha256(expectedSha256)
            ) throw IOException()
            val expectedHash = ApkVerifier.normalizeFingerprint(expectedSha256) ?: throw IOException()
            withResponse(url, "application/vnd.android.package-archive") { connection ->
                val length = contentLength(connection)
                if (length != null && length != expectedSize) throw IOException()
                val digest = MessageDigest.getInstance("SHA-256")
                var received = 0L
                onProgress(0, expectedSize)
                connection.inputStream.use { input ->
                    FileOutputStream(destination).use { output ->
                        val buffer = ByteArray(32_768)
                        while (true) {
                            val count = input.read(buffer, 0, minOf(buffer.size.toLong(), expectedSize - received + 1).toInt())
                            if (count < 0) break
                            if (received + count > expectedSize) throw IOException()
                            output.write(buffer, 0, count)
                            digest.update(buffer, 0, count)
                            received += count
                            onProgress(received, expectedSize)
                        }
                        if (received != expectedSize || !MessageDigest.isEqual(digest.digest(), expectedHash)) {
                            throw IOException()
                        }
                        output.fd.sync()
                    }
                }
            }
            complete = true
        } finally {
            if (!complete) destination.delete()
        }
    }

    internal fun isAllowedUrl(url: String): Boolean = try {
        validatedUrl(url)
        true
    } catch (_: Exception) {
        false
    }

    internal fun redirectAllowed(from: String, to: String): Boolean = try {
        val source = validatedUrl(from)
        val target = validatedUrl(to)
        source.protocol == "https" && target.protocol == "https"
    } catch (_: Exception) {
        false
    }

    private fun <T> withResponse(
        url: String,
        accept: String,
        onRedirect: ((String) -> Unit)? = null,
        read: (HttpURLConnection) -> T,
    ): T {
        var current = validatedUrl(url)
        var redirects = 0
        while (true) {
            if (Thread.currentThread().isInterrupted) throw IOException()
            val connection = openConnection(current) as? HttpURLConnection ?: throw IOException()
            try {
                connection.instanceFollowRedirects = false
                connection.connectTimeout = connectTimeoutMillis
                connection.readTimeout = readTimeoutMillis
                connection.useCaches = false
                connection.requestMethod = "GET"
                connection.setRequestProperty("Accept", accept)
                connection.setRequestProperty("Accept-Encoding", "identity")
                connection.setRequestProperty("User-Agent", "SillyBunny-Android-Updater")
                val status = connection.responseCode
                if (status in setOf(301, 302, 303, 307, 308)) {
                    if (redirects++ >= maxRedirects) throw IOException()
                    val location = connection.getHeaderField("Location")?.trim() ?: throw IOException()
                    if (location.isEmpty() || location.length > MAX_URL_LENGTH) throw IOException()
                    val resolved = try {
                        current.toURI().resolve(URI(escapeForUri(location))).toString()
                    } catch (_: URISyntaxException) {
                        throw IOException()
                    } catch (_: IllegalArgumentException) {
                        throw IOException()
                    }
                    val next = validatedUrl(resolved)
                    if (!redirectAllowed(current.toString(), next.toString())) throw IOException()
                    onRedirect?.invoke(next.toString())
                    current = next
                    continue
                }
                if (status != HttpURLConnection.HTTP_OK) {
                    throw if (isRateLimited(status, connection)) UpdateRateLimitedException() else IOException()
                }
                val encoding = connection.getHeaderField("Content-Encoding")
                if (encoding != null && !encoding.equals("identity", ignoreCase = true)) throw IOException()
                return read(connection)
            } finally {
                connection.disconnect()
            }
        }
    }

    private fun validatedUrl(value: String): URL {
        if (value.length !in 1..MAX_URL_LENGTH || value.any { it.code <= 0x20 || it.code == 0x7f || it == '\\' }) {
            throw IOException()
        }
        val uri = try {
            URI(escapeForUri(value))
        } catch (_: URISyntaxException) {
            throw IOException()
        }
        if (!uri.isAbsolute || uri.host.isNullOrEmpty() || uri.rawUserInfo != null || uri.rawFragment != null ||
            uri.port != -1 && uri.port !in 1..65_535
        ) throw IOException()
        if (uri.scheme != "https" &&
            !(allowDebugLoopback && uri.scheme == "http" && uri.host == "127.0.0.1")
        ) throw IOException()
        return uri.toURL()
    }

    /**
     * GitHub answers an exhausted limit with 403 and `x-ratelimit-remaining: 0`, or with 403 or 429 and
     * `retry-after` for its secondary limits. A 403 without those headers is a real refusal.
     */
    private fun isRateLimited(status: Int, connection: HttpURLConnection): Boolean = when (status) {
        429 -> true
        403 -> connection.getHeaderField("x-ratelimit-remaining")?.trim() == "0" ||
            connection.getHeaderField("retry-after") != null
        else -> false
    }

    private fun contentLength(connection: HttpURLConnection): Long? {
        val value = connection.getHeaderField("Content-Length") ?: return null
        if (value.isEmpty() || value.any { it !in '0'..'9' }) throw IOException()
        return value.toLongOrNull()?.takeIf { it >= 0 } ?: throw IOException()
    }

    private companion object {
        const val MAX_URL_LENGTH = 8_192
        const val URI_ESCAPED = "|^{}`[]\"<>"
        const val HEX = "0123456789ABCDEF"

        /** Percent-encodes HTTP-valid path/query characters that `java.net.URI` rejects. */
        fun escapeForUri(value: String): String {
            val authority = value.indexOf("://").let { if (it < 0) 0 else it + 3 }
            val rest = value.indexOfAny(charArrayOf('/', '?', '#'), authority).let { if (it < 0) value.length else it }
            if ((rest until value.length).none { value[it] in URI_ESCAPED }) return value
            return buildString(value.length + 16) {
                append(value, 0, rest)
                for (index in rest until value.length) {
                    val char = value[index]
                    if (char in URI_ESCAPED) {
                        append('%').append(HEX[char.code shr 4]).append(HEX[char.code and 0xf])
                    } else {
                        append(char)
                    }
                }
            }
        }
    }
}
