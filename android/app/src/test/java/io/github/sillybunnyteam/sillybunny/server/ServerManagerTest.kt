package io.github.sillybunnyteam.sillybunny.server

import android.app.Application
import android.app.Notification
import android.app.Service
import android.content.Intent
import android.os.CancellationSignal
import android.os.Looper
import androidx.test.core.app.ApplicationProvider
import com.sun.net.httpserver.HttpServer
import io.github.sillybunnyteam.sillybunny.R
import io.github.sillybunnyteam.sillybunny.ServerService
import io.github.sillybunnyteam.sillybunny.runtime.BunTestBinaries
import io.github.sillybunnyteam.sillybunny.runtime.RuntimePaths
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import java.io.File
import java.io.IOException
import java.net.InetSocketAddress
import java.nio.file.Files
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicLong

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [37])
class ServerManagerTest {
    @get:Rule
    val temporary = TemporaryFolder()

    private val context: Application = ApplicationProvider.getApplicationContext()
    private val clock = AtomicLong(50_000_000)
    private val servers = CopyOnWriteArrayList<FakeServerProcess>()
    private val scripts = CopyOnWriteArrayList<FakeServerProcess>()
    private val probes = CopyOnWriteArrayList<Pair<Int, String?>>()
    private val starts = CopyOnWriteArrayList<String>()

    @Volatile
    private var healthy = true

    @Volatile
    private var launchFailure: IOException? = null

    /** By default the fake server announces its listener at once, as the real one does once it listens. */
    @Volatile
    private var configureServer: (FakeServerProcess) -> Unit = { it.announceListening() }

    @Volatile
    private var configureScript: (FakeServerProcess) -> Unit = {}

    @Volatile
    private var nativeLines: List<String> = emptyList()
    private val nativeQueries = CopyOnWriteArrayList<Long>()

    private var refuseServiceStarts = false
    private var lastExitUserRequested = false
    private var portFree: (Int) -> Boolean = { true }
    private var service: ServerService? = null
    private var startId = 0
    private lateinit var paths: RuntimePaths
    private lateinit var manager: ServerManager

    private val launcher = ProcessLauncher { spec ->
        launchFailure?.let { throw it }
        FakeServerProcess(spec).also { process ->
            if (spec.argv.first() == FAKE_BASH) {
                configureScript(process)
                scripts += process
            } else {
                configureServer(process)
                servers += process
            }
        }
    }

    private val testSpecs = LaunchSpecFactory { runtime, session, environment ->
        LaunchSpec(listOf(FAKE_START, "--", "--port", session.port.toString()), runtime.checkoutDir, environment, "server.js")
    }

    @Before
    fun preparePaths() {
        paths = RuntimePaths(File(temporary.root, "files"), File(temporary.root, "cache"), File(temporary.root, "lib"))
    }

    @After
    fun shutDown() {
        ServerManager.replaceForTest(null)
    }

    private fun build(
        launchSpecs: LaunchSpecFactory = testSpecs,
        startupTimeoutMillis: Long = 30_000,
        healthPollMillis: Long = 10,
        stop: StopConfig = StopConfig(supervisorGraceMillis = 300, groupTermGraceMillis = 300, killGraceMillis = 300, pollMillis = 5),
        health: HealthCheck = HealthCheck { port, token ->
            probes += port to token
            if (healthy) HealthProbe.HEALTHY else HealthProbe.UNREACHABLE
        },
        trimMemory: (Int, String) -> Boolean = ServerManager::sendTrimMemoryRequest,
        setupPaths: () -> RuntimePaths = { paths },
        useBun: () -> Boolean = { false },
    ): ServerManager {
        val dependencies = ServerDependencies(
            paths = { paths },
            logsDir = paths.logsDir,
            controlDir = File(temporary.root, "control"),
            launcher = launcher,
            versionCode = { 42 },
            autoUpdate = { false },
            lastExitUserRequested = { lastExitUserRequested },
            launchSpecs = launchSpecs,
            scriptInterpreter = { listOf(FAKE_BASH, "--noprofile", "--norc") },
            health = health,
            clock = { clock.get() },
            restart = RestartConfig(firstBackoffMillis = 10, maxBackoffMillis = 40),
            stop = stop,
            scriptStop = StopConfig(supervisorGraceMillis = 0, groupTermGraceMillis = 300, killGraceMillis = 300, pollMillis = 5),
            healthPollMillis = healthPollMillis,
            startupTimeoutMillis = startupTimeoutMillis,
            inheritedEnvironment = { mapOf("ANDROID_ROOT" to "/system", "LD_PRELOAD" to "/data/local/tmp/preload.so") },
            portFree = { portFree(it) },
            portBusyDelayMillis = 1,
            serviceStarter = ServiceStarter { _, action ->
                starts += action
                if (refuseServiceStarts) throw IllegalStateException("not allowed from the background")
                deliver(ServerService.intent(context, action))
            },
            nativeLog = NativeLog { since ->
                nativeQueries += since
                nativeLines
            },
            trimMemory = trimMemory,
            setupPaths = setupPaths,
            useBun = useBun,
        )
        return ServerManager(context, dependencies).also {
            ServerManager.replaceForTest(it)
            manager = it
        }
    }

    /** Creates the service on first use, as the platform does, and runs one start command on it. */
    private fun deliver(intent: Intent?): Int {
        val current = service ?: Robolectric.buildService(ServerService::class.java).create().get().also { service = it }
        return current.onStartCommand(intent, 0, ++startId)
    }

    private fun idleMain() = shadowOf(Looper.getMainLooper()).idle()

    // Generous: it returns as soon as the probe holds, and a loaded host once took over 5 s to spawn the first fake server.
    private fun <T : Any> await(what: String, timeoutMillis: Long = 20_000, probe: () -> T?): T {
        val deadline = System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(timeoutMillis)
        while (true) {
            idleMain()
            probe()?.let { return it }
            if (System.nanoTime() - deadline > 0) fail("timed out waiting for $what; state=${manager.state.value}")
            Thread.sleep(5)
        }
    }

    /** Polls [probe] without idling the main looper, to pause inside a `main.post` handoff. */
    private fun <T : Any> awaitWithoutMain(what: String, timeoutMillis: Long = 20_000, probe: () -> T?): T {
        val deadline = System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(timeoutMillis)
        while (true) {
            probe()?.let { return it }
            if (System.nanoTime() - deadline > 0) fail("timed out waiting for $what; state=${manager.state.value}")
            Thread.sleep(5)
        }
    }

    private fun awaitState(what: String, predicate: (ServerState) -> Boolean): ServerState =
        await(what) { manager.state.value.takeIf(predicate) }

    private fun awaitRunning(processes: Int): ServerState.Running {
        await("server $processes") { servers.getOrNull(processes - 1) }
        return awaitState("running $processes") {
            it is ServerState.Running && it.session.token == servers[processes - 1].spec.environment[ProcessEnvironment.LAUNCH_TOKEN]
        } as ServerState.Running
    }

    /** The worker clears a pending origin change right after it publishes the Running state that reports it. */
    private fun awaitOriginChangeReported() {
        await("origin change reported") { true.takeIf { !ServerStateStore(context).originChangePending } }
    }

    private fun shadowService() = shadowOf(service!!)

    private fun foregroundNotification(): Notification = shadowService().lastForegroundNotification!!

    private fun inForeground(): Boolean = service != null && !shadowService().isForegroundStopped

    private fun policy(): PolicyState = ServerStateStore(context).loadPolicy()

    private fun crashDir(): File = File(paths.filesDir, CrashRecords.DIRECTORY)

    private fun reportsDir(): File = File(crashDir(), "reports")

    private fun records(): List<File> = CrashRecords(crashDir()).records()

