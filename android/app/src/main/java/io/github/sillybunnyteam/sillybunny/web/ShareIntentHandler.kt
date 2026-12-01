package io.github.sillybunnyteam.sillybunny.web

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.provider.OpenableColumns
import android.util.Base64
import androidx.core.content.IntentCompat
import io.github.sillybunnyteam.sillybunny.web.files.ContentUriPolicy
import org.json.JSONArray
import org.json.JSONException
import org.json.JSONObject
import org.json.JSONTokener
import java.io.ByteArrayOutputStream
import java.io.InputStream
import java.nio.ByteBuffer
import java.nio.charset.CharacterCodingException
import java.nio.charset.CodingErrorAction
import java.util.Locale

/** Validated payload extracted from an external Android `ACTION_SEND` intent (APK-11). */
internal sealed class PendingSharePayload {
    data class Text(val text: String) : PendingSharePayload()

    data class File(
        val fileName: String,
        val mimeType: String,
        val base64: String,
    ) : PendingSharePayload()
}

/**
 * Security-hardened validator for incoming `ACTION_SEND` share intents (APK-11).
 *
 * Only accepts:
 * - `text/plain` (`EXTRA_TEXT`, trimmed, non-blank, <= 64 KiB UTF-8)
 * - `image/png` (`EXTRA_STREAM` foreign `content://` URI with verified read grant, <= 10 MiB, valid PNG signature)
 * - `application/json` (`EXTRA_STREAM` foreign `content://` URI with verified read grant, <= 10 MiB, strict UTF-8 JSON object/array)
 *
 * Rejects `file://`, own-authority `content://` URIs (such as `DataDocumentsProvider` or `FileProvider`),
 * ungranted URIs, oversized streams, and mismatched magic bytes/content.
 */
internal object ShareIntentHandler {
    const val MIME_TEXT = "text/plain"
    const val MIME_PNG = "image/png"
    const val MIME_JSON = "application/json"
    const val MAX_TEXT_BYTES = 64 * 1024
    const val MAX_FILE_BYTES = 10 * 1024 * 1024

    private const val BUFFER_BYTES = 16 * 1024
    private const val MAX_FILE_NAME_CHARS = 120
    private val PNG_SIGNATURE = byteArrayOf(
        0x89.toByte(),
        0x50,
        0x4E,
        0x47,
        0x0D,
        0x0A,
        0x1A,
        0x0A,
    )
    private val SAFE_NAME_CHARS = Regex("[^A-Za-z0-9._ -]")
    private val MULTI_SPACE = Regex("\\s+")

    fun isShareIntent(intent: Intent?): Boolean = intent?.action == Intent.ACTION_SEND

    fun extract(
        context: Context,
        intent: Intent?,
        uriPolicy: ContentUriPolicy = ContentUriPolicy(context),
        openStream: (Uri) -> InputStream? = { uri ->
            runCatching { context.contentResolver.openInputStream(uri) }.getOrNull()
        },
        queryDisplayName: (Uri) -> String? = { uri -> defaultDisplayName(context, uri) },
    ): PendingSharePayload? {
        if (intent == null || intent.action != Intent.ACTION_SEND) return null
        val mimeType = normalizeMimeType(intent.type) ?: return null
        return when (mimeType) {
            MIME_TEXT -> extractText(intent)
            MIME_PNG, MIME_JSON -> extractFile(intent, mimeType, uriPolicy, openStream, queryDisplayName)
            else -> null
        }
    }

    private fun extractText(intent: Intent): PendingSharePayload.Text? {
        val raw = intent.getCharSequenceExtra(Intent.EXTRA_TEXT)?.toString()?.trim() ?: return null
        if (raw.isEmpty()) return null
        if (raw.toByteArray(Charsets.UTF_8).size > MAX_TEXT_BYTES) return null
        return PendingSharePayload.Text(raw)
    }

