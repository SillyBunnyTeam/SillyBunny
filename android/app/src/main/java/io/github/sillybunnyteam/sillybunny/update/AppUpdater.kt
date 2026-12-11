package io.github.sillybunnyteam.sillybunny.update

import android.app.Application
import android.content.Context
import android.content.SharedPreferences
import android.os.FileObserver
import android.os.Handler
import android.os.Looper
import androidx.activity.ComponentActivity
import androidx.annotation.VisibleForTesting
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.ViewModelProvider
import io.github.sillybunnyteam.sillybunny.BuildConfig
import java.io.File
import java.io.IOException
import java.io.InterruptedIOException
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.RejectedExecutionException
import java.util.concurrent.TimeUnit

enum class UpdatePhase {
    IDLE,
    CHECKING,
    AVAILABLE,
    REQUIRED,
    DOWNLOADING,
    AWAITING_SOURCE_PERMISSION,
    INSTALLING,
    ERROR,
    UP_TO_DATE,
    UPDATED,
}

data class UpdateUiState(
    val enabled: Boolean = true,
    val channel: AppUpdateChannel = AppUpdateChannel.defaultFor(BuildConfig.DEFAULT_REF),
    val visible: Boolean = false,
    val phase: UpdatePhase = UpdatePhase.IDLE,
    val candidate: UpdateCandidate? = null,
    val blocked: BlockedUpdateStatus? = null,
    val downloadedBytes: Long = 0,
    val totalBytes: Long = 0,
    val lastResult: UpdateCheckResult? = null,
    val updatedVersionCode: Long? = null,
    val initialized: Boolean = false,
)