    @Test
    fun startPromotesAndReportsRunningOnlyOnceTheTokenHealthCheckPasses() {
        healthy = false
        build().start(context)

        assertEquals(listOf(ServerService.ACTION_START), starts)
        assertTrue(inForeground())
        val process = await("launch") { servers.firstOrNull() }
        await("probes") { probes.takeIf { it.size >= 3 } }
        assertEquals(ServerState.Starting(1), manager.state.value)

        healthy = true
        val running = awaitRunning(1)

        val session = running.session
        assertFalse(running.originChanged)
        assertTrue(session.port in PortPolicy.RANGE)
        assertTrue(LaunchTokens.isValid(session.token))
        assertEquals(listOf(FAKE_START, "--", "--port", session.port.toString()), process.spec.argv)
        assertEquals(paths.checkoutDir, process.spec.workingDir)
        val environment = process.spec.environment
        assertEquals(session.token, environment[ProcessEnvironment.LAUNCH_TOKEN])
        assertEquals("42", environment["SILLYBUNNY_ANDROID_APP_VERSION_CODE"])
        assertEquals("0", environment["SILLYBUNNY_AUTO_UPDATE"])
        assertEquals("/system", environment["ANDROID_ROOT"])
        assertFalse(environment.containsKey("LD_PRELOAD"))
        assertTrue(probes.all { it == session.port to session.token })
        for (directory in listOf(paths.homeDir, paths.tmpDir, paths.statusDir, paths.logsDir, ProcessEnvironment.compileCacheDir(paths))) {
            assertTrue(directory.isDirectory)
        }
        assertEquals(session.port, ServerStateStore(context).port)
        assertEquals(RunIntent.RUN, policy().intent)
        assertEquals(ProcessIds(4100, 4100, 4106, 4200, 4207), manager.currentProcessIds())
    }

    @Test
    fun aListenerOnTheSessionPortBeforeTheServerAnnouncesItNeverGetsTheCookie() {
        // Another app's listener holds the persisted port and answers 204 to anything, until the server announces.
        val cookies = CopyOnWriteArrayList<String>()
        val port = TestPorts.bindLoopback(SESSION_TEST_PORTS).use { it.localPort }
        val listener = HttpServer.create(InetSocketAddress("127.0.0.1", port), 0).apply {
            createContext("/") { exchange ->
                cookies += exchange.requestHeaders.getFirst("Cookie").orEmpty()
                exchange.sendResponseHeaders(HealthProbe.HEALTHY, -1)
                exchange.close()
            }
            start()
        }
        try {
            ServerStateStore(context).port = port
            configureServer = { it.print("checking for updates") }
            build(health = HealthProbe(connectTimeoutMillis = 500, readTimeoutMillis = 1_000)).start(context)
            val process = await("launch") { servers.firstOrNull() }
            await("output") { manager.recentLogLines().takeIf { it.contains("checking for updates") } }

            // About 30 probe intervals pass: none of them reaches the listener, and nothing is Running.
            Thread.sleep(300)
            assertTrue(cookies.isEmpty())
            assertEquals(ServerState.Starting(1), manager.state.value)

            process.announceListening()
            val running = awaitRunning(1)
            assertEquals(port, running.session.port)
            assertEquals("${LaunchSession.COOKIE_NAME}=${running.session.token}", cookies.first())
        } finally {
            listener.stop(0)
        }
    }

    @Test
    fun onlyTheServersIPv4AnnouncementForTheSessionPortOpensTheProbe() {
        configureServer = {}
        build().start(context)
        val process = await("launch") { servers.firstOrNull() }
        val port = checkNotNull(process.port)

        process.print("SillyBunny is listening on IPv6: [::1]:$port")
        process.print("SillyBunny is listening on IPv4: 127.0.0.1:${port + 1}")
        process.print("would be listening on IPv4: 127.0.0.1:$port")
        // An announcement while no server child can be identified is ignored too.
        process.loseServerChild()
        process.announceListening()
        process.print("end of startup output")
        await("output") { manager.recentLogLines().takeIf { it.contains("end of startup output") } }
        Thread.sleep(100)
        assertTrue(probes.isEmpty())
        assertEquals(ServerState.Starting(1), manager.state.value)

        process.replaceServerChild()
        process.announceListening()
        awaitRunning(1)
        assertTrue(probes.all { it.first == port })
    }

    @Test
    fun probesStopOnceTheAnnouncingServerChildIsReplacedAndResumeOnlyAfterTheNextAnnouncement() {
        healthy = false
        build().start(context)
        val process = await("launch") { servers.firstOrNull() }
        await("probes") { probes.takeIf { it.size >= 3 } }

        // The supervisor replaced its child (exit 75): the port is free until the new child listens.
        process.replaceServerChild()
        Thread.sleep(50)
        val quiet = probes.size
        Thread.sleep(250)
        assertEquals(quiet, probes.size)
        assertEquals(ServerState.Starting(1), manager.state.value)

        process.announceListening()
        await("probes again") { probes.takeIf { it.size > quiet } }
        healthy = true
        awaitRunning(1)
        // The same start.sh run, so the same token, throughout.
        assertEquals(1, servers.size)
    }

    @Test
    fun theNotificationIsOngoingWithAnImmutableStopActionThatStopsGracefully() {
        build().start(context)
        val process = await("launch") { servers.firstOrNull() }
        awaitRunning(1)

        val notification = foregroundNotification()
        assertEquals(ServerNotifications.CHANNEL_ID, notification.channelId)
        assertEquals(ServerNotifications.NOTIFICATION_ID, shadowService().lastForegroundNotificationId)
        assertTrue(notification.flags and Notification.FLAG_ONGOING_EVENT != 0)
        assertEquals(context.getString(R.string.server_notification_title), notification.extras.getCharSequence(Notification.EXTRA_TITLE).toString())
        assertEquals(context.getString(R.string.server_notification_running), notification.extras.getCharSequence(Notification.EXTRA_TEXT).toString())
        val action = notification.actions.single()
        assertEquals(context.getString(R.string.server_notification_stop), action.title.toString())
        val stop = shadowOf(action.actionIntent)
        assertTrue(stop.isService)
        assertTrue(stop.isImmutable)
        assertEquals(ServerService.ACTION_STOP, stop.savedIntent.action)
        assertEquals(ServerService::class.java.name, stop.savedIntent.component!!.className)
        assertNull(stop.savedIntent.extras)
        assertTrue(shadowOf(notification.contentIntent).isImmutable)

        assertEquals(Service.START_NOT_STICKY, deliver(stop.savedIntent))
        awaitState("stopped") { it == ServerState.Stopped(userStopped = true) }

        assertEquals(listOf("supervisor:15"), process.signals)
        assertEquals(StopStep.SUPERVISOR_TERM, manager.lastStopTimings!!.stoppedBy)
        assertTrue(process.released)
        await("released") { (!inForeground()).takeIf { it } }
        assertTrue(shadowService().notificationShouldRemoved)
        assertEquals(PolicyState(RunIntent.USER_STOPPED, emptyList()), policy())
        Thread.sleep(100)
        assertEquals(1, servers.size)
        assertEquals(emptyList<File>(), records())
    }

    @Test
    fun unexpectedExitsRestartWithBackoffThreeTimesThenFailWithTheLastLines() {
        build().start(context)
        val first = awaitRunning(1)

        for (count in 1..3) {
            servers[count - 1].print("crash number $count")
            servers[count - 1].exit(1)
            val next = awaitRunning(count + 1)
            assertEquals(first.session.port, next.session.port)
            assertNotEquals(first.session.token, next.session.token)
            assertEquals(count, policy().restartTimes.size)
        }
        servers[3].print("crash number 4")
        servers[3].exit(137)

        val failed = awaitState("failed") { it is ServerState.Failed } as ServerState.Failed
        assertTrue(failed.canRestart)
        assertTrue(failed.lastLines.contains("crash number 4"))
        assertTrue(failed.lastLines.size <= ServerManager.FAILED_LINES)
        assertEquals(RunIntent.FAILED, policy().intent)
        val markers = manager.recentLogLines().filter { it.startsWith(ServerManager.MARKER) }
        assertTrue(markers.contains("${ServerManager.MARKER} restart attempt=2 delayMs=10"))
        assertTrue(markers.contains("${ServerManager.MARKER} restart attempt=3 delayMs=20"))
        assertTrue(markers.contains("${ServerManager.MARKER} restart attempt=4 delayMs=40"))
        await("released") { (!inForeground()).takeIf { it } }
        Thread.sleep(100)
        assertEquals(4, servers.size)

        manager.restart(context)

        awaitRunning(5)
        assertEquals(PolicyState(RunIntent.RUN, emptyList()), policy())
    }

