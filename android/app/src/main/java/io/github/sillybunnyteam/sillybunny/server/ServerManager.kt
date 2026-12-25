package io.github.sillybunnyteam.sillybunny.server

import android.app.ActivityManager
import android.app.Service
import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import android.os.CancellationSignal
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.system.ErrnoException
import android.system.Os
import androidx.annotation.VisibleForTesting
import androidx.core.content.ContextCompat
import io.github.sillybunnyteam.sillybunny.ServerService
import io.github.sillybunnyteam.sillybunny.runtime.RuntimeLayout
import io.github.sillybunnyteam.sillybunny.runtime.RuntimeLayoutResult
import io.github.sillybunnyteam.sillybunny.runtime.RuntimePaths
import io.github.sillybunnyteam.sillybunny.settings.AppSettings
import io.github.sillybunnyteam.sillybunny.settings.RuntimeEngine
import io.github.sillybunnyteam.sillybunny.update.ServerController
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import java.io.File
import java.io.IOException
import java.io.RandomAccessFile
import java.lang.ref.WeakReference
import java.net.HttpURLConnection
import java.net.Proxy
import java.net.URL
import java.nio.file.Files
import java.nio.file.LinkOption
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.RejectedExecutionException
import java.util.concurrent.ScheduledExecutorService
import java.util.concurrent.ScheduledFuture
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicReference

/** Starts [ServerService] with an action; unit tests replace it. */
internal fun interface ServiceStarter {
    fun start(context: Context, action: String)
}

/** Everything [ServerManager] uses from outside, so tests can replace any part. */
internal data class ServerDependencies(
    val paths: () -> RuntimePaths,
    val logsDir: File,
    val controlDir: File,
    val launcher: ProcessLauncher,
    val versionCode: () -> Long,
    val autoUpdate: () -> Boolean,
    val lastExitUserRequested: () -> Boolean,
    val launchSpecs: LaunchSpecFactory = LaunchSpecFactory.PRODUCTION,
    val scriptInterpreter: (RuntimePaths) -> List<String> = { listOf(it.bash.absolutePath, "--noprofile", "--norc") },
    val health: HealthCheck = HealthProbe(),
    val clock: () -> Long = SystemClock::elapsedRealtime,
    val restart: RestartConfig = RestartConfig(),
    val stop: StopConfig = StopConfig(),
    val scriptStop: StopConfig = BashScriptRunner.CANCEL_STOP,
    val healthPollMillis: Long = 250,
    val startupTimeoutMillis: Long = 30 * 60_000L,
    val inheritedEnvironment: () -> Map<String, String> = { System.getenv() },
    val portFree: (Int) -> Boolean = PortPolicy::loopbackPortFree,
    val portBusyDelayMillis: Long = 400,
    val serviceStarter: ServiceStarter = PLATFORM_STARTER,
    val nativeLog: NativeLog = LogcatNativeLog(),
    val crashDir: File = File(logsDir.parentFile ?: logsDir, CrashRecords.DIRECTORY),
    val nodeMaxOldSpaceSizeMb: () -> Int? = { null },
    /** The paths a setup script runs with; production rebuilds the runtime layout first (see [RuntimeLayout.ensureFresh]). */
    val setupPaths: () -> RuntimePaths = paths,
    val trimMemory: (Int, String) -> Boolean = ServerManager::sendTrimMemoryRequest,
    val useBun: () -> Boolean = { false },
) {
    companion object {
        val PLATFORM_STARTER = ServiceStarter { context, action ->
            ContextCompat.startForegroundService(context, ServerService.intent(context, action))
        }

        fun production(context: Context): ServerDependencies {
            val app = context.applicationContext
            // logsDir does not depend on nativeLibraryDir, which every launch resolves afresh.
            val stable = RuntimePaths(app.filesDir, app.cacheDir, File(app.applicationInfo.nativeLibraryDir.orEmpty()))
            val controlDir = File(stable.cacheDir, "server-process")
            val maxOldSpaceSizeMb = recommendedHeapLimitMb(app)
            return ServerDependencies(
                // A START_STICKY recreation can launch without MainActivity, so this ensures the layout too.
                paths = {
                    when (val layout = RuntimeLayout.ensure(app)) {
                        is RuntimeLayoutResult.Ready -> layout.paths
                        else -> throw LaunchUnavailableException("runtime-layout")
                    }
                },
                logsDir = stable.logsDir,
                controlDir = controlDir,
                launcher = SessionLauncher(controlDir),
                versionCode = { installedVersionCode(app) },
                autoUpdate = { AppSettings(app).autoUpdateGit },
                useBun = { AppSettings(app).runtimeEngine == RuntimeEngine.BUN },
                lastExitUserRequested = { ExitHistory.lastExitUserRequested(app) },
                crashDir = CrashRecords.directory(app),
                nodeMaxOldSpaceSizeMb = { maxOldSpaceSizeMb },
                setupPaths = {
                    when (val layout = RuntimeLayout.ensureFresh(app)) {
                        is RuntimeLayoutResult.Ready -> layout.paths
                        else -> throw LaunchUnavailableException("runtime-layout")
                    }
                },
            )
        }

        private fun recommendedHeapLimitMb(context: Context): Int {
            val manager = context.getSystemService(Context.ACTIVITY_SERVICE) as? ActivityManager
            val info = ActivityManager.MemoryInfo()
            manager?.getMemoryInfo(info)
            return ProcessEnvironment.recommendedMaxOldSpaceSizeMb(info.totalMem)
        }

        private fun installedVersionCode(context: Context): Long = try {
            val info = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                context.packageManager.getPackageInfo(context.packageName, PackageManager.PackageInfoFlags.of(0))
            } else {
                @Suppress("DEPRECATION")
                context.packageManager.getPackageInfo(context.packageName, 0)
            }
            info.longVersionCode
        } catch (_: PackageManager.NameNotFoundException) {
            0
        }
    }
}

