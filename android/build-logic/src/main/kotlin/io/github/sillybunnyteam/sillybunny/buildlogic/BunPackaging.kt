package io.github.sillybunnyteam.sillybunny.buildlogic

import java.io.File

/**
 * What one variant does about Bun. [include] packages the staged libbun.so, [missing] fails the build with
 * the listed inputs, and [warning] only reports.
 */
data class BunPlan(val include: Boolean, val missing: List<String> = emptyList(), val warning: String? = null)

/**
 * The Bun rules of RuntimePackagingPlugin, kept free of Gradle types so build-logic tests can run them.
 *
 * When android/runtime.lock pins Bun, a release build must bundle it, so the app can default to Bun. A debuggable
 * build takes a staged Bun and otherwise warns, because the nightly smoke workflow of the `release` branch
 * builds debug APKs without staging Bun. With a null pin only a debuggable build packages a staged Bun, which
 * keeps a Node-only release one lock edit away.
 */
object BunPackaging {
    const val FETCH_BUN = "android/runtime/fetch-bun.py"
    private const val STAGE = "python3 -I -B $FETCH_BUN --from-lock"

    /** The `bun` pin of a parsed android/runtime.lock, or null when the lock does not pin Bun. */
    fun pin(lock: Map<*, *>): Map<*, *>? = lock["bun"] as? Map<*, *>

    /** The files of a staged Bun that [abis] lack: bun.json and each `<abi>/libbun.so`. */
    fun absentInputs(directory: File, abis: List<String>): List<String> = buildList {
        if (!File(directory, "bun.json").isFile) add("$directory/bun.json")
        abis.filterNot { File(directory, "$it/libbun.so").isFile }.forEach { add("$directory/$it/libbun.so") }
    }

    /**
     * @param pinnedVersion the Bun version of runtime.lock, or null for a null pin
     * @param absent what [absentInputs] found; empty when Bun is staged for every ABI
     */
    fun plan(pinnedVersion: String?, debuggable: Boolean, abis: List<String>, absent: List<String>): BunPlan {
        val staged = abis.isNotEmpty() && absent.isEmpty()
        val stageHint = "stage it with $STAGE${abis.joinToString("") { " --abi $it" }} " +
            "(or android/runtime/fetch-prebuilt.sh), or pass -Psillybunny.bunDir=<dir>"
        return when {
            staged && (pinnedVersion != null || debuggable) -> BunPlan(include = true)
            pinnedVersion != null && !debuggable -> BunPlan(
                include = false,
                missing = listOf(
                    "Bun $pinnedVersion, which android/runtime.lock pins and a release build bundles: missing ${absent.joinToString()}; " +
                        stageHint,
                ),
            )
            pinnedVersion != null -> BunPlan(
                include = false,
                warning = "SillyBunny runtime: android/runtime.lock pins Bun $pinnedVersion, but this debuggable build " +
                    "ships without it, missing ${absent.joinToString()}; $stageHint.",
            )
            else -> BunPlan(include = false)
        }
    }

    /**
     * The problems of a staged bun.json (parsed) against the Bun pin of [lock]; empty when they agree, or when
     * the lock pins no Bun. A build that [requireLockSource] accepts only a Bun that fetch-bun.py staged from the lock.
     */
    fun pinProblems(lock: Map<*, *>, bun: Map<*, *>, abis: List<String>, requireLockSource: Boolean): List<String> {
        val pin = pin(lock) ?: return emptyList()
        val problems = mutableListOf<String>()
        fun show(value: Any?) = if (value is String) "\"$value\"" else value?.toString() ?: "absent"
        fun compare(field: String, staged: Any?, pinField: String, pinned: Any?) {
            val same = if (staged is Number && pinned is Number) staged.toLong() == pinned.toLong() else staged == pinned
            if (!same) {
                problems += "bun.json $field is ${show(staged)}, but android/runtime.lock bun.$pinField is ${show(pinned)}; rerun $STAGE"
            }
        }
        compare("version", bun["version"], "version", pin["version"])
        val source = bun["source"] as? Map<*, *>
        val kind = source?.get("kind")
        if (kind == "lock") {
            val pinnedSource = pin["source"] as? Map<*, *>
            compare("source.tag", source["tag"], "source.tag", pinnedSource?.get("tag"))
            compare("source.commit", source["commit"], "source.commit", pinnedSource?.get("commit"))
            compare(
                "source.webkit.commit", (source["webkit"] as? Map<*, *>)?.get("commit"),
                "source.webkit.commit", (pinnedSource?.get("webkit") as? Map<*, *>)?.get("commit"),
            )
        } else if (requireLockSource) {
            problems += "bun.json source.kind is ${show(kind)}, but a build that requires the runtime bundles only the Bun " +
                "that android/runtime.lock pins, staged with $STAGE"
        }
        val staged = bun["abis"] as? Map<*, *>
        val archives = pin["archives"] as? Map<*, *>
        abis.forEach { abi ->
            val archive = archives?.get(abi) as? Map<*, *>
            if (archive == null) {
                problems += "android/runtime.lock bun.archives pins no Bun for $abi"
                return@forEach
            }
            val record = staged?.get(abi) as? Map<*, *>
            compare("abis.$abi.sha256", record?.get("sha256"), "archives.$abi.binarySha256", archive["binarySha256"])
            compare("abis.$abi.size", record?.get("size"), "archives.$abi.binarySize", archive["binarySize"])
        }
        return problems
    }
}