    /** Crashes every start until the restart policy gives up, and returns the failure. */
    private fun crashUntilGaveUp(): ServerState.Failed {
        manager.start(context)
        awaitRunning(1)
        for (count in 1..3) {
            servers[count - 1].exit(1)
            awaitRunning(count + 1)
        }
        servers[3].exit(1)
        return awaitState("failed") { it is ServerState.Failed } as ServerState.Failed
    }

    private fun bundleBun(page: Long = 4096, writeBinary: (File) -> Unit = BunTestBinaries::writeArm64) {
        val lib = File(temporary.root, "lib").apply { mkdirs() }
        writeBinary(File(lib, "libbun.so"))
        paths = RuntimePaths(File(temporary.root, "files"), File(temporary.root, "cache"), lib) { page }
    }

    @Test
    fun aServerThatGaveUpOnBunNamesBunAndKeepsTheNameAcrossAProcessDeath() {
        bundleBun()
        build(useBun = { true })

        val failed = crashUntilGaveUp()

        assertEquals(ServerRuntime.BUN, failed.startedWith)
        assertTrue(manager.recentLogLines().any { it.startsWith("${ServerManager.MARKER} start attempt=") && it.endsWith("runtime=bun") })
        assertTrue(manager.recentLogLines().contains("${ServerManager.MARKER} gave-up"))
        // A new process starts from the persisted intent and still knows which runtime failed.
        val restored = build(useBun = { true }).state.value
        assertTrue(restored is ServerState.Failed)
        assertEquals(ServerRuntime.BUN, (restored as ServerState.Failed).startedWith)
    }

    @Test
    fun aServerThatGaveUpOnNodeNamesNode() {
        bundleBun()
        build(useBun = { false })

        assertEquals(ServerRuntime.NODE, crashUntilGaveUp().startedWith)
        assertTrue(manager.recentLogLines().any { it.startsWith("${ServerManager.MARKER} start attempt=") && it.endsWith("runtime=node") })
    }

    @Test
    fun aBundledBunThatTheDeviceCannotRunGivesUpAsNode() {
        bundleBun(page = 16384, writeBinary = BunTestBinaries::writeX86_64)
        build(useBun = { true })

        assertEquals(ServerRuntime.NODE, crashUntilGaveUp().startedWith)
    }

    @Test
    fun theRuntimeOfTheFailedStartIsReadOncePerLaunchSoALaterSettingChangeCannotRename() {
        bundleBun()
        var useBun = true
        build(useBun = { useBun })
        manager.start(context)
        awaitRunning(1)
        useBun = false
        servers[0].exit(1)
        awaitRunning(2)
        servers[1].exit(1)
        awaitRunning(3)
        servers[2].exit(1)
        awaitRunning(4)
        servers[3].exit(1)

        // The first start ran Bun; the three restarts read the changed setting and ran Node.js, so the last run names Node.js.
        val failed = awaitState("failed") { it is ServerState.Failed } as ServerState.Failed
        assertEquals(ServerRuntime.NODE, failed.startedWith)
        assertEquals("1", servers[0].spec.environment["SILLYBUNNY_USE_BUN"])
        assertEquals("1", servers[3].spec.environment["SILLYBUNNY_USE_NODE"])
    }

    @Test
    fun aStartThatNeverBecomesHealthyOnBunNamesBun() {
        bundleBun()
        healthy = false
        build(startupTimeoutMillis = 200, useBun = { true }).start(context)

        val failed = awaitState("failed") { it is ServerState.Failed } as ServerState.Failed

        assertEquals(ServerRuntime.BUN, failed.startedWith)
    }

    @Test
    fun aFailureThatNoStartCausedNamesNoRuntimeEvenAfterABunFailure() {
        bundleBun()
        build(useBun = { true })
        assertEquals(ServerRuntime.BUN, crashUntilGaveUp().startedWith)

        refuseServiceStarts = true
        manager.restart(context)

        val refused = awaitState("refused start") { it is ServerState.Failed && it.startedWith == null } as ServerState.Failed
        assertTrue(refused.canRestart)
        assertTrue(manager.recentLogLines().contains("${ServerManager.MARKER} start-refused reason=foreground-service"))
        assertNull(ServerStateStore(context).launchRuntime)
    }

    @Test
    fun restartsOutsideTheWindowDoNotCount() {
        build().start(context)
        awaitRunning(1)
        for (count in 1..6) {
            servers[count - 1].exit(1)
            awaitRunning(count + 1)
            // Each crash comes two minutes after the previous one, so at most three fall in five minutes.
            clock.addAndGet(2 * 60_000L)
        }
        assertTrue(policy().restartTimes.size <= 3)
    }

    @Test
    fun aCleanExitLeavesTheServerStopped() {
        build().start(context)
        awaitRunning(1)

        servers[0].exit(0)

        awaitState("stopped") { it == ServerState.Stopped(userStopped = false) }
        assertEquals(RunIntent.CLEAN_STOPPED, policy().intent)
        await("released") { (!inForeground()).takeIf { it } }
        Thread.sleep(100)
        assertEquals(1, servers.size)
        assertTrue(nativeQueries.isEmpty())
    }

    @Test
    fun nodesLogcatOnlyErrorReportsReachTheLogAfterAnUnexpectedExit() {
        val started = System.currentTimeMillis()
        build().start(context)
        val running = awaitRunning(1)
        val token = running.session.token
        nativeLines = listOf("E/nodejs ( 4207): Uncaught Error: boom", "E/nodejs ( 4207): token=$token")

        servers[0].exit(1)
        awaitRunning(2)

        val logged = manager.recentLogLines()
        assertTrue(logged.contains("${ServerManager.MARKER} native-log tag=nodejs lines=2"))
        assertTrue(logged.contains("E/nodejs ( 4207): Uncaught Error: boom"))
        assertTrue(logged.contains("E/nodejs ( 4207): token=[REDACTED]"))
        assertFalse(logged.any { it.contains(token) })
        val serverLog = File(paths.logsDir, ServerManager.SERVER_LOG).readText()
        assertTrue(serverLog.contains("Uncaught Error: boom"))
        assertFalse(serverLog.contains(token))
        val since = nativeQueries.single()
        assertTrue(since >= started && since <= System.currentTimeMillis())
    }

    @Test
    fun aFailedSetupJobGetsNodesLogcatOnlyReports() {
        build()
        nativeLines = listOf("E/nodejs ( 5100): FATAL ERROR: Reached heap limit")
        configureScript = { process -> Thread { process.print("npm ci"); process.exit(1) }.start() }

        assertTrue(manager.runSetup(context, job()))

        val finished = await("finished") { manager.setup.value as? SetupState.Finished }
        assertEquals(1, finished.exitCode)
        assertTrue(finished.lines.contains("E/nodejs ( 5100): FATAL ERROR: Reached heap limit"))
        assertTrue(File(paths.logsDir, ServerManager.SETUP_LOG).readText().contains("FATAL ERROR: Reached heap limit"))
        assertEquals(1, nativeQueries.size)
    }

    @Test
    fun anOrphanLeftByAKilledSupervisorIsStoppedBeforeTheRestart() {
        build().start(context)
        awaitRunning(1)
        servers[0].leftovers = true

        servers[0].exit(137)

        awaitRunning(2)
        assertEquals(listOf("group:15"), servers[0].signals)
        assertTrue(servers[0].isGone())
    }

