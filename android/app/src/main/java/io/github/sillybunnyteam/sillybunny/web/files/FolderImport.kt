package io.github.sillybunnyteam.sillybunny.web.files

import android.content.Context
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.util.Log
import android.webkit.ValueCallback
import androidx.annotation.MainThread
import io.github.sillybunnyteam.sillybunny.web.WebFileChooser
import java.io.File
import java.io.IOException
import java.util.UUID
import java.util.concurrent.CancellationException
import java.util.concurrent.Executor
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors

internal sealed interface FolderState {
    /** [name] is the account folder that was found, from the picked folder on. */
    data class Picked(val name: String) : FolderState
    data object Cancelled : FolderState
    data class Copying(val done: Int, val total: Int) : FolderState

    /** [path] is the copy, which the server can read until the page releases it. */
    data class Copied(val path: String) : FolderState
    data class Failed(val reason: FolderFailure) : FolderState
}

internal enum class FolderFailure { NOT_FOUND, NO_EXTENSIONS, SEVERAL, STORAGE, UNREADABLE }

/**
 * Gives the server a SillyTavern folder that the user picks.
 *
 * Android gives an app no path into shared storage or into another app's files, and the server reads only paths. The
 * user picks the folder in the system picker, which is also the permission to read it, and the app copies the account
 * in it to a private folder. Termux offers its home folder in that picker, so an install in Termux works too.
 *
 * The page never names a path. One folder is held at a time. Each has a copy of its own, because the server may still
 * read the copy of a page that is gone.
 */
@MainThread
internal class FolderImport(
    private val context: Context,
    private val report: (FolderState) -> Unit,
    private val openTree: (Uri) -> FolderSource = { DocumentTree(context.contentResolver, it) },
    private val staging: File = File(context.noBackupFilesDir, "folder-import"),
    private val process: String = PROCESS,
    worker: Executor? = null,
    private val main: Executor = Handler(Looper.getMainLooper()).let { handler -> Executor(handler::post) },
    private val clock: () -> Long = SystemClock::elapsedRealtime,
) {
    private class Picked(val source: FolderSource, val account: FolderEntry)
    private class StepOutcome(val state: FolderState, val picked: Picked? = null)

    private class Job(val folder: File) {
        @Volatile
        var cancelled = false
        var picked: Picked? = null
        var copying = false
        var copied = false
    }

    private val ownedWorker: ExecutorService? = if (worker == null) {
        Executors.newSingleThreadExecutor { task -> Thread(task, "folder-import").apply { isDaemon = true } }
    } else {
        null
    }
    private val workerExecutor: Executor = worker ?: checkNotNull(ownedWorker)
    private var job: Job? = null

    init {
        // The server ends with the process, so nothing reads the copies of an earlier one.
        workerExecutor.execute {
            staging.listFiles { left -> !left.name.startsWith(process) }?.forEach(File::deleteRecursively)
        }
    }

    fun pick(chooser: WebFileChooser) {
        release()
        val current = Job(File(staging, "$process-${UUID.randomUUID()}")).also { job = it }
        chooser.pickFolder(
            ValueCallback { uris ->
                val tree = uris?.firstOrNull()
                when {
                    current.cancelled -> Unit
                    tree == null -> finish(current, StepOutcome(FolderState.Cancelled))
                    else -> work(current) { find(tree) }
                }
            },
        )
    }

    fun copy(part: FolderPart) {
        val current = job
        val picked = current?.picked
        if (picked == null || current.copied) {
            report(FolderState.Cancelled)
            return
        }
        if (current.copying) return
        current.copying = true
        work(current) { StepOutcome(copy(current, picked, part)) }
    }

    fun release() = end(keepCopied = false)

    /**
     * The page is gone: it was reloaded, or Android ended its renderer. The server still reads a finished copy for the
     * import that the page began, so that copy stays until the app starts again.
     */
    fun abandon() = end(keepCopied = true)

    fun shutdown() {
        release()
        ownedWorker?.shutdown()
    }

    private fun end(keepCopied: Boolean) {
        val current = job ?: return
        job = null
        current.cancelled = true
        if (current.copying && !(keepCopied && current.copied)) workerExecutor.execute { current.folder.deleteRecursively() }
    }

    private fun work(current: Job, step: () -> StepOutcome) {
        workerExecutor.execute {
            val outcome = try {
                step()
            } catch (_: CancellationException) {
                return@execute
            } catch (_: MissingExtensionsException) {
                StepOutcome(FolderState.Failed(FolderFailure.NO_EXTENSIONS))
            } catch (_: StorageFullException) {
                StepOutcome(FolderState.Failed(FolderFailure.STORAGE))
            } catch (failure: IOException) {
                Log.w(TAG, "The folder could not be read", failure)
                StepOutcome(FolderState.Failed(FolderFailure.UNREADABLE))
            }
            main.execute { finish(current, outcome) }
        }
    }

    private fun find(tree: Uri): StepOutcome {
        val source = openTree(tree)
        return when (val result = SillyTavernFolder.find(source)) {
            is SillyTavernFolder.Result.Found -> StepOutcome(FolderState.Picked(result.path), Picked(source, result.account))
            SillyTavernFolder.Result.NotFound -> StepOutcome(FolderState.Failed(FolderFailure.NOT_FOUND))
            SillyTavernFolder.Result.Several -> StepOutcome(FolderState.Failed(FolderFailure.SEVERAL))
        }
    }

    private fun copy(current: Job, picked: Picked, part: FolderPart): FolderState {
        var reportedAt = clock() - PROGRESS_MILLIS
        FolderCopy(
            source = picked.source,
            account = picked.account,
            target = current.folder,
            part = part,
            usableBytes = { context.noBackupFilesDir.usableSpace },
            isCancelled = { current.cancelled },
            onProgress = { done, total ->
                val now = clock()
                if (now - reportedAt >= PROGRESS_MILLIS) {
                    reportedAt = now
                    main.execute { if (!current.cancelled) report(FolderState.Copying(done, total)) }
                }
            },
        ).run()
        return FolderState.Copied(current.folder.absolutePath)
    }

    private fun finish(current: Job, outcome: StepOutcome) {
        if (current.cancelled) return
        if (outcome.picked != null) current.picked = outcome.picked
        val state = outcome.state
        current.copied = state is FolderState.Copied
        if (state is FolderState.Cancelled || state is FolderState.Failed) release()
        report(state)
    }

    private companion object {
        val PROCESS = UUID.randomUUID().toString()
        const val TAG = "FolderImport"
        const val PROGRESS_MILLIS = 500L
    }
}