class AppUpdater internal constructor(
    application: Application,
    private val repository: UpdateRepository,
    private val autoCheckDelayMillis: Long = AUTO_CHECK_DELAY_MILLIS,
) : AndroidViewModel(application) {
    constructor(application: Application) : this(application, UpdateRepository(application))

    private val context: Application = application
    private val store = UpdateStore(context, repository.defaultRef)
    private val main = Handler(Looper.getMainLooper())
    private val executor = Executors.newSingleThreadExecutor { work ->
        Thread(work, "apk-updater").apply { isDaemon = true }
    }
    private val preferences = context.getSharedPreferences("app_updates", Context.MODE_PRIVATE)
    private val preferenceListener = SharedPreferences.OnSharedPreferenceChangeListener { _, _ ->
        post {
            applyChannelChange(store.channel)
            refreshInstallResult()
        }
    }
    private var observer: FileObserver? = null
    private var pendingAutoCheck: Runnable? = null
    private var launched = false
    private var busy = false
    private var manualCheckRequested = false
    private var phaseBeforeManualCheck = UpdatePhase.IDLE
    private var dismissalGeneration = 0L
    private var channelGeneration = 0L
    private var channelBeforeChangeInTransfer: AppUpdateChannel? = null
    @Volatile
    private var closed = false
    @Volatile
    private var cancelDownload = false
    private var lastInstallResult: InstallResult? = null
    private var permissionScreenLaunched = false
    private var sourceApprovalBeforeLaunch = false

    @Volatile
    var serverController: ServerController = NoOpServerController
    private val installer = UpdateInstaller(
        context,
        object : ServerController {
            override fun stopForUpdate() = serverController.stopForUpdate()

            override fun resumeAfterAbandonedUpdate() = serverController.resumeAfterAbandonedUpdate()
        },
    )

    private var uiState by mutableStateOf(UpdateUiState(enabled = store.enabled, channel = store.channel))

    var state: UpdateUiState
        get() = uiState
        private set(value) {
            val transferChannel = channelBeforeChangeInTransfer
            uiState = if (transferChannel != null && value.phase !in installingPhases) {
                channelBeforeChangeInTransfer = null
                if (value.channel != transferChannel) afterTransferOfOtherChannel(value) else value
            } else {
                value
            }
        }

    var enabled: Boolean
        get() = state.enabled
        set(value) {
            store.enabled = value
            state = state.copy(enabled = value)
            if (!value) cancelPendingAutoCheck()
        }

    var channel: AppUpdateChannel
        get() = state.channel
        set(value) {
            store.channel = value
            applyChannelChange(value)
        }

    private fun applyChannelChange(value: AppUpdateChannel) {
        if (state.channel == value) return
        channelGeneration++
        state = when {
            state.phase in installingPhases -> {
                // Only the first change counts: it names the channel that the transfer started on.
                if (channelBeforeChangeInTransfer == null) channelBeforeChangeInTransfer = state.channel
                state.copy(channel = value)
            }
            state.phase == UpdatePhase.CHECKING -> state.copy(
                channel = value,
                candidate = null,
                lastResult = null,
            )
            else -> withoutResultOfOtherChannel(state.copy(channel = value))
        }
    }

    /**
     * Ends a transfer that ended on another channel than it started on. The candidate and the check result of the
     * previous channel go, so that a retry checks the current channel instead of downloading the old candidate again. An error
     * stays on screen for the user.
     */
    private fun afterTransferOfOtherChannel(value: UpdateUiState): UpdateUiState =
        if (value.phase == UpdatePhase.ERROR) {
            value.copy(candidate = null, lastResult = null)
        } else {
            withoutResultOfOtherChannel(value)
        }

    private fun withoutResultOfOtherChannel(value: UpdateUiState): UpdateUiState = value.copy(
        visible = value.visible && (value.phase == UpdatePhase.UPDATED || value.blocked != null),
        candidate = null,
        lastResult = null,
        phase = when {
            value.phase == UpdatePhase.UPDATED -> UpdatePhase.UPDATED
            value.blocked != null -> UpdatePhase.REQUIRED
            else -> UpdatePhase.IDLE
        },
    )

    val lastResult: UpdateCheckResult?
        get() = state.lastResult

    fun onLaunch() {
        if (launched) return
        launched = true
        preferences.registerOnSharedPreferenceChangeListener(preferenceListener)
        enqueue {
            val statusDirectory = File(context.filesDir, "status")
            statusDirectory.mkdirs()
            val statusObserver = object : FileObserver(
                statusDirectory,
                CLOSE_WRITE or MOVED_TO or CREATE or DELETE or MOVED_FROM,
            ) {
                override fun onEvent(event: Int, path: String?) {
                    if (path == "update-blocked.json" && !closed) {
                        loadBlockedStatus()
                    }
                }
            }
            synchronized(this) {
                if (!closed) observer = statusObserver.also { it.startWatching() }
            }
            if (closed) return@enqueue
            ApkVerifier.installedVersionCode(context)?.let { store.reconcileInstalledVersion(it) }
            installer.reconcileAfterLaunch()
            // A verified download can outlive its process while the install-source grant is pending.
            val verified = store.verifiedDownload()
            if (store.activeSessionId == null) {
                if (verified == null) store.clearDownload()
                File(context.cacheDir, "updates").listFiles()?.forEach { file ->
                    if (file.name.startsWith("update-") && file.extension in setOf("part", "apk")) {
                        store.ownedDownload(file.absolutePath)?.takeIf { it != verified?.apk }?.delete()
                    }
                }
            }
            loadBlockedStatus()
            val replacement = store.consumeReplacement()
            post {
                applyChannelChange(store.channel)
                state = state.copy(initialized = true)
                if (replacement != null) {
                    state = state.copy(
                        visible = true,
                        updatedVersionCode = replacement,
                        phase = if (state.blocked != null) UpdatePhase.REQUIRED else UpdatePhase.UPDATED,
                    )
                }
                refreshInstallResult()
                val approved = sourceApprovalBeforeLaunch
                sourceApprovalBeforeLaunch = false
                val resumed = verified != null && resumeVerifiedDownload(verified, approved)
                if (enabled && !resumed) scheduleAutomaticCheck()
            }
        }
    }

    private fun scheduleAutomaticCheck() {
        cancelPendingAutoCheck()
        val scheduledGeneration = dismissalGeneration
        val task = Runnable {
            pendingAutoCheck = null
            if (!closed && enabled && !manualCheckRequested && state.lastResult == null && state.phase !in installingPhases) {
                check(automatic = true, expectedGeneration = scheduledGeneration)
            }
        }
        pendingAutoCheck = task
        if (autoCheckDelayMillis <= 0L) {
            task.run()
        } else {
            main.postDelayed(task, autoCheckDelayMillis)
        }
    }

    private fun cancelPendingAutoCheck() {
        pendingAutoCheck?.let(main::removeCallbacks)
        pendingAutoCheck = null
    }

    fun checkNow() = check(automatic = false)

    fun later() {
        dismissalGeneration++
        manualCheckRequested = false
        if (state.phase == UpdatePhase.DOWNLOADING) cancelDownload = true
        if (state.phase == UpdatePhase.AWAITING_SOURCE_PERMISSION) {
            permissionScreenLaunched = false
            enqueue { store.clearDownload() }
            state = state.copy(phase = UpdatePhase.AVAILABLE)
        }
        state = state.copy(visible = false)
    }

    fun requestUpdate() {
        if (busy || state.phase in installingPhases) return
        val candidate = state.candidate ?: return checkNow()
        busy = true
        cancelDownload = false
        permissionScreenLaunched = false
        state = state.copy(
            visible = true,
            phase = UpdatePhase.DOWNLOADING,
            downloadedBytes = 0,
            totalBytes = candidate.manifest.asset.size,
        )
        enqueue {
            try {
                var lastProgress = 0L
                val apk = repository.download(candidate) { received, total ->
                    if (closed || cancelDownload) throw InterruptedIOException()
                    val now = System.nanoTime()
                    if (received == total || now - lastProgress >= 100_000_000L) {
                        lastProgress = now
                        post { state = state.copy(downloadedBytes = received, totalBytes = total) }
                    }
                }
                if (!store.rememberVerifiedDownload(apk, candidate.manifest.versionCode)) {
                    apk.delete()
                    throw IOException()
                }
                if (closed || cancelDownload) {
                    store.clearDownload()
                    post {
                        busy = false
                        state = state.copy(phase = UpdatePhase.AVAILABLE)
                    }
                    return@enqueue
                }
                post {
                    busy = false
                    if (cancelDownload) {
                        enqueue { store.clearDownload() }
                        state = state.copy(phase = UpdatePhase.AVAILABLE)
                        return@post
                    }
                    if (installer.canInstall()) beginInstall(apk, candidate.manifest.versionCode) else {
                        state = state.copy(phase = UpdatePhase.AWAITING_SOURCE_PERMISSION)
                    }
                }
                if (closed) store.clearDownload()
            } catch (_: Exception) {
                store.clearDownload()
                post {
                    busy = false
                    state = state.copy(phase = if (cancelDownload) UpdatePhase.AVAILABLE else UpdatePhase.ERROR)
                }
            }
        }
    }

    fun takeUnknownSourcesRequest(): Boolean {
        if (state.phase != UpdatePhase.AWAITING_SOURCE_PERMISSION || permissionScreenLaunched) return false
        permissionScreenLaunched = true
        return true
    }

    fun unknownSourcesIntent() = installer.unknownSourcesIntent()

    fun resumeAfterSourceApproval() {
        if (!state.initialized) {
            // Android 11 kills the app when the grant changes. The new process gets the Settings result
            // during its first resume, before the launch work restores the verified download from the store.
            sourceApprovalBeforeLaunch = true
            return
        }
        if (state.phase != UpdatePhase.AWAITING_SOURCE_PERMISSION) return
        permissionScreenLaunched = false
        val candidate = state.candidate
        val verified = store.verifiedDownload()
        val targetVersion = candidate?.manifest?.versionCode ?: verified?.versionCode
        val apk = (store.downloadedApk?.let(::File) ?: verified?.apk)?.takeIf(File::isFile)
        if (installer.canInstall() && targetVersion != null && apk != null) {
            beginInstall(apk, targetVersion)
        } else {
            enqueue { store.clearDownload() }
            state = state.copy(visible = true, phase = UpdatePhase.ERROR)
        }
    }

    fun sourceSettingsUnavailable() {
        permissionScreenLaunched = false
        enqueue { store.clearDownload() }
        state = state.copy(visible = true, phase = UpdatePhase.ERROR)
    }

    fun onForeground() {
        if (store.lastInstallResult.outcome == InstallOutcome.AWAITING_USER_ACTION) {
            UpdateForeground.currentActivity()?.let(installer::resumePendingUserAction)
        }
        refreshInstallResult()
        enqueue { loadBlockedStatus() }
    }

    private fun check(automatic: Boolean, expectedGeneration: Long = dismissalGeneration) {
        if (closed || state.phase in installingPhases) return
        cancelPendingAutoCheck()
        if (!automatic) {
            if (state.phase != UpdatePhase.CHECKING) phaseBeforeManualCheck = state.phase
            manualCheckRequested = true
            state = state.copy(visible = true, phase = UpdatePhase.CHECKING)
        }
        if (busy) return
        busy = true
        val startedGeneration = if (automatic) expectedGeneration else dismissalGeneration
        val startedChannelGeneration = channelGeneration
        val retainedPhase = state.phase.takeIf {
            automatic && state.visible && it in setOf(UpdatePhase.ERROR, UpdatePhase.UPDATED)
        }
        enqueue {
            val result = repository.check()
            post {
                busy = false
                if (startedChannelGeneration != channelGeneration) {
                    val restartManual = manualCheckRequested
                    manualCheckRequested = false
                    if (restartManual) {
                        check(automatic = false)
                    } else if (state.phase == UpdatePhase.CHECKING) {
                        val preserveUpdated = state.updatedVersionCode != null && state.blocked == null
                        state = state.copy(
                            visible = state.visible && (state.blocked != null || preserveUpdated),
                            candidate = null,
                            lastResult = null,
                            phase = when {
                                state.blocked != null -> UpdatePhase.REQUIRED
                                preserveUpdated -> UpdatePhase.UPDATED
                                else -> UpdatePhase.IDLE
                            },
                        )
                    }
                    return@post
                }
                // Nothing to report: the limit lifts by itself, and the next automatic check runs at the next app start.
                if (automatic && !manualCheckRequested && result == UpdateCheckResult.Failed(UpdateCheckFailure.RATE_LIMITED)) {
                    // A manual request that the user dismissed while this check ran left the phase at CHECKING.
                    if (state.phase == UpdatePhase.CHECKING) state = state.copy(phase = phaseAfterDismissedCheck())
                    return@post
                }
                val candidate = (result as? UpdateCheckResult.Available)?.candidate
                val keepPreviousPresentation = retainedPhase != null && !manualCheckRequested
                val phase = when {
                    candidate != null -> UpdatePhase.AVAILABLE
                    state.blocked != null -> UpdatePhase.REQUIRED
                    keepPreviousPresentation -> retainedPhase
                    !automatic && result is UpdateCheckResult.Failed -> UpdatePhase.ERROR
                    state.updatedVersionCode != null -> UpdatePhase.UPDATED
                    result is UpdateCheckResult.Failed -> UpdatePhase.ERROR
                    else -> UpdatePhase.UP_TO_DATE
                }
                val shouldShowAutomatic = startedGeneration == dismissalGeneration && (
                    candidate != null ||
                        state.blocked != null ||
                        (state.updatedVersionCode != null && result !is UpdateCheckResult.Failed) ||
                        retainedPhase != null
                    )
                state = state.copy(
                    visible = manualCheckRequested || shouldShowAutomatic,
                    phase = phase,
                    candidate = candidate,
                    lastResult = result,
                )
                manualCheckRequested = false
            }
        }
    }

    /** Continues a download that waited for the install-source grant in an earlier process. */
    private fun resumeVerifiedDownload(download: UpdateStore.VerifiedDownload, approved: Boolean): Boolean {
        if (!approved || busy || state.phase in installingPhases) {
            enqueue { if (store.verifiedDownload() == download) store.clearDownload() }
            return false
        }
        if (installer.canInstall()) {
            state = state.copy(visible = true)
            beginInstall(download.apk, download.versionCode)
        } else {
            enqueue { store.clearDownload() }
            state = state.copy(visible = true, phase = UpdatePhase.ERROR)
        }
        return true
    }

    private fun beginInstall(apk: File, versionCode: Long) {
        busy = true
        state = state.copy(phase = UpdatePhase.INSTALLING)
        enqueue {
            try {
                installer.install(apk, versionCode)
                post { busy = false }
            } catch (_: UnknownSourcesRequiredException) {
                post {
                    busy = false
                    permissionScreenLaunched = false
                    state = state.copy(visible = true, phase = UpdatePhase.AWAITING_SOURCE_PERMISSION)
                }
            } catch (_: Exception) {
                store.clearDownload()
                post {
                    busy = false
                    state = state.copy(visible = true, phase = UpdatePhase.ERROR)
                }
            }
        }
    }

    /** [phaseBeforeManualCheck], corrected for a blocked status that changed while the check ran. */
    private fun phaseAfterDismissedCheck(): UpdatePhase = when {
        state.blocked != null -> UpdatePhase.REQUIRED
        phaseBeforeManualCheck != UpdatePhase.REQUIRED -> phaseBeforeManualCheck
        state.updatedVersionCode != null -> UpdatePhase.UPDATED
        else -> UpdatePhase.IDLE
    }

    private fun loadBlockedStatus() {
        val blocked = BlockedUpdateStatus.read(context.filesDir)?.takeUnless {
            it.satisfiedBy(ApkVerifier.installedVersionCode(context))
        }
        post {
            val appeared = blocked != null && blocked != state.blocked
            state = state.copy(
                blocked = blocked,
                visible = state.visible || appeared,
                phase = when {
                    appeared && state.candidate == null && state.phase !in installingPhases -> UpdatePhase.REQUIRED
                    blocked == null && state.phase == UpdatePhase.REQUIRED -> UpdatePhase.IDLE
                    else -> state.phase
                },
            )
        }
    }

    private fun refreshInstallResult() {
        val result = store.lastInstallResult
        if (lastInstallResult == result) return
        lastInstallResult = result
        val phase = when (result.outcome) {
            InstallOutcome.AWAITING_USER_ACTION, InstallOutcome.VERIFYING -> UpdatePhase.INSTALLING
            InstallOutcome.FAILED, InstallOutcome.ABORTED -> UpdatePhase.ERROR
            InstallOutcome.SUCCESS -> if (state.blocked != null) UpdatePhase.REQUIRED else UpdatePhase.UPDATED
            InstallOutcome.IDLE -> return
        }
        state = state.copy(
            visible = state.visible || result.outcome in setOf(
                InstallOutcome.FAILED,
                InstallOutcome.ABORTED,
                InstallOutcome.SUCCESS,
            ),
            phase = phase,
        )
        if (result.outcome in setOf(InstallOutcome.SUCCESS, InstallOutcome.FAILED, InstallOutcome.ABORTED)) {
            store.lastInstallResult = InstallResult()
        }
        if (result.outcome == InstallOutcome.FAILED || result.outcome == InstallOutcome.ABORTED) {
            // The install stopped the server before the user could decline or the session could fail.
            enqueue {
                try {
                    serverController.resumeAfterAbandonedUpdate()
                } catch (_: Exception) {
                    // The server controller reports its own failures; the updater stays usable.
                }
            }
        }
    }

    override fun onCleared() {
        cancelPendingAutoCheck()
        synchronized(this) {
            closed = true
            observer?.stopWatching()
        }
        preferences.unregisterOnSharedPreferenceChangeListener(preferenceListener)
        executor.shutdownNow()
        if (!busy && state.phase !in installingPhases && store.activeSessionId == null) {
            store.clearDownload()
        }
    }

    @VisibleForTesting
    internal fun awaitWorkerForTest() {
        val done = CountDownLatch(1)
        enqueue { done.countDown() }
        done.await(10, TimeUnit.SECONDS)
    }

    private fun enqueue(work: () -> Unit) {
        if (closed) return
        try {
            executor.execute { if (!closed) work() }
        } catch (_: RejectedExecutionException) {
            // FileObserver may deliver its final event concurrently with activity teardown.
        }
    }

    private fun post(work: () -> Unit) {
        main.post { if (!closed) work() }
    }

    companion object {
        /** Defer automatic GitHub Releases checks off the cold-start critical path while keeping blocked-status immediate. */
        internal const val AUTO_CHECK_DELAY_MILLIS = 60_000L

        private val installingPhases = setOf(
            UpdatePhase.DOWNLOADING,
            UpdatePhase.AWAITING_SOURCE_PERMISSION,
            UpdatePhase.INSTALLING,
        )

        fun forActivity(activity: ComponentActivity): AppUpdater =
            ViewModelProvider(
                activity,
                ViewModelProvider.AndroidViewModelFactory(activity.application),
            )[AppUpdater::class.java]
    }
}