    @Test
    fun stopEscalatesFromTheSupervisorToTheGroupAndReportsTimings() {
        build().start(context)
        val process = await("launch") { servers.firstOrNull() }
        awaitRunning(1)
        process.supervisorExitsGracefully = false
        process.groupTermExits = false

        assertTrue(manager.stop(10_000))

        assertEquals(listOf("supervisor:15", "group:15", "group:9"), process.signals)
        val timings = manager.lastStopTimings!!
        assertEquals(StopStep.GROUP_KILL, timings.stoppedBy)
        assertTrue(timings.supervisorPhaseMillis >= 300)
        assertTrue(timings.groupTermPhaseMillis >= 300)
        assertEquals(ServerState.Stopped(userStopped = true), manager.state.value)
        assertTrue(manager.recentLogLines().any { it.startsWith("${ServerManager.MARKER} stop step=group_kill") })
        // The group died of the stop's own SIGKILL: still no crash.
        assertEquals(emptyList<File>(), records())
    }

    @Test
    fun aStopThatCannotEndTheGroupReportsFailure() {
        build().start(context)
        val process = await("launch") { servers.firstOrNull() }
        awaitRunning(1)
        process.supervisorExitsGracefully = false
        process.groupTermExits = false
        process.killExits = false

        assertFalse(manager.stop(10_000))
        assertEquals(StopStep.NOT_GONE, manager.lastStopTimings!!.stoppedBy)
        assertEquals(RunIntent.USER_STOPPED, policy().intent)
        process.exit(0)
    }

    @Test
    fun stopForUpdateBlocksUntilTheGroupIsGoneAndNeverThrows() {
        build().start(context)
        val process = await("launch") { servers.firstOrNull() }
        awaitRunning(1)
        process.supervisorExitsGracefully = false
        var goneWhenReturned = false

        val updater = Thread {
            manager.serverController.stopForUpdate()
            goneWhenReturned = process.isGone()
        }.apply { start() }
        updater.join(15_000)

        assertFalse(updater.isAlive)
        assertTrue(goneWhenReturned)
        assertEquals(ServerState.Stopped(userStopped = true), manager.state.value)
        assertEquals(RunIntent.USER_STOPPED, policy().intent)

        // Nothing running and a stop that keeps failing still return normally.
        manager.serverController.stopForUpdate()
    }

    @Test
    fun stopForUpdateCancelsASetupJobFirst() {
        build()
        configureScript = { process -> Thread { process.print("cloning") }.start() }
        assertTrue(manager.runSetup(context, job()))
        await("script") { scripts.firstOrNull() }

        manager.serverController.stopForUpdate()

        val finished = manager.setup.value as SetupState.Finished
        assertEquals(128 + Signals.SIGTERM, finished.exitCode)
        assertEquals(listOf("group:15"), scripts.single().signals)
        // The host's own stop, not the user's cancel.
        assertFalse(finished.cancelled)
    }

    @Test
    fun stickyRecreationRecoversAServerTheUserStillWants() {
        ServerStateStore(context).savePolicy(PolicyState(RunIntent.RUN, emptyList()))
        build()

        assertEquals(Service.START_STICKY, deliver(null))

        val running = awaitRunning(1)
        assertNotNull(running)
        assertTrue(inForeground())
        assertTrue(manager.recentLogLines().contains("${ServerManager.MARKER} recreated decision=restart attempt=2"))
        assertEquals(1, policy().restartTimes.size)
    }

    @Test
    fun stickyRecreationNeverResurrectsAUserStoppedServer() {
        ServerStateStore(context).savePolicy(PolicyState(RunIntent.USER_STOPPED, emptyList()))
        build()

        assertEquals(Service.START_NOT_STICKY, deliver(null))
        idleMain()

        assertEquals(ServerState.Stopped(userStopped = true), manager.state.value)
        assertFalse(shadowService().lastForegroundNotification != null && inForeground())
        assertEquals(startId, shadowService().stopSelfResultId)
        Thread.sleep(100)
        assertTrue(servers.isEmpty())
    }

    @Test
    fun stickyRecreationAfterAUserRequestedExitStaysStopped() {
        ServerStateStore(context).savePolicy(PolicyState(RunIntent.RUN, emptyList()))
        lastExitUserRequested = true
        build()

        deliver(null)

        awaitState("stopped") { it == ServerState.Stopped(userStopped = true) }
        assertEquals(RunIntent.USER_STOPPED, policy().intent)
        Thread.sleep(100)
        assertTrue(servers.isEmpty())
    }

    @Test
    fun stickyRecreationSharesTheRestartBudget() {
        val now = clock.get()
        ServerStateStore(context).savePolicy(PolicyState(RunIntent.RUN, listOf(now - 3_000, now - 2_000, now - 1_000)))
        build()

        deliver(null)

        val failed = awaitState("failed") { it is ServerState.Failed } as ServerState.Failed
        assertTrue(failed.canRestart)
        Thread.sleep(100)
        assertTrue(servers.isEmpty())
    }

    @Test
    fun stopDuringStickyRecreationLeavesServerStoppedAndAllowsSetup() {
        ServerStateStore(context).savePolicy(PolicyState(RunIntent.RUN, emptyList()))
        build()

        assertEquals(Service.START_STICKY, deliver(null))
        awaitWithoutMain("recreated marker") {
            manager.recentLogLines().takeIf { it.contains("${ServerManager.MARKER} recreated decision=restart attempt=2") }
        }

        // Stop races before the sticky recreation's main-thread promotion runs.
        assertTrue(manager.stop(10_000))
        idleMain()
        settle()

        assertEquals(ServerState.Stopped(userStopped = true), manager.state.value)
        assertEquals(RunIntent.USER_STOPPED, policy().intent)
        assertNull(shadowService().lastForegroundNotification)
        assertEquals(startId, shadowService().stopSelfResultId)
        assertTrue(servers.isEmpty())

        // Setup (e.g. Repair) must not be blocked by a stranded Starting state.
        configureScript = { it.exit(0) }
        assertTrue(manager.runSetup(context, job()))
        val finished = await("finished") { manager.setup.value as? SetupState.Finished }
        assertEquals(0, finished.exitCode)
    }

    @Test
    fun stopAndRunSetupDuringStickyRecreationKeepsSetupForegroundNotification() {
        ServerStateStore(context).savePolicy(PolicyState(RunIntent.RUN, emptyList()))
        build()

        assertEquals(Service.START_STICKY, deliver(null))
        awaitWithoutMain("recreated marker") {
            manager.recentLogLines().takeIf { it.contains("${ServerManager.MARKER} recreated decision=restart attempt=2") }
        }

        assertTrue(manager.stop(10_000))
        configureScript = { process -> Thread { process.print("repairing") }.start() }
        assertTrue(manager.runSetup(context, job()))
        awaitWithoutMain("script") { scripts.firstOrNull() }

        // Draining the main looper must not overwrite the SETUP notification with SERVER.
        idleMain()
        settle()

        val action = foregroundNotification().actions.single()
        assertEquals(ServerService.ACTION_CANCEL_SETUP, shadowOf(action.actionIntent).savedIntent.action)
        assertTrue(inForeground())
        assertEquals(ServerState.Stopped(userStopped = true), manager.state.value)
        assertTrue(servers.isEmpty())

        manager.cancelSetup()
        val finished = await("finished") { manager.setup.value as? SetupState.Finished }
        assertTrue(finished.cancelled)
    }

    @Test
    fun startDuringStickyRecreationIsNotClobberedByStaleRestart() {
        ServerStateStore(context).savePolicy(PolicyState(RunIntent.RUN, emptyList()))
        build()

        assertEquals(Service.START_STICKY, deliver(null))
        awaitWithoutMain("recreated marker") {
            manager.recentLogLines().takeIf { it.contains("${ServerManager.MARKER} recreated decision=restart attempt=2") }
        }

        // An explicit start launches and reaches Running before the stale recreation's main.post runs.
        manager.start(context)
        val running = awaitWithoutMain("running") { manager.state.value as? ServerState.Running }

        idleMain()
        settle()

        assertEquals(running, manager.state.value)
        assertTrue(inForeground())
        assertEquals(1, servers.size)
        assertFalse(manager.recentLogLines().any { it.contains("${ServerManager.MARKER} restart attempt=") })
    }

