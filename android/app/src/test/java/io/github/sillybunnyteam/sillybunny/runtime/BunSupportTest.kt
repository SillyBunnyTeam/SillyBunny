package io.github.sillybunnyteam.sillybunny.runtime

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File

class BunSupportTest {
    @get:Rule
    val temporary = TemporaryFolder()

    @Test
    fun arm64RunsBunWithFourAndSixteenKilobytePages() {
        assertTrue(BunSupport.canRun("arm64-v8a", 4096))
        assertTrue(BunSupport.canRun("arm64-v8a", 16384))
    }

    @Test
    fun x86_64RunsBunOnlyWithFourKilobytePages() {
        assertTrue(BunSupport.canRun("x86_64", 4096))
        assertFalse(BunSupport.canRun("x86_64", 16384))
        assertFalse(BunSupport.canRun("x86_64", 65536))
    }

    @Test
    fun anUnknownBinaryIsNotRuledOut() {
        assertTrue(BunSupport.canRun(null, 16384))
    }

    @Test
    fun readsTheArchitectureFromTheElfHeader() {
        assertEquals("x86_64", BunSupport.abiOf(elf(machine = 62)))
        assertEquals("arm64-v8a", BunSupport.abiOf(elf(machine = 183)))
    }

    @Test
    fun anythingThatIsNotAKnownLittleEndianElfHasNoAbi() {
        assertNull(BunSupport.abiOf(elf(machine = 40)))
        assertNull(BunSupport.abiOf(elf(machine = 62, dataEncoding = 2)))
        assertNull(BunSupport.abiOf(File(temporary.root, "missing")))
        assertNull(BunSupport.abiOf(temporary.newFile("text").apply { writeText("native libbun.so, not an ELF") }))
        assertNull(BunSupport.abiOf(temporary.newFile("magic").apply { writeBytes(BunTestBinaries.ELF_MAGIC) }))
        assertNull(BunSupport.abiOf(temporary.newFolder("directory")))
    }

    private fun elf(machine: Int, dataEncoding: Int = 1): File =
        temporary.newFile().apply { writeBytes(BunTestBinaries.elf(machine, dataEncoding)) }
}
