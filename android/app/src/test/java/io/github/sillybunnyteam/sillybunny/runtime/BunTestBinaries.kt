package io.github.sillybunnyteam.sillybunny.runtime

import java.io.File

/** The ELF header bytes that [BunSupport.abiOf] reads, for a stand-in `libbun.so` in tests. */
internal object BunTestBinaries {
    const val EM_X86_64 = 62
    const val EM_AARCH64 = 183
    val ELF_MAGIC = byteArrayOf(0x7f, 'E'.code.toByte(), 'L'.code.toByte(), 'F'.code.toByte())
    private const val EI_DATA = 5
    private const val E_MACHINE = 18
    private const val HEADER_BYTES = 64

    fun elf(machine: Int, dataEncoding: Int = 1): ByteArray {
        val header = ByteArray(HEADER_BYTES)
        ELF_MAGIC.copyInto(header)
        header[EI_DATA] = dataEncoding.toByte()
        header[E_MACHINE] = machine.toByte()
        header[E_MACHINE + 1] = (machine shr 8).toByte()
        return header
    }

    fun writeX86_64(target: File) = target.writeBytes(elf(EM_X86_64))

    fun writeArm64(target: File) = target.writeBytes(elf(EM_AARCH64))
}