    @Test
    fun startDuringStickyRecreationSurvivesRefusedStalePromotion() {
        ServerStateStore(context).savePolicy(PolicyState(RunIntent.RUN, emptyList()))
        build()

        assertEquals(Service.START_STICKY, deliver(null))
        awaitWithoutMain("recreated marker") {
            manager.recentLogLines().takeIf { it.contains("${ServerManager.MARKER} recreated decision=restart attempt=2") }
        }

        manager.start(context)
        val running = awaitWithoutMain("running") { manager.state.value as? ServerState.Running }
        assertTrue(inForeground())

        // The stale recreation's late promotion fails; it must not overwrite Running or strip foreground status.
        shadowService().setThrowInStartForeground(IllegalStateException("not allowed"))
        idleMain()
        settle()

        assertEquals(running, manager.state.value)
        assertTrue(inForeground())
        assertEquals(1, servers.size)
        assertFalse(manager.recentLogLines().any { it.contains("recreate-refused") })
    }

    @Test
    fun aRefusedPromotionLeavesNothingRunning() {
        build()
        deliver(Intent("unused"))
        shadowService().setThrowInStartForeground(IllegalStateException("not allowed"))

        manager.start(context)

        val failed = awaitState("failed") { it is ServerState.Failed } as ServerState.Failed
        assertTrue(failed.canRestart)
        Thread.sleep(100)
        assertTrue(servers.all { it.isGone() })
    }

    @Test
    fun aBackgroundStartThatThePlatformRefusesFailsWithoutRunning() {
        refuseServiceStarts = true
        build().start(context)

        val failed = awaitState("failed") { it is ServerState.Failed } as ServerState.Failed
        assertTrue(failed.canRestart)
        assertTrue(manager.recentLogLines().contains("${ServerManager.MARKER} start-refused reason=foreground-service"))
        Thread.sleep(100)
        assertTrue(servers.isEmpty())
    }

    @Test
    fun theTokenNeverReachesTheLogsOrTheState() {
        build().start(context)
        val process = await("launch") { servers.firstOrNull() }
        val running = awaitRunning(1)
        val token = running.session.token

        process.write("token=${token.take(20)}")
        process.write("${token.drop(20)} cookie\n")
        process.print("again $token")
        await("lines") { manager.recentLogLines().takeIf { lines -> lines.any { it.startsWith("again") } } }
        manager.stop(10_000)

        val logged = paths.logsDir.listFiles()!!.joinToString("\n") { it.readText() }
        assertTrue(logged.contains("token=[REDACTED] cookie"))
        assertTrue(logged.contains("again [REDACTED]"))
        assertFalse(logged.contains(token))
        assertFalse(manager.recentLogLines().any { it.contains(token) })
        assertFalse(running.toString().contains(token))
        assertFalse(process.spec.toString().contains(token))
        assertFalse(foregroundNotification().extras.toString().contains(token))
    }

    @Test
    fun aPortThatStaysBusyIsReplacedAndReportedAsAnOriginChange() {
        ServerStateStore(context).port = 50_001
        portFree = { it != 50_001 }
        build().start(context)

        val running = awaitRunning(1)

        assertTrue(running.originChanged)
        assertNotEquals(50_001, running.session.port)
        assertEquals(running.session.port, ServerStateStore(context).port)
        awaitOriginChangeReported()
        manager.stop(10_000)

        manager.start(context)
        val again = awaitRunning(2)
        assertFalse(again.originChanged)
        assertEquals(running.session.port, again.session.port)
    }

    @Test
    fun anOriginChangeIsReportedByTheFirstRunningStateEvenAfterARunThatEndedEarly() {
        ServerStateStore(context).port = 50_001
        portFree = { it != 50_001 }
        // The first run on the new port exits before it ever announces a listener.
        configureServer = { process -> if (servers.isNotEmpty()) process.announceListening() }
        build().start(context)
        val first = await("first run") { servers.firstOrNull() }
        val replacement = checkNotNull(first.port)
        assertNotEquals(50_001, replacement)
        assertEquals(replacement, ServerStateStore(context).port)
        assertTrue(ServerStateStore(context).originChangePending)

        first.exit(1)

        val running = awaitRunning(2)
        assertEquals(replacement, running.session.port)
        assertTrue(running.originChanged)
        awaitOriginChangeReported()
        manager.stop(10_000)
        manager.start(context)
        assertFalse(awaitRunning(3).originChanged)
    }

    @Test
    fun aPendingOriginChangeOutlivesTheManagerThatPickedThePort() {
        ServerStateStore(context).port = 50_001
        portFree = { it != 50_001 }
        configureServer = {}
        build().start(context)
        val replacement = checkNotNull(await("first run") { servers.firstOrNull() }.port)
        // The manager goes away (as with the host process) before the run on the new port was ever healthy.
        ServerManager.replaceForTest(null)
        assertTrue(ServerStateStore(context).originChangePending)

        configureServer = { it.announceListening() }
        build().start(context)

        val running = awaitRunning(2)
        assertEquals(replacement, running.session.port)
        assertTrue(running.originChanged)
        awaitOriginChangeReported()
    }

    @Test
    fun aMissingRuntimeOrCheckoutFailsWithoutRestarting() {
        build(launchSpecs = LaunchSpecFactory.PRODUCTION).start(context)

        val failed = awaitState("failed") { it is ServerState.Failed } as ServerState.Failed
        assertFalse(failed.canRestart)
        assertTrue(manager.recentLogLines().contains("${ServerManager.MARKER} start-unavailable missing=bash"))
        assertTrue(servers.isEmpty())
    }

    @Test
    fun aServerThatCannotBeSpawnedRestartsWithinTheBudgetThenFails() {
        launchFailure = IOException("handshake")
        build().start(context)

        val failed = awaitState("failed") { it is ServerState.Failed } as ServerState.Failed
        assertTrue(failed.canRestart)
        assertEquals(4, manager.recentLogLines().count { it == "${ServerManager.MARKER} spawn-failed" })
    }

    @Test
    fun aServerThatNeverBecomesHealthyGivesUp() {
        healthy = false
        build(startupTimeoutMillis = 200).start(context)
        val process = await("launch") { servers.firstOrNull() }

        val failed = awaitState("failed") { it is ServerState.Failed } as ServerState.Failed

        assertTrue(failed.canRestart)
        assertTrue(process.isGone())
        assertEquals(RunIntent.FAILED, policy().intent)
        assertEquals(emptyList<File>(), records())
    }

    @Test
    fun setupRunsUnderTheServiceOnlyWhileTheServerIsStopped() {
        build().start(context)
        awaitRunning(1)
        val job = job()

        assertFalse(manager.runSetup(context, job))
        assertTrue(manager.stop(10_000))

        configureScript = { process ->
            Thread {
                for (index in 1..250) process.print("step $index")
                Thread.sleep(500)
                process.exit(0)
            }.start()
        }
        assertTrue(manager.runSetup(context, job))
        assertFalse(manager.runSetup(context, job()))
        manager.start(context)
        val script = await("script") { scripts.firstOrNull() }
        val running = manager.setup.value as SetupState.Running
        assertEquals(job, running.job)
        // The setup notification offers Cancel, never Stop.
        val action = foregroundNotification().actions.single()
        assertEquals(ServerService.ACTION_CANCEL_SETUP, shadowOf(action.actionIntent).savedIntent.action)

        val finished = await("finished") { manager.setup.value as? SetupState.Finished }

        assertEquals(0, finished.exitCode)
        assertEquals(ServerManager.SETUP_TAIL_LINES, finished.lines.size)
        assertEquals("step 250", finished.lines.last())
        assertEquals(
            listOf(FAKE_BASH, "--noprofile", "--norc", job.script.absolutePath) + job.args,
            script.spec.argv,
        )
        assertEquals(job.workingDir, script.spec.workingDir)
        assertFalse(script.spec.environment.containsKey(ProcessEnvironment.LAUNCH_TOKEN))
        val setupLog = File(paths.logsDir, ServerManager.SETUP_LOG).readLines()
        assertTrue(setupLog.containsAll((1..250).map { "step $it" }))
        assertTrue(manager.logFiles().map { it.name }.containsAll(listOf(ServerManager.SETUP_LOG, ServerManager.SERVER_LOG)))
        await("released") { (!inForeground()).takeIf { it } }
        // The start requested during setup was refused, not queued.
        assertEquals(1, servers.size)
        assertEquals(ServerState.Stopped(userStopped = true), manager.state.value)
        // A successful job never reads logcat.
        assertTrue(nativeQueries.isEmpty())
    }