    private fun extractFile(
        intent: Intent,
        mimeType: String,
        uriPolicy: ContentUriPolicy,
        openStream: (Uri) -> InputStream?,
        queryDisplayName: (Uri) -> String?,
    ): PendingSharePayload.File? {
        val uri = extractSingleStreamUri(intent) ?: return null
        if (!uriPolicy.isForeignContent(uri)) return null
        if (!uriPolicy.hasGrant(uri, intent.flags, ContentUriPolicy.READ)) return null
        val bytes = openStream(uri)?.use { stream -> readBoundedBytes(stream, MAX_FILE_BYTES) } ?: return null
        if (bytes.isEmpty()) return null
        val validContent = when (mimeType) {
            MIME_PNG -> isValidPng(bytes)
            MIME_JSON -> isValidJsonDocument(bytes)
            else -> false
        }
        if (!validContent) return null
        val fileName = sanitizeFileName(queryDisplayName(uri), mimeType)
        val encoded = Base64.encodeToString(bytes, Base64.NO_WRAP)
        return PendingSharePayload.File(
            fileName = fileName,
            mimeType = mimeType,
            base64 = encoded,
        )
    }

    private fun extractSingleStreamUri(intent: Intent): Uri? {
        val extra = IntentCompat.getParcelableExtra(intent, Intent.EXTRA_STREAM, Uri::class.java)
        if (extra != null) return extra
        val clip = intent.clipData ?: return null
        if (clip.itemCount != 1) return null
        return clip.getItemAt(0)?.uri
    }

    internal fun readBoundedBytes(stream: InputStream, maxBytes: Int): ByteArray? {
        val out = ByteArrayOutputStream()
        val buffer = ByteArray(BUFFER_BYTES)
        var total = 0
        while (true) {
            val read = stream.read(buffer)
            if (read <= 0) break
            total += read
            if (total > maxBytes) return null
            out.write(buffer, 0, read)
        }
        return out.toByteArray()
    }

    internal fun isValidPng(bytes: ByteArray): Boolean {
        if (bytes.size < PNG_SIGNATURE.size) return false
        for (index in PNG_SIGNATURE.indices) {
            if (bytes[index] != PNG_SIGNATURE[index]) return false
        }
        return true
    }

    internal fun isValidJsonDocument(bytes: ByteArray): Boolean {
        val decoded = try {
            Charsets.UTF_8.newDecoder()
                .onMalformedInput(CodingErrorAction.REPORT)
                .onUnmappableCharacter(CodingErrorAction.REPORT)
                .decode(ByteBuffer.wrap(bytes))
                .toString()
        } catch (_: CharacterCodingException) {
            return false
        }
        val trimmed = decoded.removePrefix("\uFEFF").trim()
        if (trimmed.isEmpty()) return false
        val first = trimmed[0]
        if (first != '{' && first != '[') return false
        return try {
            val tokener = JSONTokener(trimmed)
            val value = tokener.nextValue()
            if (value !is JSONObject && value !is JSONArray) return false
            tokener.nextClean() == '\u0000'
        } catch (_: JSONException) {
            false
        }
    }

    internal fun sanitizeFileName(rawName: String?, mimeType: String): String {
        val requiredExt = when (mimeType) {
            MIME_PNG -> ".png"
            MIME_JSON -> ".json"
            else -> ""
        }
        val fallback = "shared-card$requiredExt"
        val base = rawName
            ?.substringAfterLast('/')
            ?.substringAfterLast('\\')
            ?.replace(SAFE_NAME_CHARS, "_")
            ?.replace(MULTI_SPACE, " ")
            ?.trim()
            ?.trimStart('.')
            .orEmpty()
        if (base.isEmpty()) return fallback
        val stem = if (requiredExt.isNotEmpty() && base.endsWith(requiredExt, ignoreCase = true)) {
            base.dropLast(requiredExt.length).trimEnd('.', ' ')
        } else {
            base.substringBeforeLast('.', base).trimEnd('.', ' ')
        }
        if (stem.isEmpty()) return fallback
        val maxStemLength = (MAX_FILE_NAME_CHARS - requiredExt.length).coerceAtLeast(1)
        return stem.take(maxStemLength) + requiredExt
    }

    private fun normalizeMimeType(raw: String?): String? =
        raw?.substringBefore(';')?.trim()?.lowercase(Locale.ROOT)?.takeIf { it.isNotEmpty() }

    private fun defaultDisplayName(context: Context, uri: Uri): String? =
        runCatching {
            context.contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { cursor ->
                val index = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                if (index >= 0 && cursor.moveToFirst()) cursor.getString(index) else null
            }
        }.getOrNull() ?: uri.lastPathSegment
}
