package io.github.sillybunnyteam.sillybunny.checkout

/**
 * Shared `config.yaml` `dataRoot` parsers.
 *
 * The server parses `config.yaml` as YAML ([parseYaml]), whereas `scripts/bootstrap/install.sh` reads
 * the first `dataRoot:` line with `sed` ([parseInstaller]). Both live here so their shared key pattern
 * and default stay aligned while each caller keeps its exact parsing contract.
 */
internal object DataRootConfig {
    /** The server's default when `config.yaml` has no `dataRoot` (src/command-line.js). */
    const val DEFAULT = "./data"

    private const val PREFIX = "dataRoot:"

    /** A top-level `dataRoot` key, plain or quoted, and the rest of its line. */
    private val YAML_KEY = Regex("""(?:dataRoot|"dataRoot"|'dataRoot')[ \t]*:(?:[ \t](.*))?""")
    private val QUOTED_KEY = Regex("""^(?:"dataRoot"|'dataRoot')[ \t]*:""")
    private val YAML_NULLS = setOf("~", "null", "Null", "NULL")

    /**
     * The YAML `dataRoot` scalar value: [DEFAULT] when the key is absent, or null when the value is
     * duplicated, multiline, null, escaped, or otherwise outside the supported single-line scalar subset.
     */
    fun parseYaml(text: String): String? {
        val lines = text.removePrefix("\uFEFF").lines()
        val keys = lines.indices.filter { YAML_KEY.matches(lines[it]) }
        if (keys.isEmpty()) return DEFAULT
        val line = keys.singleOrNull() ?: return null
        // An indented line after the key continues its value, or holds it when the key line has none.
        val next = lines.getOrNull(line + 1)
        if (next != null && (next.startsWith(' ') || next.startsWith('\t')) && next.isNotBlank() &&
            !next.trimStart().startsWith('#')
        ) {
            return null
        }
        return yamlScalar(YAML_KEY.matchEntire(lines[line])!!.groupValues[1].trim())
    }

    /**
     * True when YAML syntax diverges from `install.sh`'s line-based `read_data_root` (a quoted key or
     * a `#` inside a quoted scalar), so Repair fails closed instead of misreading live data.
     */
    fun hasAmbiguousInstallerYaml(text: String): Boolean {
        for (raw in text.split('\n')) {
            val line = raw.removeSuffix("\r")
            if (QUOTED_KEY.containsMatchIn(line)) return true
            if (line.startsWith(PREFIX)) {
                val value = line.substring(PREFIX.length).trimStart(::isPosixSpace)
                val quote = value.firstOrNull()?.takeIf { it == '"' || it == '\'' }
                if (quote != null) {
                    val closing = value.indexOf(quote, startIndex = 1)
                    if (closing > 1 && '#' in value.substring(1, closing)) return true
                }
            }
        }
        return false
    }

    /**
     * Reads `dataRoot` exactly as `scripts/bootstrap/install.sh`'s `read_data_root` does: first line
     * starting with `dataRoot:`, strip from the first `#`, drop one trailing CR, trim whitespace, strip
     * one leading quote and one trailing quote. An empty result means [DEFAULT].
     */
    fun parseInstaller(text: String): String {
        val line = text.split('\n').firstOrNull { it.startsWith(PREFIX) } ?: return DEFAULT
        var value = line.substring(PREFIX.length).trimStart(::isPosixSpace)
        val comment = value.indexOf('#')
        if (comment >= 0) value = value.substring(0, comment)
        value = value.removeSuffix("\r").trimEnd(::isPosixSpace)
        if (value.startsWith('"') || value.startsWith('\'')) value = value.substring(1)
        if (value.endsWith('"') || value.endsWith('\'')) value = value.dropLast(1)
        return value.ifEmpty { DEFAULT }
    }

    private fun yamlScalar(text: String): String? {
        fun commentOnly(rest: String) = rest.isEmpty() || rest[0].isWhitespace() && (rest.isBlank() || rest.trimStart()[0] == '#')
        return when {
            text.isEmpty() || text.startsWith('#') -> null
            text.startsWith('"') -> {
                val end = text.indexOf('"', 1)
                text.substring(1, maxOf(end, 1)).takeIf { end > 0 && '\\' !in it && commentOnly(text.substring(end + 1)) }
            }
            text.startsWith('\'') -> {
                val value = StringBuilder()
                var index = 1
                while (index < text.length) {
                    if (text[index] != '\'') {
                        value.append(text[index++])
                    } else if (text.getOrNull(index + 1) == '\'') {
                        value.append('\'')
                        index += 2
                    } else {
                        return value.toString().takeIf { commentOnly(text.substring(index + 1)) }
                    }
                }
                null
            }
            text[0] in "[]{}|>&*!%@`,?" -> null
            else -> {
                val plain = text.split(Regex("[ \t]#"), limit = 2)[0].trimEnd()
                plain.takeIf { ": " !in it && !it.endsWith(':') && it !in YAML_NULLS }
            }
        }
    }

    /** `[[:space:]]` in the C locale the app runs `install.sh` in. */
    private fun isPosixSpace(char: Char): Boolean =
        char == ' ' || char == '\t' || char == '\n' || char == '\r' || char == '\u000B' || char == '\u000C'
}
