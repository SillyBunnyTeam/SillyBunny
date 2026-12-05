package io.github.sillybunnyteam.sillybunny.runtime

import android.system.ErrnoException
import android.system.Os
import android.system.OsConstants
import java.io.DataInputStream
import java.io.File
import java.io.IOException

/**
 * Whether the bundled Bun can run on this device. Every consumer reads it through [RuntimePaths.canRunBun], so
 * there is one rule: first run, the server, Repair and Settings all follow it.
 *
 * Bun embeds JavaScriptCore. WebKit's `Source/WTF/wtf/PageBlock.h` defines `CeilingOnPageSize` as 4 KB for
 * `CPU(X86_64)` and 64 KB for Linux on `CPU(ARM64)`, and `pageSize()` in `PageBlock.cpp` aborts with
 * `RELEASE_ASSERT_WITH_MESSAGE(s_pageSize <= CeilingOnPageSize)`. So an x86_64 Bun aborts at startup on a kernel
 * with 16 KB pages (the API 37 `google_apis_ps16k` emulator), and an arm64 Bun runs on 4 KB and 16 KB pages.
 * Release APKs carry `arm64-v8a` only; x86_64 builds exist for emulators.
 */
object BunSupport {
    private const val X86_64 = "x86_64"
    private const val ARM64 = "arm64-v8a"
    private const val X86_64_PAGE_SIZE_CEILING = 4096L
    private const val DEFAULT_PAGE_SIZE = 4096L

    private const val ELF_HEADER_BYTES = 20
    private const val EI_DATA = 5
    private const val ELFDATA2LSB = 1
    private const val E_MACHINE = 18
    private const val EM_X86_64 = 62
    private const val EM_AARCH64 = 183
    private val ELF_MAGIC = byteArrayOf(0x7f, 'E'.code.toByte(), 'L'.code.toByte(), 'F'.code.toByte())

    /**
     * [abi] is the ABI of the Bun binary the app runs (see [abiOf]), null when it is unknown. An unknown binary is
     * not ruled out: the rule names only the combination that is known to abort.
     */
    fun canRun(abi: String?, pageSize: Long): Boolean = !(abi == X86_64 && pageSize > X86_64_PAGE_SIZE_CEILING)

    /**
     * The ABI that [binary] was built for, from the `e_machine` field of its ELF header, or null when it is not a
     * little-endian x86_64 or arm64 ELF file. The binary is the source of truth because it, and not the
     * device's ABI list, decides which `CeilingOnPageSize` the binary has: an arm64 Bun that runs translated on an
     * x86_64 device is still an arm64 build.
     */
    fun abiOf(binary: File): String? {
        val header = ByteArray(ELF_HEADER_BYTES)
        try {
            DataInputStream(binary.inputStream()).use { it.readFully(header) }
        } catch (_: IOException) {
            // Also the end of a file shorter than an ELF header.
            return null
        }
        if (!header.copyOf(ELF_MAGIC.size).contentEquals(ELF_MAGIC)) return null
        if (header[EI_DATA].toInt() != ELFDATA2LSB) return null
        val machine = (header[E_MACHINE].toInt() and 0xff) or ((header[E_MACHINE + 1].toInt() and 0xff) shl 8)
        return when (machine) {
            EM_X86_64 -> X86_64
            EM_AARCH64 -> ARM64
            else -> null
        }
    }

    /** The kernel's page size in bytes. When `sysconf` fails, 4 KB, which the rule accepts for every ABI. */
    fun devicePageSize(): Long = try {
        Os.sysconf(OsConstants._SC_PAGESIZE)
    } catch (_: ErrnoException) {
        DEFAULT_PAGE_SIZE
    }
}
