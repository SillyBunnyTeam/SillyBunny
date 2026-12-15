package io.github.sillybunnyteam.sillybunny.web

import java.io.ByteArrayOutputStream
import java.nio.ByteBuffer
import java.nio.charset.CharacterCodingException
import java.nio.charset.Charset
import java.nio.charset.CodingErrorAction

internal object UriEncoding {
    private const val URI_ESCAPED = "|^{}`[]\"<>"
    private const val HEX = "0123456789ABCDEF"

    /**
     * Percent-encodes the characters that WHATWG URL serialization leaves as they are after the
     * authority (for example `|`, `^`, `{` and `[` in a path or query) but `java.net.URI` rejects.
     */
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

    /**
     * Percent-decodes [value] into raw bytes, keeping `+` literal and preserving UTF-16 surrogate pairs.
     * When [strict] is true, an incomplete or non-hex `%` sequence returns null; when false (WHATWG `data:`
     * rules), it stays a literal `%`. Returns null when decoded bytes exceed [maxBytes].
     */
    fun percentDecodeBytes(value: String, strict: Boolean = true, maxBytes: Long = Long.MAX_VALUE): ByteArray? {
        val initialCapacity = minOf(value.length.toLong(), maxBytes, 1L shl 20).coerceAtLeast(0L).toInt()
        val output = ByteArrayOutputStream(initialCapacity)
        var index = 0
        while (index < value.length) {
            val char = value[index]
            if (char == '%') {
                val hi = value.getOrNull(index + 1)?.let(::hexDigit) ?: -1
                val lo = value.getOrNull(index + 2)?.let(::hexDigit) ?: -1
                if (hi >= 0 && lo >= 0) {
                    output.write((hi shl 4) or lo)
                    index += 3
                } else if (strict) {
                    return null
                } else {
                    output.write('%'.code)
                    index++
                }
            } else if (char.code < 0x80) {
                output.write(char.code)
                index++
            } else {
                // Step by code point so surrogate pairs encode intact and maxBytes stops early on long inputs.
                val end = if (Character.isHighSurrogate(char) && index + 1 < value.length && Character.isLowSurrogate(value[index + 1])) {
                    index + 2
                } else {
                    index + 1
                }
                val utf8 = value.substring(index, end).toByteArray(Charsets.UTF_8)
                output.write(utf8, 0, utf8.size)
                index = end
            }
            if (output.size() > maxBytes) return null
        }
        return output.toByteArray()
    }

    fun decodeStrict(bytes: ByteArray, charset: Charset = Charsets.UTF_8): String? = try {
        charset.newDecoder()
            .onMalformedInput(CodingErrorAction.REPORT)
            .onUnmappableCharacter(CodingErrorAction.REPORT)
            .decode(ByteBuffer.wrap(bytes))
            .toString()
    } catch (_: CharacterCodingException) {
        null
    }

    fun percentDecodeUtf8(value: String): String? {
        val bytes = percentDecodeBytes(value, strict = true) ?: return null
        return decodeStrict(bytes, Charsets.UTF_8)
    }

    private fun hexDigit(ch: Char): Int = when (ch) {
        in '0'..'9' -> ch - '0'
        in 'a'..'f' -> ch - 'a' + 10
        in 'A'..'F' -> ch - 'A' + 10
        else -> -1
    }
}