/**
 * The single process-wide [ServerHost]. It owns the server's process group (`start.sh` under
 * an app-owned `setsid` session), its logs, health probe, bounded restart policy and stop, and the one
 * setup job, all kept alive by [ServerService].
 *
 * - Obtain it with [ServerManager.get].
 * - Wire [serverController] into `AppUpdater.serverController`, and report every activity's start and stop
 *   ([onActivityStarted], [onActivityStopped]): a server that an abandoned update stopped comes back only from
 *   a visible activity.
 * - [start], [restart] and [runSetup] start a foreground service: call them only while an activity is
 *   visible or from a user action. [stop] blocks: never call it on the main thread.
 * - Every state change happens on one worker thread, in call order.
 * - The health probe, which carries the launch token, starts only after the server's own output announced
 *   its listener on the session port, and only while the announcing server child still runs.
 * - Restarts and recovery only ever rerun `start.sh`: they never touch `data/` or `config.yaml`, never
 *   clone and never run Repair.
 */
class ServerManager internal constructor(
    context: Context,
    internal val dependencies: ServerDependencies,
) : ServerHost {
    // Only the application context is kept: the manager lives in a static field for the whole process.
    private val appContext: Context = context.applicationContext
    private val store = ServerStateStore(appContext)
    private val policy = RestartPolicy(dependencies.restart, dependencies.clock)
    private val ports = PortPolicy(store, dependencies.portFree, busyDelayMillis = dependencies.portBusyDelayMillis)
    private val escalation = StopEscalation(dependencies.stop)
    private val serverLog = RotatingLogFile(dependencies.logsDir, SERVER_LOG, LOG_FILE_BYTES, SERVER_LOG_FILES)
    private val setupLog = RotatingLogFile(dependencies.logsDir, SETUP_LOG, SETUP_LOG_FILE_BYTES, SETUP_LOG_FILES)
    private val tail = LineTail(TAIL_LINES)
    private val setupTail = LineTail(SETUP_TAIL_LINES)
    private val crashRecords = CrashRecords(dependencies.crashDir)
    private val main = Handler(Looper.getMainLooper())
    private val worker: ScheduledExecutorService = Executors.newSingleThreadScheduledExecutor { task ->
        Thread(task, "server-host").apply { isDaemon = true }
    }
    private val trimExecutor = Executors.newSingleThreadExecutor { task ->
        Thread(task, "server-trim").apply { isDaemon = true }
    }
    private val trimInFlight = AtomicBoolean(false)

    @Volatile
    private var workerThread: Thread? = null

    // Guarded by lock: what the foreground service is kept for (null when idle), and requests that the
    // worker has not handled yet, so finishing one run never releases a service a newer request needs.
    private val lock = Any()
    private var mode: ServiceMode? = null
    private var pendingServerRequests = 0
    private var pendingSetup: PendingSetup? = null

    // Guarded by lock too: started activities, and the restore of a server that stopForUpdate stopped.
    private var visibleActivities = 0
    private var updateRestore = UpdateRestore.NONE

    // Script processes started and not yet released; read before a spawn, to tell a stale git lock.
    private val liveScripts = AtomicInteger()

    @Volatile
    private var setupCancel: SetupCancel? = null

    // Written on the worker thread only; [run] is also read for diagnostics and after a test shutdown.
    private var policyState: PolicyState = store.loadPolicy()

    @Volatile
    private var run: ServerRun? = null
    private var scheduledRestart: ScheduledFuture<*>? = null

    // Weak: the platform owns the running service; this only forwards to it while it exists.
    @Volatile
    private var service: WeakReference<ServerService>? = null

    /** The measured phases of the most recent stop, for diagnostics and device tests. */
    @Volatile
    internal var lastStopTimings: StopTimings? = null
        private set

    private val mutableState = MutableStateFlow(initialState(policyState, store.launchRuntime))
    override val state: StateFlow<ServerState> = mutableState.asStateFlow()

    private val mutableSetup = MutableStateFlow<SetupState>(SetupState.Idle)
    override val setup: StateFlow<SetupState> = mutableSetup.asStateFlow()

    /**
     * What the APK updater calls on its worker thread: the awaited, bounded [stopForUpdate], and
     * [resumeAfterAbandonedUpdate] once an install ended without replacing the app. Neither throws.
     */
    val serverController: ServerController = object : ServerController {
        override fun stopForUpdate() = this@ServerManager.stopForUpdate()

        override fun resumeAfterAbandonedUpdate() = this@ServerManager.resumeAfterAbandonedUpdate()
    }

    /** True while an activity of this app is started ([onActivityStarted]); safe on any thread. */
    val activityVisible: Boolean
        get() = synchronized(lock) { visibleActivities > 0 }

    /**
     * Runs one bundled-Bash script with the [ProcessEnvironment] environment (no launch token) in its own process group.
     * [runSetup] uses it under the foreground service; it blocks, so never call it on the main thread.
     */
    val scriptRunner: ScriptRunner = BashScriptRunner(
        TrackingLauncher(dependencies.launcher, liveScripts),
        dependencies.scriptStop,
    ) {
        val paths = dependencies.setupPaths()
        prepareDirectories(paths)
        removeStaleGitLock(paths, ::setupMarker)
        ScriptLaunch(
            dependencies.scriptInterpreter(paths),
            ProcessEnvironment.build(
                paths,
                dependencies.inheritedEnvironment(),
                dependencies.versionCode(),
                dependencies.autoUpdate(),
                launchToken = null,
                maxOldSpaceSizeMb = dependencies.nodeMaxOldSpaceSizeMb(),
                useBun = dependencies.useBun(),
            ),
        )
    }

    init {
        worker.execute {
            workerThread = Thread.currentThread()
            restoreAfterProcessStart()
        }
    }

    override fun start(context: Context) = requestServer(context, ServerService.ACTION_START)

    override fun restart(context: Context) = requestServer(context, ServerService.ACTION_RESTART)

    override fun stop(timeoutMillis: Long): Boolean {
        if (Thread.currentThread() === workerThread) return handleStop()
        val stopped = AtomicBoolean(false)
        val done = CountDownLatch(1)
        try {
            worker.execute {
                try {
                    stopped.set(handleStop())
                } finally {
                    done.countDown()
                }
            }
        } catch (_: RejectedExecutionException) {
            return run == null
        }
        return try {
            done.await(timeoutMillis, TimeUnit.MILLISECONDS) && stopped.get()
        } catch (_: InterruptedException) {
            Thread.currentThread().interrupt()
            false
        }
    }

    override fun runSetup(context: Context, job: SetupJob): Boolean {
        val cancel = SetupCancel()
        val previous: SetupState
        synchronized(lock) {
            if (mode != null) return false
            val current = mutableState.value
            if (current is ServerState.Starting || current is ServerState.Running || current is ServerState.Stopping) {
                return false
            }
            mode = ServiceMode.SETUP
            pendingSetup = PendingSetup(job, cancel)
            setupCancel = cancel
            previous = mutableSetup.value
            mutableSetup.value = SetupState.Running(job, emptyList())
        }
        val started = try {
            dependencies.serviceStarter.start(context, ServerService.ACTION_SETUP)
            true
        } catch (_: RuntimeException) {
            false
        }
        if (!started) {
            synchronized(lock) {
                mode = null
                pendingSetup = null
                setupCancel = null
                mutableSetup.value = previous
            }
            return false
        }
        worker.execute(::handleSetup)
        return true
    }

    override fun cancelSetup() {
        setupCancel?.cancel(byUser = true)
    }

    override fun recentLogLines(): List<String> = tail.snapshot()

    override fun logFiles(): List<File> = (setupLog.files() + serverLog.files()).sortedBy { it.lastModified() }

    /**
     * Stops everything before an APK install: cancels a setup job, then stops the server
     * (as a user stop, so nothing restarts it), and blocks until both are gone or [UPDATE_STOP_MILLIS]
     * passes. Never throws into the updater. A server it stops is restored by [resumeAfterAbandonedUpdate].
     */
    fun stopForUpdate() {
        try {
            val deadline = System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(UPDATE_STOP_MILLIS)
            setupCancel?.cancel(byUser = false)
            while (mutableSetup.value is SetupState.Running && System.nanoTime() - deadline < 0) Thread.sleep(50)
            val remaining = TimeUnit.NANOSECONDS.toMillis(deadline - System.nanoTime())
            if (remaining > 0) {
                // Starting also covers a scheduled restart. A second install attempt finds the server already
                // stopped, so it never disarms the first one's restore.
                val serverUp = mutableState.value.let { it is ServerState.Starting || it is ServerState.Running }
                if (serverUp) synchronized(lock) { updateRestore = UpdateRestore.ARMED }
                stop(remaining)
            }
        } catch (_: InterruptedException) {
            Thread.currentThread().interrupt()
        } catch (_: RuntimeException) {
            // The updater must be able to continue whatever happened here.
        }
    }

    /**
     * After an install that did not replace the app (declined, failed or abandoned), starts the server again,
     * but only one that [stopForUpdate] stopped: further calls, and calls without such a stop, do nothing. It runs
     * on the updater's worker thread, possibly while no activity is visible; a foreground-service start would
     * then be refused, so the restore waits for the next [onActivityStarted].
     */
    fun resumeAfterAbandonedUpdate() {
        val start = synchronized(lock) {
            when {
                updateRestore != UpdateRestore.ARMED -> false
                visibleActivities == 0 -> {
                    updateRestore = UpdateRestore.PENDING
                    false
                }
                else -> {
                    updateRestore = UpdateRestore.NONE
                    true
                }
            }
        }
        if (start) restoreAfterUpdate(appContext)
    }

    /**
     * Call from every activity's `onStart`. Repair checks [activityVisible] before it moves anything, and a restore
     * that waited for a visible activity ([resumeAfterAbandonedUpdate]) starts the server now, from [context].
     */
    fun onActivityStarted(context: Context) {
        val restore = synchronized(lock) {
            visibleActivities++
            (updateRestore == UpdateRestore.PENDING).also { if (it) updateRestore = UpdateRestore.NONE }
        }
        if (restore) restoreAfterUpdate(context)
    }

    /** Call from every activity's `onStop`. */
    fun onActivityStopped() {
        synchronized(lock) { if (visibleActivities > 0) visibleActivities-- }
    }

    /**
     * Advises the running Node server to release reclaimable caches under Android memory pressure.
     * Safe to invoke from the main thread (`Activity.onTrimMemory`): sends `POST /__sillybunny/trim`
     * with the launch cookie off-thread, only to the verified announcing listener of the active run.
     */
    fun requestTrimMemory() {
        val current = run ?: return
        if (current.stopRequested || mutableState.value !is ServerState.Running) return
        if (!trimInFlight.compareAndSet(false, true)) return
        try {
            trimExecutor.execute {
                try {
                    if (run === current && !current.stopRequested && current.listenerReady()) {
                        dependencies.trimMemory(current.session.port, current.session.token)
                    }
                } catch (_: RuntimeException) {
                    // Best-effort hint only; memory trim must never surface errors.
                } finally {
                    trimInFlight.set(false)
                }
            }
        } catch (_: RejectedExecutionException) {
            trimInFlight.set(false)
        }
    }

    private fun restoreAfterUpdate(context: Context) {
        execute { marker("update-abandoned restore=start") }
        start(context)
    }

    /** The current run's process IDs, for device tests. */
    @VisibleForTesting
    internal fun currentProcessIds(): ProcessIds? = run?.process?.ids()

    /** The service instance that currently forwards its commands here, for device tests. */
    @VisibleForTesting
    internal fun attachedService(): ServerService? = service?.get()

    internal fun attachService(service: ServerService) {
        if (this.service?.get() !== service) this.service = WeakReference(service)
    }

    internal fun detachService(service: ServerService) {
        if (this.service?.get() === service) this.service = null
    }

    /**
     * [ServerService.onStartCommand], on the main thread: promote first, then hand the work to the worker.
     * Every action that [ServiceStarter] sends came through `startForegroundService`, so the service promotes
     * even when the worker already finished that request; it then leaves the foreground again if idle.
     */
    internal fun onStartCommand(service: ServerService, action: String?): Int = when (action) {
        ServerService.ACTION_START, ServerService.ACTION_RESTART -> {
            val promoted = service.promote(currentMode() ?: ServiceMode.SERVER)
            if (!promoted) execute(::onServerPromotionRefused)
            requestRelease()
            if (promoted) Service.START_STICKY else Service.START_NOT_STICKY
        }
        ServerService.ACTION_SETUP -> {
            // A setup job must not run without the service that keeps it alive.
            if (!service.promote(currentMode() ?: ServiceMode.SETUP)) setupCancel?.cancel(byUser = false)
            requestRelease()
            Service.START_NOT_STICKY
        }
        ServerService.ACTION_STOP -> {
            execute { handleStop() }
            Service.START_NOT_STICKY
        }
        ServerService.ACTION_CANCEL_SETUP -> onCancelSetupCommand()
        null -> onStickyRecreate()
        else -> {
            requestRelease()
            Service.START_NOT_STICKY
        }
    }

    /**
     * The setup notification's Cancel: the in-app cancel path for a running setup job, and nothing else. A late or
     * repeated tap, or one that reaches a new process, finds no job: it never stops a server or starts anything, and
     * keeps a running server's sticky start.
     */
    private fun onCancelSetupCommand(): Int = when (currentMode()) {
        ServiceMode.SETUP -> {
            cancelSetup()
            Service.START_NOT_STICKY
        }
        ServiceMode.SERVER -> Service.START_STICKY
        null -> {
            requestRelease()
            Service.START_NOT_STICKY
        }
    }

    private fun requestServer(context: Context, action: String) {
        synchronized(lock) {
            if (mode == ServiceMode.SETUP) {
                marker("start-refused reason=setup-running")
                return
            }
            mode = ServiceMode.SERVER
            pendingServerRequests++
            // An explicit start supersedes the restore of a server that an update stopped.
            updateRestore = UpdateRestore.NONE
        }
        val started = try {
            dependencies.serviceStarter.start(context, action)
            true
        } catch (_: RuntimeException) {
            // For example ForegroundServiceStartNotAllowedException when called from the background.
            false
        }
        execute { if (started) handleServerRequest(action) else handleStartRefused() }
    }

    private fun onStickyRecreate(): Int {
        if (synchronized(lock) { mode != null }) return Service.START_STICKY
        if (store.loadPolicy().intent != RunIntent.RUN) {
            requestRelease()
            return Service.START_NOT_STICKY
        }
        synchronized(lock) {
            mode = ServiceMode.SERVER
            pendingServerRequests++
        }
        execute(::handleRecreated)
        return Service.START_STICKY
    }

    private fun handleServerRequest(action: String) {
        synchronized(lock) { pendingServerRequests-- }
        if (action == ServerService.ACTION_RESTART) {
            run?.let(::stopRun)
        } else if (run != null) {
            return
        }
        cancelScheduledRestart()
        policyState = policy.explicitStart().also(store::savePolicy)
        launch(attempt = 1)
    }

    private fun handleStartRefused() {
        synchronized(lock) { pendingServerRequests-- }
        marker("start-refused reason=foreground-service")
        if (run == null && scheduledRestart == null) {
            fail(canRestart = true, startedWith = null)
            endServerMode()
        }
    }

    private fun onServerPromotionRefused() {
        // The start command can reach the service before its request reaches the worker; handle the
        // request first, so the refusal always has the last word.
        if (synchronized(lock) { pendingServerRequests } > 0) {
            schedule(PROMOTION_RETRY_MILLIS, ::onServerPromotionRefused)
            return
        }
        marker("start-refused reason=foreground-promotion")
        cancelScheduledRestart()
        run?.let(::stopRun)
        giveUp(canRestart = true)
    }

    private fun handleRecreated() {
        synchronized(lock) { pendingServerRequests-- }
        if (run != null || scheduledRestart != null) return
        val (next, decision) = policy.onRecreate(policyState, dependencies.lastExitUserRequested())
        policyState = next.also(store::savePolicy)
        marker("recreated decision=${describe(decision)}")
        if (decision !is PolicyDecision.Restart) {
            apply(decision)
            return
        }
        main.post {
            if (currentMode() != ServiceMode.SERVER) {
                requestRelease()
            } else {
                val promoted = service?.get()?.promote(ServiceMode.SERVER) == true
                execute {
                    val stale = run != null ||
                        scheduledRestart != null ||
                        policyState.intent != RunIntent.RUN ||
                        synchronized(lock) { mode != ServiceMode.SERVER || pendingServerRequests > 0 }
                    if (stale) {
                        requestRelease()
                    } else if (promoted) {
                        scheduleRestart(decision)
                    } else {
                        marker("recreate-refused reason=foreground-promotion")
                        publish(ServerState.Stopped(userStopped = false))
                        endServerMode()
                    }
                }
            }
        }
    }

    private fun handleStop(): Boolean {
        cancelScheduledRestart()
        // Persisted before the stop starts, so a host death mid-stop still never resurrects the server.
        policyState = policy.userStop().also(store::savePolicy)
        val gone = run?.let(::stopRun) ?: true
        publish(ServerState.Stopped(userStopped = true))
        endServerMode()
        return gone
    }

    private fun launch(attempt: Int) {
        publish(ServerState.Starting(attempt))
        val paths: RuntimePaths
        val session: LaunchSession
        val originChanged: Boolean
        val spec: LaunchSpec
        val runtime: ServerRuntime
        try {
            paths = dependencies.paths()
            prepareDirectories(paths)
            // Without the directory the server still starts, only without Node's fatal-error report.
            val reports = crashRecords.prepareReports()
            if (reports == null) marker("crash-reports unavailable")
            val choice = ports.choose()
            session = LaunchSession(choice.port, LaunchTokens.generate())
            originChanged = choice.originChanged
            val environment = ProcessEnvironment.build(
                paths,
                dependencies.inheritedEnvironment(),
                dependencies.versionCode(),
                dependencies.autoUpdate(),
                session.token,
                reportDirectory = reports,
                maxOldSpaceSizeMb = dependencies.nodeMaxOldSpaceSizeMb(),
                useBun = dependencies.useBun(),
            )
            spec = dependencies.launchSpecs.create(paths, session, environment)
            runtime = environment.runtime
        } catch (error: LaunchUnavailableException) {
            marker("start-unavailable missing=${error.message}")
            giveUp(canRestart = false)
            return
        } catch (error: IOException) {
            marker("start-failed reason=${error.message}")
            giveUp(canRestart = true)
            return
        } catch (_: RuntimeException) {
            marker("start-failed reason=launch")
            giveUp(canRestart = true)
            return
        }
        marker("start attempt=$attempt port=${session.port} originChanged=$originChanged runtime=${runtime.name.lowercase()}")
        // Written before the spawn, so a failure of this start, even one that outlives the process, names it.
        store.launchRuntime = runtime
        removeStaleGitLock(paths, ::marker)
        // Taken before the spawn, so the native-log query also covers reports from the first moments.
        val launchedEpochMillis = System.currentTimeMillis()
        val process = try {
            dependencies.launcher.launch(spec)
        } catch (_: IOException) {
            marker("spawn-failed")
            applyExit(ExitKind.Unexpected(null))
            return
        }
        val current = ServerRun(process, session, originChanged, launchedEpochMillis)
        run = current
        current.pump.start()
        current.monitor.start()
    }

    private fun onHealthy(target: ServerRun) {
        if (run !== target || target.stopRequested) return
        marker("healthy afterMs=${TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - target.startedNanos)}")
        publish(ServerState.Running(target.session, target.originChanged))
        // Persisted until now, so a run that ended early or a host death never loses the origin change.
        if (target.originChanged) ports.originChangeReported(target.session.port)
    }

    /** On the output pump: the server announced its listener, so tie it to the server child running now. */
    private fun onListenerAnnounced(target: ServerRun) {
        val server = try {
            target.process.servingProcess()
        } catch (_: RuntimeException) {
            null
        }
        if (server != null) {
            target.listener.set(server)
            target.wakeMonitor()
        }
    }

    private fun onStartupTimeout(target: ServerRun) {
        if (run !== target || target.stopRequested) return
        marker("startup-timeout")
        stopRun(target)
        giveUp(canRestart = true, startedWith = store.launchRuntime)
    }

    private fun onExited(target: ServerRun) {
        if (run !== target || target.stopRequested) return
        val code = target.process.exitCode
        marker("exit code=${code ?: "unknown"}")
        // The command is gone, but members such as the server child of a killed supervisor may remain.
        if (!target.process.isGone()) {
            val timings = escalation.stop(target.process, supervisorFirst = false)
            marker("cleanup step=${timings.stoppedBy.name.lowercase()} totalMs=${timings.totalMillis}")
        }
        finishRun(target)
        if (code != 0) {
            // Read before the native lines join the log, so the record holds them once.
            val logTail = CrashRecords.lastLines(
                serverLog.files(),
                CrashRecords.MAX_LOG_LINES,
                CrashRecords.MAX_LOG_BYTES,
            )
            val native = nativeLines(target.startedEpochMillis)
            appendNativeLog(native, target.session.token, ::appendServerLine)
            serverLog.flush()
            recordCrash(target, code, logTail, native)
        } else {
            crashRecords.clearReports()
        }
        applyExit(if (code == 0) ExitKind.Clean else ExitKind.Unexpected(code))
    }

    /** On the worker, before the exit policy can schedule a restart, so that the next launch cannot race the record. */
    private fun recordCrash(target: ServerRun, code: Int?, logTail: List<String>, native: List<String>) {
        val record = crashRecords.write(
            CrashRecords.Crash(
                epochMillis = System.currentTimeMillis(),
                exitCode = code,
                uptimeMillis = TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - target.startedNanos),
                launchedEpochMillis = target.startedEpochMillis,
                token = target.session.token,
                serverLog = logTail,
                nativeLog = native,
            ),
        )
        marker(if (record != null) "crash-record name=${record.name}" else "crash-record failed")
    }

    private fun applyExit(kind: ExitKind) {
        val (next, decision) = policy.onExit(policyState, kind)
        policyState = next.also(store::savePolicy)
        apply(decision)
    }

    private fun apply(decision: PolicyDecision) {
        when (decision) {
            is PolicyDecision.Stop -> {
                publish(ServerState.Stopped(decision.userStopped))
                endServerMode()
            }
            is PolicyDecision.Restart -> scheduleRestart(decision)
            PolicyDecision.GiveUp -> {
                marker("gave-up")
                fail(canRestart = true, startedWith = store.launchRuntime)
                endServerMode()
            }
        }
    }

    private fun scheduleRestart(decision: PolicyDecision.Restart) {
        marker("restart attempt=${decision.attempt} delayMs=${decision.delayMillis}")
        publish(ServerState.Starting(decision.attempt))
        scheduledRestart = worker.schedule({
            scheduledRestart = null
            if (run == null && policyState.intent == RunIntent.RUN) launch(decision.attempt)
        }, decision.delayMillis, TimeUnit.MILLISECONDS)
    }

    private fun cancelScheduledRestart() {
        scheduledRestart?.cancel(false)
        scheduledRestart = null
    }

    /** [startedWith] is null for a failure that no start of a runtime caused. */
    private fun giveUp(canRestart: Boolean, startedWith: ServerRuntime? = null) {
        policyState = policy.giveUp(policyState).also(store::savePolicy)
        fail(canRestart, startedWith)
        endServerMode()
    }

    /** Publishes the failure with the runtime that it names, and keeps that name for a restart of the process. */
    private fun fail(canRestart: Boolean, startedWith: ServerRuntime?) {
        store.launchRuntime = startedWith
        publish(ServerState.Failed(tail.last(FAILED_LINES), canRestart, startedWith))
    }

    /** The stop escalation; returns true once the whole group is gone. */
    private fun stopRun(target: ServerRun): Boolean {
        target.stopRequested = true
        publish(ServerState.Stopping)
        val timings = escalation.stop(target.process)
        lastStopTimings = timings
        marker(
            "stop step=${timings.stoppedBy.name.lowercase()} supervisorMs=${timings.supervisorPhaseMillis} " +
                "groupTermMs=${timings.groupTermPhaseMillis} killMs=${timings.killPhaseMillis} totalMs=${timings.totalMillis}",
        )
        finishRun(target)
        return timings.gone
    }

    private fun finishRun(target: ServerRun) {
        try {
            target.process.waitForExit(1_000)
            target.pump.join(1_000)
        } catch (_: InterruptedException) {
            Thread.currentThread().interrupt()
        }
        target.process.release()
        serverLog.flush()
        if (run === target) run = null
    }

    private fun monitor(target: ServerRun) {
        var healthy = false
        var timedOut = false
        var probeFailures = 0
        val deadline = target.startedNanos + TimeUnit.MILLISECONDS.toNanos(dependencies.startupTimeoutMillis)
        try {
            while (true) {
                val probing = !healthy && !timedOut && !target.stopRequested
                if (!probing) {
                    if (target.process.waitForExit(EXIT_POLL_MILLIS)) {
                        execute { onExited(target) }
                        return
                    }
                    continue
                }
                val listenerUp = target.listenerReady()
                val waitMillis = if (listenerUp) {
                    if (probeFailures == 0) {
                        target.clearPendingWake()
                        0L
                    } else {
                        probeBackoffMillis(probeFailures).coerceAtMost(dependencies.healthPollMillis)
                    }
                } else {
                    probeFailures = 0
                    dependencies.healthPollMillis
                }
                val exited = if (waitMillis <= 0L) {
                    target.process.waitForExit(0)
                } else {
                    awaitExitOrWake(target, waitMillis)
                }
                if (exited) {
                    execute { onExited(target) }
                    return
                }
                // The token goes only to a listener the server announced, while that same server child runs:
                // before the announcement, or after its child is gone, the port may belong to another app.
                if (target.listenerReady()) {
                    if (dependencies.health.status(target.session.port, target.session.token) == HealthProbe.HEALTHY) {
                        healthy = true
                        execute { onHealthy(target) }
                    } else {
                        probeFailures++
                        if (System.nanoTime() - deadline >= 0) {
                            timedOut = true
                            execute { onStartupTimeout(target) }
                        }
                    }
                } else {
                    probeFailures = 0
                    if (System.nanoTime() - deadline >= 0) {
                        timedOut = true
                        execute { onStartupTimeout(target) }
                    }
                }
            }
        } catch (_: InterruptedException) {
            // Only a test shutdown interrupts the monitor.
        }
    }

    /**
     * Waits up to [timeoutMillis] for [target]'s process to exit, returning immediately if [onListenerAnnounced]
     * signals [ServerRun.wakeMonitor] while waiting. External thread interrupts still propagate cleanly.
     */
    private fun awaitExitOrWake(target: ServerRun, timeoutMillis: Long): Boolean {
        synchronized(target.wakeLock) {
            if (target.wakeRequested) {
                target.wakeRequested = false
                return target.process.waitForExit(0)
            }
            target.waitingInExit = true
        }
        return try {
            target.process.waitForExit(timeoutMillis)
        } catch (interrupted: InterruptedException) {
            val wokeForListener = synchronized(target.wakeLock) {
                target.waitingInExit = false
                val requested = target.wakeRequested
                target.wakeRequested = false
                requested
            }
            if (wokeForListener) {
                target.process.waitForExit(0)
            } else {
                throw interrupted
            }
        } finally {
            synchronized(target.wakeLock) {
                target.waitingInExit = false
                if (target.wakeRequested) {
                    Thread.interrupted()
                    target.wakeRequested = false
                }
            }
        }
    }

    private fun handleSetup() {
        val pending = synchronized(lock) { pendingSetup.also { pendingSetup = null } } ?: return
        setupTail.clear()
        setupLog.rotateNow()
        Thread({ runSetupJob(pending) }, "server-setup").apply {
            isDaemon = true
            start()
        }
    }

    private fun runSetupJob(pending: PendingSetup) {
        val job = pending.job
        val startedEpochMillis = System.currentTimeMillis()
        val output = SetupOutputPublisher(job)
        setupMarker("setup start script=${job.script.name}")
        val code = try {
            val onLine = { line: String -> output.onLine(line) }
            scriptRunner.run(job.script, job.args, job.workingDir, onLine, pending.cancel.signal)
        } catch (_: IOException) {
            SETUP_START_FAILED
        } catch (_: RuntimeException) {
            SETUP_START_FAILED
        }
        setupMarker("setup exit code=$code")
        // npm runs on the bundled Node, whose fatal reports go to logcat too.
        if (code != 0) appendNativeLog(nativeLines(startedEpochMillis), null) { line -> output.onLine(line) }
        output.close()
        setupLog.flush()
        execute { finishSetup(job, code, pending.cancel.byUser) }
    }

    private fun setupMarker(text: String) {
        val line = "$MARKER $text"
        setupLog.append(line)
        setupLog.flush()
        tail.add(line)
    }

    /** Coalesces setup log flushes and UI snapshots during dense output bursts. */
    private inner class SetupOutputPublisher(private val job: SetupJob) {
        private val outputLock = Any()
        private var lastPublishNanos = 0L
        private var lastFlushNanos = 0L
        private var pendingPublish: ScheduledFuture<*>? = null
        private var dirtyLog = false
        private var closed = false

        fun onLine(line: String) {
            val now = System.nanoTime()
            setupLog.append(line)
            tail.add(line)
            setupTail.add(line)
            var flushNow = false
            var publishNow = false
            synchronized(outputLock) {
                if (closed) return
                dirtyLog = true
                if (lastFlushNanos == 0L || now - lastFlushNanos >= SETUP_LOG_FLUSH_NANOS) {
                    lastFlushNanos = now
                    dirtyLog = false
                    flushNow = true
                }
                if (lastPublishNanos == 0L || now - lastPublishNanos >= SETUP_UI_PUBLISH_NANOS) {
                    lastPublishNanos = now
                    pendingPublish?.cancel(false)
                    pendingPublish = null
                    publishNow = true
                } else if (pendingPublish == null) {
                    val delayMillis = maxOf(
                        1L,
                        TimeUnit.NANOSECONDS.toMillis(SETUP_UI_PUBLISH_NANOS - (now - lastPublishNanos)),
                    )
                    pendingPublish = try {
                        worker.schedule({ flushScheduled() }, delayMillis, TimeUnit.MILLISECONDS)
                    } catch (_: RejectedExecutionException) {
                        null
                    }
                }
            }
            if (flushNow) setupLog.flush()
            if (publishNow) publishRunning()
        }

        fun close() {
            val flushNow: Boolean
            synchronized(outputLock) {
                closed = true
                pendingPublish?.cancel(false)
                pendingPublish = null
                flushNow = dirtyLog
                dirtyLog = false
            }
            if (flushNow) setupLog.flush()
        }

        private fun flushScheduled() {
            val flushNow: Boolean
            synchronized(outputLock) {
                pendingPublish = null
                if (closed) return
                val now = System.nanoTime()
                lastPublishNanos = now
                flushNow = dirtyLog
                if (flushNow) {
                    lastFlushNanos = now
                    dirtyLog = false
                }
            }
            if (flushNow) setupLog.flush()
            publishRunning()
        }

        private fun publishRunning() {
            synchronized(lock) {
                val current = mutableSetup.value
                if (current is SetupState.Running && current.job === job) {
                    mutableSetup.value = SetupState.Running(job, setupTail.snapshot())
                }
            }
        }
    }

    private fun finishSetup(job: SetupJob, code: Int, cancelled: Boolean) {
        synchronized(lock) {
            setupCancel = null
            mutableSetup.value = SetupState.Finished(job, code, setupTail.snapshot(), cancelled)
            if (mode == ServiceMode.SETUP) mode = null
        }
        requestRelease()
    }

    private fun endServerMode() {
        synchronized(lock) {
            if (mode == ServiceMode.SERVER && pendingServerRequests == 0) mode = null
        }
        requestRelease()
    }

    private fun currentMode(): ServiceMode? = synchronized(lock) { mode }

    /** Leaves the foreground only if nothing needs the service when the main thread gets to it. */
    private fun requestRelease() {
        main.post {
            if (synchronized(lock) { mode == null }) service?.get()?.release()
        }
    }

    private fun restoreAfterProcessStart() {
        dependencies.controlDir.listFiles()?.forEach { it.delete() }
        val newest = logFiles().lastOrNull()
        if (newest != null) tail.addAll(lastLines(newest, TAIL_LINES))
        val current = mutableState.value
        if (current is ServerState.Failed && current.lastLines.isEmpty()) {
            publish(current.copy(lastLines = tail.last(FAILED_LINES)))
        }
    }

    private fun prepareDirectories(paths: RuntimePaths) {
        val compileCache = ProcessEnvironment.compileCacheDir(paths)
        val directories = listOf(
            paths.homeDir,
            paths.tmpDir,
            paths.statusDir,
            paths.logsDir,
            compileCache,
        )
        for (directory in directories) {
            if (!directory.isDirectory && !directory.mkdirs() && !directory.isDirectory) throw IOException("directories")
        }
        // Keep NODE_COMPILE_CACHE owner-only (0700) regardless of process umask so start.sh always trusts it.
        try {
            Os.chmod(compileCache.path, 0x1c0)
        } catch (_: ErrnoException) {
            // Best effort: start.sh validates directory mode and falls back if unavailable.
        } catch (_: LinkageError) {
            // Non-Android JVM test environments without android.system.Os.
        }
    }

    /**
     * Right before a server or script process is spawned: removes the checkout's `.git/index.lock` when no run
     * and no script of this app is alive. Only this app's processes reach that `.git`, so such a lock is left
     * over from one that was stopped mid-update (a Stop during `start.sh`'s git update), and keeping it makes
     * every later `self-update.sh --optional` fail quietly.
     */
    private fun removeStaleGitLock(paths: RuntimePaths, log: (String) -> Unit) {
        if (run != null || liveScripts.get() > 0) return
        val git = File(paths.checkoutDir, ".git").toPath()
        val lock = git.resolve("index.lock")
        // A real directory and a regular file only: links are neither followed nor removed.
        if (!Files.isDirectory(git, LinkOption.NOFOLLOW_LINKS)) return
        if (!Files.isRegularFile(lock, LinkOption.NOFOLLOW_LINKS)) return
        try {
            Files.delete(lock)
            log("stale-git-lock removed")
        } catch (_: IOException) {
            log("stale-git-lock remove-failed")
        }
    }

    private fun appendServerLine(line: String) {
        serverLog.append(line)
        tail.add(line)
    }

    /** Node's logcat-only error reports since [sinceEpochMillis]; empty when unavailable. */
    private fun nativeLines(sinceEpochMillis: Long): List<String> = try {
        dependencies.nativeLog.linesSince(sinceEpochMillis)
    } catch (_: RuntimeException) {
        emptyList()
    }

    /** Adds [lines], Node's logcat-only error reports, to a log, redacting [token]. */
    private fun appendNativeLog(lines: List<String>, token: String?, sink: (String) -> Unit) {
        if (lines.isEmpty()) return
        sink("$MARKER native-log tag=${LogcatNativeLog.TAG} lines=${lines.size}")
        val splitter = RedactingLineSplitter(token, onLine = sink)
        for (line in lines) {
            val bytes = (line + "\n").toByteArray(Charsets.UTF_8)
            splitter.feed(bytes, bytes.size)
        }
        splitter.finish()
    }

    /** Host events in the server log: fixed keys and numbers only, never the token. Rare, so flushed at once. */
    private fun marker(text: String) {
        appendServerLine("$MARKER $text")
        serverLog.flush()
    }

    private fun publish(value: ServerState) {
        mutableState.value = value
    }

    private fun execute(task: () -> Unit) {
        try {
            worker.execute(task)
        } catch (_: RejectedExecutionException) {
            // Only after a test shutdown.
        }
    }

    private fun schedule(delayMillis: Long, task: () -> Unit) {
        try {
            worker.schedule(task, delayMillis, TimeUnit.MILLISECONDS)
        } catch (_: RejectedExecutionException) {
            // Only after a test shutdown.
        }
    }

    @VisibleForTesting
    internal fun shutdownForTest() {
        setupCancel?.cancel(byUser = false)
        val deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(20)
        while (mutableSetup.value is SetupState.Running && System.nanoTime() - deadline < 0) Thread.sleep(50)
        stop(20_000)
        trimExecutor.shutdownNow()
        worker.shutdownNow()
        serverLog.close()
        setupLog.close()
    }

    private inner class ServerRun(
        val process: ServerProcess,
        val session: LaunchSession,
        val originChanged: Boolean,
        val startedEpochMillis: Long,
    ) {
        @Volatile
        var stopRequested = false
        val startedNanos = System.nanoTime()

        /** The server child that announced its listener on the session port ([ListenerAnnouncement]). */
        val listener = AtomicReference<ProcStat?>(null)
        val wakeLock = Any()
        var waitingInExit = false
        var wakeRequested = false
        val pump = Thread({
            val splitter = RedactingLineSplitter(session.token) { line ->
                appendServerLine(line)
                if (ListenerAnnouncement.matches(line, session.port)) onListenerAnnounced(this@ServerRun)
            }
            pumpLines(process.output, splitter) { serverLog.flush() }
        }, "server-output").apply { isDaemon = true }
        val monitor = Thread({ monitor(this) }, "server-monitor").apply { isDaemon = true }

        fun wakeMonitor() {
            synchronized(wakeLock) {
                wakeRequested = true
                if (waitingInExit) monitor.interrupt()
            }
        }

        fun clearPendingWake() {
            synchronized(wakeLock) {
                wakeRequested = false
            }
        }

        /** True while the server child that announced the listener still runs; forgets it once it is gone. */
        fun listenerReady(): Boolean {
            val server = listener.get() ?: return false
            if (process.stillRunning(server)) return true
            listener.compareAndSet(server, null)
            return false
        }
    }

    private class PendingSetup(val job: SetupJob, val cancel: SetupCancel)

    /** One setup job's cancel; [byUser] tells a [cancelSetup] from the host's own stops. */
    private class SetupCancel {
        val signal = CancellationSignal()

        @Volatile
        var byUser = false
            private set

        fun cancel(byUser: Boolean) {
            if (byUser) this.byUser = true
            signal.cancel()
        }
    }

    private enum class UpdateRestore {
        NONE,

        /** [stopForUpdate] stopped a running or starting server. */
        ARMED,

        /** The update was abandoned while no activity was visible; the next [onActivityStarted] restores. */
        PENDING,
    }

    /** Counts the processes [launcher] started in [live] until each is released. */
    private class TrackingLauncher(
        private val launcher: ProcessLauncher,
        private val live: AtomicInteger,
    ) : ProcessLauncher {
        override fun launch(spec: LaunchSpec): ServerProcess {
            val process = launcher.launch(spec)
            live.incrementAndGet()
            val released = AtomicBoolean(false)
            return object : ServerProcess by process {
                override fun release() {
                    try {
                        process.release()
                    } finally {
                        if (released.compareAndSet(false, true)) live.decrementAndGet()
                    }
                }
            }
        }
    }

    companion object {
        const val SERVER_LOG = "server.log"
        const val SETUP_LOG = "setup.log"
        internal const val MARKER = "[sillybunny-android]"
        internal const val TAIL_LINES = 500
        internal const val FAILED_LINES = 50
        internal const val SETUP_TAIL_LINES = 200

        /** [SetupState.Finished.exitCode] when the job's process could not be started at all. */
        const val SETUP_START_FAILED = -1

        /** The overall bound of [stopForUpdate]. */
        const val UPDATE_STOP_MILLIS = 20_000L

        private const val LOG_FILE_BYTES = 2L * 1024 * 1024
        private const val SERVER_LOG_FILES = 3
        private const val SETUP_LOG_FILE_BYTES = 8L * 1024 * 1024
        private const val SETUP_LOG_FILES = 2
        private const val EXIT_POLL_MILLIS = 1_000L
        private const val PROMOTION_RETRY_MILLIS = 20L
        internal const val TRIM_MEMORY_PATH = "/__sillybunny/trim"
        private val PROBE_BACKOFF_MILLIS = longArrayOf(10L, 25L, 50L)
        private val SETUP_UI_PUBLISH_NANOS = TimeUnit.MILLISECONDS.toNanos(150L)
        private val SETUP_LOG_FLUSH_NANOS = TimeUnit.MILLISECONDS.toNanos(500L)

        internal fun probeBackoffMillis(failures: Int): Long =
            PROBE_BACKOFF_MILLIS[(failures - 1).coerceIn(0, PROBE_BACKOFF_MILLIS.lastIndex)]

        internal fun sendTrimMemoryRequest(
            port: Int,
            token: String,
            connectTimeoutMillis: Int = 1_000,
            readTimeoutMillis: Int = 2_000,
        ): Boolean {
            val connection = try {
                URL("http", HealthProbe.HOST, port, TRIM_MEMORY_PATH).openConnection(Proxy.NO_PROXY) as HttpURLConnection
            } catch (_: IOException) {
                return false
            }
            return try {
                connection.requestMethod = "POST"
                connection.doOutput = true
                connection.setFixedLengthStreamingMode(0)
                connection.instanceFollowRedirects = false
                connection.useCaches = false
                connection.connectTimeout = connectTimeoutMillis
                connection.readTimeout = readTimeoutMillis
                connection.setRequestProperty("Connection", "close")
                connection.setRequestProperty("Cookie", "${LaunchSession.COOKIE_NAME}=$token")
                connection.outputStream.close()
                connection.responseCode in 200..299
            } catch (_: IOException) {
                false
            } finally {
                connection.disconnect()
            }
        }

        @Volatile
        private var instance: ServerManager? = null

        /**
         * The process-wide manager, created on first use; [context] may be any context of this app. Use it
         * as the [ServerHost] for the UI layers, and wire its [serverController] into the APK updater.
         */
        @JvmStatic
        fun get(context: Context): ServerManager = instance ?: synchronized(this) {
            instance ?: ServerManager(context, ServerDependencies.production(context)).also { instance = it }
        }

        /** The process-wide manager if one exists, without creating it. */
        internal fun existing(): ServerManager? = instance

        /** Tests swap in a manager built with test dependencies; production code never calls this. */
        @VisibleForTesting
        internal fun replaceForTest(manager: ServerManager?) {
            val previous = synchronized(this) { instance.also { instance = manager } }
            if (previous != null && previous !== manager) previous.shutdownForTest()
        }

        private fun initialState(state: PolicyState, launchRuntime: ServerRuntime?): ServerState = when (state.intent) {
            RunIntent.USER_STOPPED -> ServerState.Stopped(userStopped = true)
            RunIntent.FAILED -> ServerState.Failed(emptyList(), canRestart = true, startedWith = launchRuntime)
            RunIntent.RUN, RunIntent.CLEAN_STOPPED -> ServerState.Stopped(userStopped = false)
        }

        private fun describe(decision: PolicyDecision): String = when (decision) {
            is PolicyDecision.Stop -> if (decision.userStopped) "stay-user-stopped" else "stay-stopped"
            is PolicyDecision.Restart -> "restart attempt=${decision.attempt}"
            PolicyDecision.GiveUp -> "failed"
        }

        private fun lastLines(file: File, count: Int): List<String> = try {
            RandomAccessFile(file, "r").use { input ->
                val start = maxOf(0L, input.length() - 256 * 1024)
                input.seek(start)
                val bytes = ByteArray((input.length() - start).toInt())
                input.readFully(bytes)
                val lines = String(bytes, Charsets.UTF_8).split('\n').dropLastWhile { it.isEmpty() }
                // The first line may be cut mid-way when the read started inside it.
                (if (start > 0) lines.drop(1) else lines).takeLast(count)
            }
        } catch (_: IOException) {
            emptyList()
        }
    }
}