    @Test
    fun cancelSetupStopsTheJobsWholeGroup() {
        build()
        configureScript = { process -> Thread { process.print("cloning into SillyBunny") }.start() }
        assertTrue(manager.runSetup(context, job()))
        await("first line") { (manager.setup.value as? SetupState.Running)?.lines?.takeIf { it.isNotEmpty() } }

        manager.cancelSetup()

        val finished = await("finished") { manager.setup.value as? SetupState.Finished }
        assertEquals(128 + Signals.SIGTERM, finished.exitCode)
        assertTrue(finished.cancelled)
        assertEquals(listOf("group:15"), scripts.single().signals)
        assertTrue(manager.runSetup(context, job()))
    }

    @Test
    fun aDeniedSetupServiceCancelsTheJob() {
        build()
        deliver(Intent("unused"))
        shadowService().setThrowInStartForeground(IllegalStateException("not allowed"))
        configureScript = { process -> Thread { process.print("cloning") }.start() }

        assertTrue(manager.runSetup(context, job()))

        val finished = await("finished") { manager.setup.value as? SetupState.Finished }
        assertNotEquals(0, finished.exitCode)
        assertFalse(finished.cancelled)
    }

    @Test
    fun anAbandonedUpdateRestoresTheServerItStoppedWhileAnActivityIsVisible() {
        build()
        manager.onActivityStarted(context)
        manager.start(context)
        awaitRunning(1)
        onUpdaterThread { manager.serverController.stopForUpdate() }
        assertEquals(ServerState.Stopped(userStopped = true), manager.state.value)

        onUpdaterThread { manager.serverController.resumeAfterAbandonedUpdate() }

        awaitRunning(2)
        assertTrue(manager.recentLogLines().contains("${ServerManager.MARKER} update-abandoned restore=start"))
        // The same result again, or a later one, restores nothing more.
        onUpdaterThread { manager.serverController.resumeAfterAbandonedUpdate() }
        settle()
        assertEquals(2, servers.size)
        assertEquals(listOf(ServerService.ACTION_START, ServerService.ACTION_START), starts)
    }

    @Test
    fun anAbandonedUpdateWithoutAVisibleActivityRestoresAtTheNextActivityStart() {
        build()
        manager.onActivityStarted(context)
        manager.start(context)
        awaitRunning(1)
        manager.onActivityStopped()
        assertFalse(manager.activityVisible)
        onUpdaterThread { manager.serverController.stopForUpdate() }

        onUpdaterThread { manager.serverController.resumeAfterAbandonedUpdate() }
        onUpdaterThread { manager.serverController.resumeAfterAbandonedUpdate() }

        // No foreground-service start from the background: the platform would refuse it.
        settle()
        assertEquals(listOf(ServerService.ACTION_START), starts)
        assertEquals(1, servers.size)
        assertEquals(ServerState.Stopped(userStopped = true), manager.state.value)

        manager.onActivityStarted(context)
        assertTrue(manager.activityVisible)
        awaitRunning(2)
        assertEquals(listOf(ServerService.ACTION_START, ServerService.ACTION_START), starts)
        manager.onActivityStopped()
        manager.onActivityStarted(context)
        settle()
        assertEquals(2, servers.size)
    }

    @Test
    fun anAbandonedUpdateRestoresOnlyAServerThatTheUpdateStopped() {
        build()
        manager.onActivityStarted(context)
        // Nothing ran when the update stopped everything.
        onUpdaterThread { manager.serverController.stopForUpdate() }
        onUpdaterThread { manager.serverController.resumeAfterAbandonedUpdate() }
        settle()
        assertTrue(starts.isEmpty())

        // A result without any stop for an update leaves a running server alone.
        manager.start(context)
        awaitRunning(1)
        onUpdaterThread { manager.serverController.resumeAfterAbandonedUpdate() }
        settle()
        assertEquals(listOf(ServerService.ACTION_START), starts)
        assertEquals(1, servers.size)
        assertTrue(manager.state.value is ServerState.Running)
    }

    @Test
    fun anExplicitStartReplacesAPendingRestore() {
        build()
        manager.onActivityStarted(context)
        manager.start(context)
        awaitRunning(1)
        manager.onActivityStopped()
        onUpdaterThread { manager.serverController.stopForUpdate() }
        onUpdaterThread { manager.serverController.resumeAfterAbandonedUpdate() }

        manager.start(context)
        awaitRunning(2)
        manager.onActivityStarted(context)

        settle()
        assertEquals(2, servers.size)
        assertFalse(manager.recentLogLines().any { it.contains("update-abandoned") })
    }

    @Test
    fun aStaleGitLockIsRemovedRightBeforeTheServerIsSpawned() {
        val lock = gitLock()
        build().start(context)

        awaitRunning(1)

        assertFalse(lock.exists())
        assertTrue(manager.recentLogLines().contains("${ServerManager.MARKER} stale-git-lock removed"))
    }

    @Test
    fun aSetupJobRunsOnFreshPathsAndAServerStartDoesNotAskForThem() {
        val requests = AtomicInteger()
        val fresh = RuntimePaths(paths.filesDir, paths.cacheDir, File(temporary.root, "lib-fresh"))
        build(setupPaths = { requests.incrementAndGet(); fresh })
        configureScript = { it.exit(0) }

        assertTrue(manager.runSetup(context, job()))
        val script = await("script") { scripts.firstOrNull() }
        await("finished") { manager.setup.value as? SetupState.Finished }

        assertEquals(1, requests.get())
        assertEquals(fresh.nativeLibraryDir.path, script.spec.environment["LD_LIBRARY_PATH"])
        assertEquals("/dev/null", script.spec.environment["GIT_CONFIG_GLOBAL"])
        assertEquals("/dev/null", script.spec.environment["NPM_CONFIG_USERCONFIG"])

        manager.start(context)
        val running = awaitRunning(1)
        assertEquals(paths.nativeLibraryDir.path, servers.single().spec.environment["LD_LIBRARY_PATH"])
        assertEquals("/dev/null", servers.single().spec.environment["NPM_CONFIG_USERCONFIG"])
        assertEquals(1, requests.get())
        assertTrue(running.session.port > 0)
    }

    @Test
    fun aSetupJobDoesNotStartWhenTheFreshLayoutCannotBeBuilt() {
        build(setupPaths = { throw LaunchUnavailableException("runtime-layout") })
        configureScript = { it.exit(0) }

        assertTrue(manager.runSetup(context, job()))

        val finished = await("finished") { manager.setup.value as? SetupState.Finished }
        assertEquals(ServerManager.SETUP_START_FAILED, finished.exitCode)
        assertTrue(scripts.isEmpty())
    }

    @Test
    fun aStaleGitLockIsRemovedRightBeforeASetupJobIsSpawned() {
        val lock = gitLock()
        build()
        configureScript = { it.exit(0) }

        assertTrue(manager.runSetup(context, job()))

        await("finished") { manager.setup.value as? SetupState.Finished }
        assertFalse(lock.exists())
        val setupLog = File(paths.logsDir, ServerManager.SETUP_LOG).readLines()
        assertTrue(setupLog.contains("${ServerManager.MARKER} stale-git-lock removed"))
    }

