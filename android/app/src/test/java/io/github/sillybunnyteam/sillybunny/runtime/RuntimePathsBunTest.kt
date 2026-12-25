package io.github.sillybunnyteam.sillybunny.runtime

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File

class RuntimePathsBunTest {
    @get:Rule
    val temporary = TemporaryFolder()

    private fun paths(pageSize: Long) = RuntimePaths(
        File(temporary.root, "files"),
        File(temporary.root, "cache"),
        File(temporary.root, "lib").apply { mkdirs() },
    ) { pageSize }

    @Test
    fun noBinaryMeansBunIsNeitherBundledNorRunnable() {
        val paths = paths(4096)
        assertFalse(paths.hasBun)
        assertFalse(paths.canRunBun)
    }

    @Test
    fun arm64BunRunsOnFourAndSixteenKilobytePages() {
        for (pageSize in listOf(4096L, 16384L)) {
            val paths = paths(pageSize)
            BunTestBinaries.writeArm64(paths.bun)
            assertTrue(paths.hasBun)
            assertTrue(paths.canRunBun)
        }
    }

    @Test
    fun x86_64BunRunsOnFourKilobytePagesOnly() {
        val fourK = paths(4096)
        BunTestBinaries.writeX86_64(fourK.bun)
        assertTrue(fourK.canRunBun)

        val sixteenK = paths(16384)
        assertTrue(sixteenK.hasBun)
        assertFalse(sixteenK.canRunBun)
    }
}
