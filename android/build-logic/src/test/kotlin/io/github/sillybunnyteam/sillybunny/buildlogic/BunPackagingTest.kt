package io.github.sillybunnyteam.sillybunny.buildlogic

import java.io.File
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class BunPackagingTest {
    @get:Rule
    val folder = TemporaryFolder()

    private val arm = listOf("arm64-v8a")
    private val both = listOf("arm64-v8a", "x86_64")

    private fun plan(pinned: String?, debuggable: Boolean, absent: List<String>, abis: List<String> = arm) =
        BunPackaging.plan(pinned, debuggable, abis, absent)

    @Test
    fun aReleaseBuildBundlesTheStagedPinnedBun() {
        assertEquals(BunPlan(include = true), plan("1.4.5", debuggable = false, absent = emptyList()))
    }

    @Test
    fun aReleaseBuildFailsWithoutTheStagedPinnedBunAndNamesWhatToRun() {
        val plan = plan("1.4.5", debuggable = false, absent = listOf("/out/bun.json", "/out/arm64-v8a/libbun.so"))
        assertFalse(plan.include)
        assertNull(plan.warning)
        assertEquals(1, plan.missing.size)
        val message = plan.missing.single()
        assertTrue(message, "1.4.5" in message && "/out/bun.json" in message && "/out/arm64-v8a/libbun.so" in message)
        assertTrue(message, "python3 -I -B android/runtime/fetch-bun.py --from-lock --abi arm64-v8a" in message)
    }

    @Test
    fun theStageCommandListsEveryAbiOfTheBuild() {
        val message = plan("1.4.5", debuggable = false, absent = listOf("/out/bun.json"), abis = both).missing.single()
        assertTrue(message, "--from-lock --abi arm64-v8a --abi x86_64" in message)
    }

    @Test
    fun aDebuggableBuildBundlesTheStagedPinnedBun() {
        assertEquals(BunPlan(include = true), plan("1.4.5", debuggable = true, absent = emptyList()))
    }

    @Test
    fun aDebuggableBuildOnlyWarnsWhenThePinnedBunIsNotStaged() {
        val plan = plan("1.4.5", debuggable = true, absent = listOf("/out/bun.json"))
        assertFalse(plan.include)
        assertTrue(plan.missing.isEmpty())
        val warning = plan.warning ?: error("expected a warning")
        assertTrue(warning, "1.4.5" in warning && "/out/bun.json" in warning && "fetch-bun.py --from-lock" in warning)
    }

    @Test
    fun aBunStagedForOnlySomeAbisCountsAsNotStaged() {
        val absent = listOf("/out/x86_64/libbun.so")
        assertFalse(plan("1.4.5", debuggable = true, absent = absent, abis = both).include)
        assertEquals(1, plan("1.4.5", debuggable = false, absent = absent, abis = both).missing.size)
    }

    @Test
    fun aNullPinPackagesAStagedBunInADebuggableBuildOnly() {
        assertEquals(BunPlan(include = true), plan(null, debuggable = true, absent = emptyList()))
        assertEquals(BunPlan(include = false), plan(null, debuggable = false, absent = emptyList()))
    }

    @Test
    fun aNullPinNeverFailsOrWarnsAboutBun() {
        for (debuggable in listOf(true, false)) {
            assertEquals(BunPlan(include = false), plan(null, debuggable, absent = listOf("/out/bun.json")))
        }
    }

    @Test
    fun noAbiMeansNothingIsStaged() {
        assertFalse(BunPackaging.plan("1.4.5", true, emptyList(), emptyList()).include)
    }

    @Test
    fun absentInputsListsBunJsonAndEveryMissingLibrary() {
        val directory = folder.newFolder("bun-out")
        assertEquals(
            listOf("$directory/bun.json", "$directory/arm64-v8a/libbun.so", "$directory/x86_64/libbun.so"),
            BunPackaging.absentInputs(directory, both),
        )
        File(directory, "bun.json").writeText("{}")
        File(directory, "arm64-v8a").mkdirs()
        File(directory, "arm64-v8a/libbun.so").writeText("")
        assertEquals(listOf("$directory/x86_64/libbun.so"), BunPackaging.absentInputs(directory, both))
        assertTrue(BunPackaging.absentInputs(directory, arm).isEmpty())
    }

    private fun lock(bun: Any? = pinned()): Map<String, Any?> = mapOf("schema" to 1, "bun" to bun)

    private fun pinned(): Map<String, Any?> = mapOf(
        "version" to "1.4.5",
        "source" to mapOf(
            "repository" to "https://github.com/oven-sh/bun",
            "tag" to "bun-v1.4.5",
            "commit" to "a".repeat(40),
            "webkit" to mapOf("repository" to "https://github.com/oven-sh/WebKit", "commit" to "b".repeat(40)),
        ),
        "archives" to mapOf(
            "arm64-v8a" to mapOf("binarySha256" to "1".repeat(64), "binarySize" to 100),
            "x86_64" to mapOf("binarySha256" to "2".repeat(64), "binarySize" to 200L),
        ),
    )

    private fun staged(kind: String = "lock", version: String = "1.4.5") = mutableMapOf<String, Any?>(
        "schema" to 1,
        "version" to version,
        "abis" to mapOf(
            "arm64-v8a" to mapOf("sha256" to "1".repeat(64), "size" to 100L),
            "x86_64" to mapOf("sha256" to "2".repeat(64), "size" to 200),
        ),
        "source" to mapOf(
            "kind" to kind,
            "tag" to "bun-v1.4.5",
            "commit" to "a".repeat(40),
            "webkit" to mapOf("commit" to "b".repeat(40)),
        ),
    )

    private fun problems(bun: Map<*, *>, required: Boolean = true, abis: List<String> = both, lock: Map<*, *> = lock()) =
        BunPackaging.pinProblems(lock, bun, abis, required)

    @Test
    fun aBunStagedFromTheLockMatchesItsPin() {
        assertEquals(emptyList<String>(), problems(staged()))
    }

    @Test
    fun aNullPinHasNothingToCompare() {
        assertEquals(emptyList<String>(), problems(staged(version = "9.9.9"), lock = lock(null)))
    }

    @Test
    fun aDifferentVersionIsReportedWithTheCommandThatRestages() {
        val found = problems(staged(version = "1.4.6")).single()
        assertTrue(found, "version is \"1.4.6\"" in found && "bun.version is \"1.4.5\"" in found && "--from-lock" in found)
    }

    @Test
    fun aDifferentBinaryDigestOrSizeIsReportedPerAbi() {
        val bun = staged()
        bun["abis"] = mapOf(
            "arm64-v8a" to mapOf("sha256" to "9".repeat(64), "size" to 100),
            "x86_64" to mapOf("sha256" to "2".repeat(64), "size" to 201),
        )
        val found = problems(bun)
        assertEquals(2, found.size)
        assertTrue(found[0], "abis.arm64-v8a.sha256" in found[0])
        assertTrue(found[1], "abis.x86_64.size is 201" in found[1])
    }

    @Test
    fun onlyThePackagedAbisAreCompared() {
        val bun = staged()
        bun["abis"] = mapOf("arm64-v8a" to mapOf("sha256" to "1".repeat(64), "size" to 100))
        assertEquals(emptyList<String>(), problems(bun, abis = arm))
        assertEquals(2, problems(bun, abis = both).size)
    }

    @Test
    fun anAbiTheLockDoesNotPinIsReported() {
        val found = problems(staged(), abis = listOf("x86"), lock = lock()).single()
        assertTrue(found, "pins no Bun for x86" in found)
    }

    @Test
    fun aRequiredBuildRefusesABunThatDidNotComeFromTheLock() {
        val found = problems(staged(kind = "github-release")).single()
        assertTrue(found, "source.kind is \"github-release\"" in found)
        assertEquals(emptyList<String>(), problems(staged(kind = "github-release"), required = false))
    }

    @Test
    fun aMissingSourceIsNotFromTheLock() {
        val bun = staged()
        bun.remove("source")
        assertEquals(1, problems(bun).size)
        assertEquals(emptyList<String>(), problems(bun, required = false))
    }

    @Test
    fun aLockSourceMustNameTheSameTagAndCommits() {
        val bun = staged()
        bun["source"] = mapOf(
            "kind" to "lock",
            "tag" to "bun-v1.4.4",
            "commit" to "c".repeat(40),
            "webkit" to mapOf("commit" to "d".repeat(40)),
        )
        val found = problems(bun, required = false)
        assertEquals(3, found.size)
        assertTrue(found.any { "source.tag" in it } && found.any { "source.commit" in it } && found.any { "source.webkit.commit" in it })
    }
}