    @Test
    fun aGitLockIsKeptWhileTheServerRuns() {
        build().start(context)
        awaitRunning(1)
        val lock = gitLock()
        configureScript = { it.exit(0) }

        assertEquals(0, runScript())

        assertTrue(lock.exists())
        assertFalse(manager.recentLogLines().any { it.contains("stale-git-lock") })
    }

    @Test
    fun aGitLockIsKeptWhileASetupJobRuns() {
        build()
        assertTrue(manager.runSetup(context, job()))
        await("script") { scripts.firstOrNull() }
        val lock = gitLock()
        configureScript = { it.exit(0) }

        assertEquals(0, runScript())
        assertTrue(lock.exists())

        // Once the job is gone, nothing holds the lock any more.
        manager.cancelSetup()
        await("finished") { manager.setup.value as? SetupState.Finished }
        assertEquals(0, runScript())
        assertFalse(lock.exists())
    }

    @Test
    fun onlyARegularLockFileInARealGitDirectoryIsRemoved() {
        val target = File(temporary.root, "elsewhere.lock").apply { writeText("") }
        val git = File(paths.checkoutDir, ".git").apply { mkdirs() }
        val link = File(git, "index.lock")
        Files.createSymbolicLink(link.toPath(), target.toPath())
        build().start(context)

        awaitRunning(1)

        assertTrue(Files.isSymbolicLink(link.toPath()))
        assertTrue(target.exists())
    }

    @Test
    fun anUnexpectedExitLeavesOneRedactedRecordWithTheLogsAndTheNewestReport() {
        build().start(context)
        val running = awaitRunning(1)
        val token = running.session.token
        servers[0].print("server says $token")
        await("line") { manager.recentLogLines().takeIf { lines -> lines.any { it.startsWith("server says") } } }
        nativeLines = listOf("E/nodejs ( 4207): FATAL ERROR: Reached heap limit", "E/nodejs ( 4207): token=$token")
        val report = """{"header":{"event":"Allocation failed","note":"$token"}}"""
        File(reportsDir(), "report.20261024.120040.4207.0.001.json").writeText(report)

        servers[0].exit(1)
        awaitRunning(2)

        val record = records().single()
        val lines = record.readLines()
        assertTrue(lines.first().startsWith("${CrashRecords.HEADER} time="))
        assertTrue(lines.first().contains(" exit=1 uptimeMs="))
        assertTrue(lines.contains("server says ${RedactingLineSplitter.REDACTED}"))
        assertTrue(lines.contains("${ServerManager.MARKER} exit code=1"))
        assertTrue(lines.contains("${CrashRecords.HEADER} native-log tag=nodejs lines=2"))
        assertTrue(lines.contains("E/nodejs ( 4207): token=${RedactingLineSplitter.REDACTED}"))
        // Once: the log tail was read before the native lines joined the server log.
        assertEquals(1, lines.count { it == "E/nodejs ( 4207): FATAL ERROR: Reached heap limit" })
        val reportHeader = "${CrashRecords.HEADER} node-report file=report.20261024.120040.4207.0.001.json"
        assertTrue(lines.contains("$reportHeader bytes=${report.length}"))
        assertTrue(lines.contains("""{"header":{"event":"Allocation failed","note":"[REDACTED]"}}"""))
        assertEquals("${CrashRecords.HEADER} end", lines.last())
        assertTrue(manager.recentLogLines().contains("${ServerManager.MARKER} crash-record name=${record.name}"))
        assertEquals(emptyList<String>(), reportsDir().list()!!.toList())
        assertFalse(crashDir().walkTopDown().filter { it.isFile }.any { it.readText().contains(token) })
    }

    @Test
    fun anExitStatusFromASignalIsRecordedWithTheSignal() {
        build().start(context)
        awaitRunning(1)

        servers[0].exit(128 + 11)
        awaitRunning(2)
        servers[1].exit(128 + 6)
        awaitRunning(3)

        val headers = records().map { it.readLines().first() }
        assertEquals(2, headers.size)
        assertTrue(headers[0].contains(" exit=134 signal=6 SIGABRT uptimeMs="))
        assertTrue(headers[1].contains(" exit=139 signal=11 SIGSEGV uptimeMs="))
    }

    @Test
    fun aRequestedStopAndACleanExitLeaveNoRecord() {
        build().start(context)
        awaitRunning(1)
        assertTrue(manager.stop(10_000))
        manager.start(context)
        awaitRunning(2)

        servers[1].exit(0)

        awaitState("stopped") { it == ServerState.Stopped(userStopped = false) }
        assertEquals(emptyList<File>(), records())
        assertFalse(manager.recentLogLines().any { it.contains("crash-record") })
    }

    @Test
    fun atMostFiveRecordsStayAndNoReportOutlivesItsRecord() {
        build().start(context)
        awaitRunning(1)

        for (count in 1..7) {
            File(reportsDir(), "report.20261024.120000.${4000 + count}.0.001.json").writeText("""{"n":$count}""")
            servers[count - 1].exit(1)
            awaitRunning(count + 1)
            // Two minutes apart, so the restart policy keeps restarting.
            clock.addAndGet(2 * 60_000L)
        }

        val kept = records()
        assertEquals(CrashRecords.KEEP, kept.size)
        assertTrue(kept.first().readLines().contains("""{"n":7}"""))
        assertTrue(kept.last().readLines().contains("""{"n":3}"""))
        assertEquals(CrashRecords.KEEP, File(crashDir(), "records").list()!!.size)
        assertEquals(emptyList<String>(), reportsDir().list()!!.toList())
    }

    @Test
    fun onlyTheServerGetsNodesReportOptionsWithAPrivateReportDirectory() {
        build().start(context)
        awaitRunning(1)
        assertTrue(manager.stop(10_000))
        configureScript = { it.exit(0) }
        assertTrue(manager.runSetup(context, job()))
        await("finished") { manager.setup.value as? SetupState.Finished }

        assertEquals(
            ProcessEnvironment.reportOptions(reportsDir()).joinToString(" "),
            servers.single().spec.environment[ProcessEnvironment.NODE_OPTIONS],
        )
        assertTrue(reportsDir().isDirectory)
        assertFalse(scripts.single().spec.environment.containsKey(ProcessEnvironment.NODE_OPTIONS))
        // Outside the checkout, whose data/ and config.yaml the DocumentsProvider exposes.
        assertFalse(crashDir().canonicalPath.startsWith(paths.checkoutDir.canonicalPath + File.separator))
    }

    @Test
    fun theSetupNotificationsCancelStopsTheJobAsTheInAppCancelDoes() {
        build()
        configureScript = { process -> Thread { process.print("cloning into SillyBunny") }.start() }
        assertTrue(manager.runSetup(context, job()))
        await("first line") { (manager.setup.value as? SetupState.Running)?.lines?.takeIf { it.isNotEmpty() } }

        val action = foregroundNotification().actions.single()
        val cancel = shadowOf(action.actionIntent)
        assertTrue(cancel.isService)
        assertTrue(cancel.isImmutable)
        assertEquals(ServerService.ACTION_CANCEL_SETUP, cancel.savedIntent.action)
        assertEquals(ServerService::class.java.name, cancel.savedIntent.component!!.className)
        assertNull(cancel.savedIntent.extras)

        assertEquals(Service.START_NOT_STICKY, deliver(cancel.savedIntent))

        val finished = await("finished") { manager.setup.value as? SetupState.Finished }
        assertEquals(128 + Signals.SIGTERM, finished.exitCode)
        assertTrue(finished.cancelled)
        assertEquals(listOf("group:15"), scripts.single().signals)
        await("released") { (!inForeground()).takeIf { it } }
        assertTrue(servers.isEmpty())
    }

