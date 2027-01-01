package io.github.sillybunnyteam.sillybunny.web.files

import android.system.ErrnoException
import android.system.OsConstants
import java.io.File
import java.io.IOException
import java.util.concurrent.CancellationException

internal enum class FolderPart { ACCOUNT, EXTENSIONS }

/** The device has no room for the copy and for the import that follows it. */
internal class StorageFullException(cause: Throwable? = null) : IOException("Not enough free storage", cause)

internal class MissingExtensionsException : IOException("No third-party extensions folder was found")

/**
 * Copies [account] of [source] into [target], a new folder of the app. Blocking; what a failed copy wrote stays, for the
 * caller to delete.
 *
 * It lists every file first, so that a copy that cannot fit stops before it fills the device: the import writes each
 * file a second time while the copy still exists. A provider may report no sizes, and a full device then ends the copy.
 */
internal class FolderCopy(
    private val source: FolderSource,
    private val account: FolderEntry,
    private val target: File,
    private val part: FolderPart,
    private val usableBytes: () -> Long,
    private val isCancelled: () -> Boolean,
    private val onProgress: (done: Int, total: Int) -> Unit,
) {
    private class Planned(val file: FolderEntry, val target: File)

    private var visitedEntries = 0

    fun run() {
        val files = mutableListOf<Planned>()
        makeFolder(target)
        when (part) {
            FolderPart.ACCOUNT -> plan(account, target, 0, setOf(account.id), SillyTavernFolder.IMPORTABLE_TOP_LEVEL, files)
            FolderPart.EXTENSIONS -> {
                val extensions = source.children(account).find { it.isFolder && it.name == EXTENSIONS }
                    ?: throw MissingExtensionsException()
                plan(extensions, childOf(target, extensions.name), 0, setOf(account.id, extensions.id), null, files)
            }
        }
        var plannedBytes = 0L
        val budget = usableBytes().coerceAtLeast(0L) / COPIES
        for (planned in files) {
            val size = planned.file.size.coerceAtLeast(0L)
            if (size > budget - plannedBytes) throw StorageFullException()
            plannedBytes += size
        }

        val buffer = ByteArray(BUFFER_BYTES)
        files.forEachIndexed { index, planned ->
            onProgress(index, files.size)
            copy(planned, buffer)
        }
    }

    private fun plan(
        folder: FolderEntry,
        target: File,
        depth: Int,
        ancestors: Set<String>,
        allowedTopLevel: Set<String>?,
        files: MutableList<Planned>,
    ) {
        checkCancelled()
        // A provider can follow links, and a link to a parent folder has no end.
        if (depth > MAX_DEPTH) throw IOException("The folder is too deep: ${folder.name}")
        makeFolder(target)
        // The import does not read git's own files, but its report says whether an extension had some.
        if (folder.name == GIT) return
        val names = mutableSetOf<String>()
        for (child in source.children(folder)) {
            // A provider can hold two files of one name, and the second would replace the first.
            if (!names.add(child.name)) throw IOException("Two files are named ${child.name}")
            val childTarget = childOf(target, child.name)
            if (depth == 0 && allowedTopLevel != null && child.name !in allowedTopLevel) continue
            if (++visitedEntries > MAX_ENTRIES) throw IOException("The folder has too many entries")
            if (child.isFolder) {
                if (child.id in ancestors) throw IOException("The folder contains a link loop: ${child.name}")
                plan(child, childTarget, depth + 1, ancestors + child.id, null, files)
            } else {
                files += Planned(child, childTarget)
            }
        }
    }

    private fun copy(planned: Planned, buffer: ByteArray) {
        try {
            source.open(planned.file).use { input ->
                planned.target.outputStream().use { output ->
                    while (true) {
                        checkCancelled()
                        val read = input.read(buffer)
                        if (read < 0) break
                        output.write(buffer, 0, read)
                    }
                }
            }
        } catch (failure: IOException) {
            if (generateSequence<Throwable>(failure) { it.cause }.any { it is ErrnoException && it.errno == OsConstants.ENOSPC }) {
                throw StorageFullException(failure)
            }
            throw IOException("Could not copy ${planned.file.name}", failure)
        }
    }

    /** [name] comes from another app, so it must stay one name inside [folder]. */
    private fun childOf(folder: File, name: String): File {
        if (name.isEmpty() || name == "." || name == ".." || '/' in name || '\u0000' in name) throw IOException("Unusable file name: $name")
        return File(folder, name)
    }

    private fun makeFolder(folder: File) {
        if (!folder.isDirectory && !folder.mkdirs()) {
            if (usableBytes() < BUFFER_BYTES) throw StorageFullException()
            throw IOException("Could not create ${folder.name}")
        }
    }

    private fun checkCancelled() {
        if (isCancelled()) throw CancellationException()
    }

    private companion object {
        const val COPIES = 2
        const val MAX_DEPTH = 32
        const val MAX_ENTRIES = 250_000
        const val BUFFER_BYTES = 128 * 1024
        const val EXTENSIONS = "extensions"
        const val GIT = ".git"
    }
}