    @Test
    fun aRepeatedOrLateCancelChangesNothing() {
        build()
        configureScript = { process -> Thread { process.print("cloning into SillyBunny") }.start() }
        assertTrue(manager.runSetup(context, job()))
        await("first line") { (manager.setup.value as? SetupState.Running)?.lines?.takeIf { it.isNotEmpty() } }
        val cancel = ServerService.intent(context, ServerService.ACTION_CANCEL_SETUP)

        deliver(cancel)
        deliver(cancel)

        val finished = await("finished") { manager.setup.value as? SetupState.Finished }
        assertTrue(finished.cancelled)
        assertEquals(listOf("group:15"), scripts.single().signals)

        // After the job: the result stays and nothing starts.
        assertEquals(Service.START_NOT_STICKY, deliver(cancel))
        settle()
        assertSame(finished, manager.setup.value)
        assertEquals(1, scripts.size)
        assertTrue(servers.isEmpty())
        assertEquals(listOf(ServerService.ACTION_SETUP), starts)

        // While the server runs: it keeps running, and the service stays sticky and in the foreground.
        manager.start(context)
        val running = awaitRunning(1)
        assertEquals(Service.START_STICKY, deliver(cancel))
        settle()
        assertEquals(running, manager.state.value)
        assertTrue(servers.single().signals.isEmpty())
        assertTrue(inForeground())
        assertEquals(RunIntent.RUN, policy().intent)
    }

    @Test
    fun aCancelThatReachesANewProcessStartsAndStopsNothing() {
        // A new process: no job, and a persisted wish to run the server that only a sticky restart may act on.
        ServerStateStore(context).savePolicy(PolicyState(RunIntent.RUN, emptyList()))
        build()
        val cancel = ServerService.intent(context, ServerService.ACTION_CANCEL_SETUP)

        assertEquals(Service.START_NOT_STICKY, deliver(cancel))

        settle()
        assertEquals(startId, shadowService().stopSelfResultId)
        assertTrue(starts.isEmpty())
        assertTrue(servers.isEmpty())
        assertTrue(scripts.isEmpty())
        assertEquals(SetupState.Idle, manager.setup.value)
        assertEquals(PolicyState(RunIntent.RUN, emptyList()), policy())
    }

    @Test
    fun setupOutputBurstPublishesTrailingLinesAndFlushesToDisk() {
        build()
        val release = CountDownLatch(1)
        configureScript = { process ->
            Thread {
                for (index in 1..60) process.print("burst $index")
                release.await(10, TimeUnit.SECONDS)
                process.exit(0)
            }.start()
        }

        assertTrue(manager.runSetup(context, job()))
        val running = await("trailing burst line") {
            (manager.setup.value as? SetupState.Running)?.takeIf { it.lines.lastOrNull() == "burst 60" }
        }
        assertEquals(60, running.lines.size)
        val liveLog = File(paths.logsDir, ServerManager.SETUP_LOG).readLines()
        assertTrue(liveLog.contains("burst 1"))
        assertTrue(liveLog.contains("burst 60"))

        release.countDown()
        val finished = await("finished") { manager.setup.value as? SetupState.Finished }
        assertEquals(0, finished.exitCode)
        assertEquals(60, finished.lines.size)
        assertEquals("burst 60", finished.lines.last())
    }

    @Test
    fun listenerAnnouncementWakesMonitorImmediatelyInsteadOfWaitingForHealthPoll() {
        configureServer = {}
        build(healthPollMillis = 5_000).start(context)
        val process = await("launch") { servers.firstOrNull() }
        // Give monitor time to enter its 5-second waitForExit sleep before announcing.
        Thread.sleep(50)
        val announcedAt = System.nanoTime()
        process.announceListening()
        awaitRunning(1)
        val elapsedMillis = TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - announcedAt)
        assertTrue("expected immediate wake (<1500ms) instead of 5000ms poll, got ${elapsedMillis}ms", elapsedMillis < 1_500)
        assertEquals(10L, ServerManager.probeBackoffMillis(1))
        assertEquals(25L, ServerManager.probeBackoffMillis(2))
        assertEquals(50L, ServerManager.probeBackoffMillis(3))
        assertEquals(50L, ServerManager.probeBackoffMillis(4))
    }

    @Test
    fun sessionProcessTracksAtOneSecondInitiallyAndTenSecondsAfterThirtySeconds() {
        assertEquals(1_000L, SessionProcess.trackIntervalMillis(0L))
        assertEquals(1_000L, SessionProcess.trackIntervalMillis(29_999L))
        assertEquals(10_000L, SessionProcess.trackIntervalMillis(30_000L))
        assertEquals(10_000L, SessionProcess.trackIntervalMillis(120_000L))
    }

    @Test
    fun requestTrimMemoryPostsToTrimEndpointWithLaunchCookieOnlyWhileRunning() {
        val trims = CopyOnWriteArrayList<Pair<Int, String>>()
        configureServer = {}
        build(trimMemory = { port, token ->
            trims += port to token
            true
        })
        // Stopped: no trim sent.
        manager.requestTrimMemory()
        Thread.sleep(50)
        assertTrue(trims.isEmpty())

        // Starting before healthy: no trim sent.
        manager.start(context)
        val process = await("launch") { servers.firstOrNull() }
        manager.requestTrimMemory()
        Thread.sleep(50)
        assertTrue(trims.isEmpty())

        // Running with verified listener: sends port + launch token.
        process.announceListening()
        val running = awaitRunning(1)
        manager.requestTrimMemory()
        await("trim request") { trims.firstOrNull() }
        assertEquals(listOf(running.session.port to running.session.token), trims.toList())
    }

    @Test
    fun sendTrimMemoryRequestUsesPostWithLaunchCookieAndNoOriginHeader() {
        val methods = CopyOnWriteArrayList<String>()
        val pathsSeen = CopyOnWriteArrayList<String>()
        val cookies = CopyOnWriteArrayList<String?>()
        val origins = CopyOnWriteArrayList<String?>()
        val port = TestPorts.bindLoopback(SESSION_TEST_PORTS).use { it.localPort }
        val server = HttpServer.create(InetSocketAddress("127.0.0.1", port), 0).apply {
            createContext("/") { exchange ->
                methods += exchange.requestMethod
                pathsSeen += exchange.requestURI.path
                cookies += exchange.requestHeaders.getFirst("Cookie")
                origins += exchange.requestHeaders.getFirst("Origin")
                exchange.sendResponseHeaders(204, -1)
                exchange.close()
            }
            start()
        }
        try {
            val token = "0123456789abcdef".repeat(4)
            assertTrue(ServerManager.sendTrimMemoryRequest(port, token))
            assertEquals(listOf("POST"), methods.toList())
            assertEquals(listOf(ServerManager.TRIM_MEMORY_PATH), pathsSeen.toList())
            assertEquals(listOf("${LaunchSession.COOKIE_NAME}=$token"), cookies.toList())
            assertEquals(listOf<String?>(null), origins.toList())
        } finally {
            server.stop(0)
        }
    }

    /** Runs [block] on its own thread, as the APK updater's worker does, and waits for it. */
    private fun onUpdaterThread(block: () -> Unit) {
        val thread = Thread(block, "apk-updater").apply { start() }
        thread.join(15_000)
        assertFalse(thread.isAlive)
    }

    /** Gives a wrongly started server time to appear before the test checks that none did. */
    private fun settle() {
        Thread.sleep(150)
        idleMain()
    }

    private fun gitLock(): File = File(paths.checkoutDir, ".git/index.lock").apply {
        parentFile!!.mkdirs()
        writeText("")
    }

    private fun runScript(): Int = manager.scriptRunner.run(
        File(paths.filesDir, "check.sh"), emptyList(), paths.filesDir, {}, CancellationSignal(),
    )

    private fun job() = SetupJob(
        File(paths.checkoutDir, "scripts/bootstrap/install.sh"),
        listOf("--no-start", "--dir", paths.checkoutDir.path, "--ref", "staging", "--use-node"),
        paths.filesDir,
    )

    private companion object {
        const val FAKE_START = "fake-start.sh"
        const val FAKE_BASH = "fake-bash"

        /** Host test ports (20000-60999) that are also server session ports (49152-65535). */
        val SESSION_TEST_PORTS = PortPolicy.RANGE.first..60_999
    }
}
