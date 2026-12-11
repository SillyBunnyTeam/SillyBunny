package io.github.sillybunnyteam.sillybunny.update

import android.app.Application
import android.os.Looper
import androidx.activity.ComponentActivity
import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider
import androidx.test.core.app.ApplicationProvider
import io.github.sillybunnyteam.sillybunny.ClosingFileObserver
import java.io.File
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import org.json.JSONArray
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNotSame
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.android.controller.ActivityController
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [29, 37], shadows = [ClosingFileObserver::class])
class AppUpdaterTest {
    private val context = ApplicationProvider.getApplicationContext<Application>()
    private val controller = Robolectric.buildActivity(ComponentActivity::class.java)
    private val stoppedActivities = mutableListOf<ActivityController<ComponentActivity>>()
    private lateinit var updater: AppUpdater

    @Before
    fun resetState() {
        UpdateInstaller.resetForTest()
        context.getSharedPreferences("app_updates", 0).edit().clear().commit()
        File(context.filesDir, "status/update-blocked.json").delete()
        CoreTestFixtures.pinInstalledVersion(context)
        controller.setup()
        updater = AppUpdater.forActivity(controller.get())
        assertSame("ViewModel must use the current Application", context, updater.getApplication<Application>())
    }

    @After
    fun close() {
        UpdateInstaller.awaitBackgroundWork()
        UpdateForeground.detach(controller.get())
        controller.get().viewModelStore.clear()
        controller.pause().stop().destroy()
        // Release the status observers of the updaters that simulated process death.
        stoppedActivities.forEach {
            it.get().viewModelStore.clear()
            it.destroy()
        }
        File(context.filesDir, "status/update-blocked.json").delete()
        UpdateInstaller.resetForTest()
    }

    @Test
    fun settingsCanDisableAutomaticChecksAndShareTheActivityInstance() {
        assertTrue(updater.enabled)
        assertSame(updater, AppUpdater.forActivity(controller.get()))
        updater.enabled = false
        assertFalse(UpdateStore(context).enabled)
        updater.onLaunch()
        waitForWorker()
        assertNull(updater.lastResult)
        assertFalse(updater.state.visible)
    }

    @Test
    fun showsAnExistingMalformedBlockEvenWhenAutomaticChecksAreOff() {
        val file = File(context.filesDir, "status/update-blocked.json")
        file.parentFile!!.mkdirs()
        file.writeText("{")
        updater.enabled = false
        updater.onLaunch()
        await { updater.state.blocked != null }
        assertTrue(updater.state.visible)
        assertEquals(UpdatePhase.REQUIRED, updater.state.phase)
        updater.later()
        assertFalse(updater.state.visible)
    }

    @Test
    fun observesABlockWrittenAfterLaunch() {
        updater.enabled = false
        updater.onLaunch()
        waitForWorker()
        val file = File(context.filesDir, "status/update-blocked.json")
        file.writeText("""{"required":2,"installed":1,"reason":"newer"}""")
        updater.onForeground()
        await { updater.state.blocked != null }
        assertEquals(2L, updater.state.blocked!!.requiredVersionCode)
        assertTrue(updater.state.visible)
    }

    @Test
    fun removesTheRequiredVariantWhenTheGateClears() {
        val file = File(context.filesDir, "status/update-blocked.json")
        file.parentFile!!.mkdirs()
        file.writeText("{}")
        updater.enabled = false
        updater.onLaunch()
        await { updater.state.blocked != null }
        file.delete()
        updater.onForeground()
        await { updater.state.blocked == null }
        assertEquals(UpdatePhase.IDLE, updater.state.phase)
    }

    @Test
    fun consumesTheReplacementOnAnExplicitLaunch() {
        UpdateStore(context).recordReplacement(2)
        updater.enabled = false
        updater.onLaunch()
        await { updater.state.updatedVersionCode == 2L }
        assertEquals(UpdatePhase.UPDATED, updater.state.phase)
        assertTrue(updater.state.visible)
        assertNull(UpdateStore(context).consumeReplacement())
        assertNotNull(updater.state.updatedVersionCode)
    }

    @Test
    fun checkNowRunsEvenWhenAutomaticChecksAreDisabledAndRetainsItsResult() {
        updater.enabled = false
        updater.checkNow()
        assertEquals(UpdatePhase.CHECKING, updater.state.phase)
        await { updater.lastResult != null }
        assertTrue(updater.state.visible)
        assertNotNull(updater.state.lastResult)
        assertFalse(updater.enabled)
    }

    @Test
    fun installFailureIsSurfacedOnceRatherThanOnEveryForegroundReturn() {
        updater.enabled = false
        updater.onLaunch()
        UpdateStore(context).lastInstallResult = InstallResult(outcome = InstallOutcome.FAILED)
        updater.onForeground()
        assertEquals(UpdatePhase.ERROR, updater.state.phase)
        updater.later()
        updater.onForeground()
        assertFalse(updater.state.visible)
    }

    @Test
    fun laterKeepsADismissedCheckHiddenWhileRetainingItsResult() {
        updater.enabled = false
        updater.checkNow()
        updater.later()
        await { updater.lastResult != null }
        assertFalse(updater.state.visible)
    }

    @Test
    fun finalTeardownRemovesAnUncommittedVerifiedDownload() {
        val download = File(context.cacheDir, "updates/candidate.apk")
        download.parentFile!!.mkdirs()
        download.writeText("verified fixture")
        UpdateStore(context).downloadedApk = download.absolutePath
        controller.get().viewModelStore.clear()
        assertFalse(download.exists())
        assertNull(UpdateStore(context).downloadedApk)
    }

    @Test
    fun finalTeardownRetainsTheDownloadOwnedByAnActiveInstallerSession() {
        val download = File(context.cacheDir, "updates/candidate.apk")
        download.parentFile!!.mkdirs()
        download.writeText("verified fixture")
        val store = UpdateStore(context)
        assertTrue(store.beginInstall(12, "active-callback", download, 2))
        controller.get().viewModelStore.clear()
        assertTrue(download.exists())
        assertEquals(12, store.activeSessionId)
        store.failInstall(12)
    }

    @Test
    fun launchRemovesAnInterruptedDownloadButPreservesUnrelatedCacheFiles() {
        val directory = File(context.cacheDir, "updates").apply { mkdirs() }
        val partial = File(directory, "update-interrupted.part").apply { writeText("partial") }
        val unrelated = File(directory, "keep.json").apply { writeText("keep") }
        updater.enabled = false
        updater.onLaunch()
        await { !partial.exists() }
        assertTrue(unrelated.exists())
        unrelated.delete()
    }

    @Test
    fun notificationDeniedPendingConfirmationCannotLeaveTheForegroundUiStuck() {
        // As in UpdateActivityHook, launch first: recovery now reports back through the store's listener.
        updater.enabled = false
        updater.onLaunch()
        waitForWorker()
        val store = UpdateStore(context)
        val apk = File(context.cacheDir, "updates/pending.apk")
        apk.parentFile!!.mkdirs()
        apk.writeText("verified fixture")
        assertTrue(store.beginInstall(32, "pending-callback", apk, 2))
        store.recordInstallResult(
            store.activeCallback()!!,
            InstallResult(InstallOutcome.AWAITING_USER_ACTION),
            terminal = false,
        )
        UpdateForeground.attach(controller.get())
        try {
            updater.onForeground()
            UpdateInstaller.awaitBackgroundWork()
            await { updater.state.phase == UpdatePhase.ERROR }
            assertNull(store.activeSessionId)
            assertFalse(apk.exists())
        } finally {
            UpdateForeground.detach(controller.get())
        }
    }

    @Test
    fun aSatisfiedRequirementKeepsThePostUpdateNoticeInsteadOfDemandingAnUpdate() {
        installedVersion(2)
        blockedStatus("""{"required":2,"installed":1,"reason":"newer"}""")
        UpdateStore(context).recordReplacement(2)
        updater.enabled = false
        updater.onLaunch()
        await { updater.state.initialized }
        assertNull(updater.state.blocked)
        assertEquals(UpdatePhase.UPDATED, updater.state.phase)
        assertTrue(updater.state.visible)
        updater.onForeground()
        waitForWorker()
        assertNull(updater.state.blocked)
        assertEquals(UpdatePhase.UPDATED, updater.state.phase)
    }

    @Test
    fun aSatisfiedRequirementIsNotShownOnAPlainLaunch() {
        installedVersion(3)
        blockedStatus("""{"required":2,"installed":1,"reason":"newer"}""")
        updater.enabled = false
        updater.onLaunch()
        waitForWorker()
        assertNull(updater.state.blocked)
        assertFalse(updater.state.visible)
        assertEquals(UpdatePhase.IDLE, updater.state.phase)
    }

    @Test
    fun anUnmetRequirementStillShowsTheRequiredPromptAfterAnUpdate() {
        installedVersion(2)
        blockedStatus("""{"required":3,"installed":2,"reason":"newer"}""")
        val store = UpdateStore(context)
        val apk = File(context.cacheDir, "updates/applied-v2.apk").apply {
            parentFile!!.mkdirs()
            writeText("applied fixture")
        }
        assertTrue(store.beginInstall(77, "applied-callback", apk, 2))
        store.recordReplacement(2)
        updater.enabled = false
        updater.onLaunch()
        await { updater.state.initialized }
        assertEquals(3L, updater.state.blocked!!.requiredVersionCode)
        assertEquals(UpdatePhase.REQUIRED, updater.state.phase)
        assertTrue(updater.state.visible)
    }

    @Test
    fun requirementsThatTheInstalledVersionCannotSatisfyStayBlocking() {
        installedVersion(5)
        blockedStatus("""{"required":null,"installed":5,"reason":"missing"}""")
        updater.enabled = false
        updater.onLaunch()
        await { updater.state.blocked != null }
        assertEquals(UpdatePhase.REQUIRED, updater.state.phase)
        assertEquals("missing", updater.state.blocked!!.reason)
    }

    @Test
    fun aCancelledOrFailedInstallRestoresTheServerThatTheUpdateStopped() {
        val resumes = AtomicInteger()
        updater.serverController = object : ServerController {
            override fun stopForUpdate() = Unit

            override fun resumeAfterAbandonedUpdate() {
                assertNotSame(Looper.getMainLooper(), Looper.myLooper())
                resumes.incrementAndGet()
            }
        }
        updater.enabled = false
        updater.onLaunch()
        waitForWorker()
        listOf(InstallOutcome.ABORTED, InstallOutcome.FAILED).forEachIndexed { index, outcome ->
            UpdateStore(context).lastInstallResult = InstallResult(outcome = outcome)
            updater.onForeground()
            await { resumes.get() == index + 1 }
            assertEquals(UpdatePhase.ERROR, updater.state.phase)
        }
        UpdateStore(context).lastInstallResult = InstallResult(outcome = InstallOutcome.SUCCESS)
        updater.onForeground()
        assertEquals(UpdatePhase.UPDATED, updater.state.phase)
        updater.awaitWorkerForTest()
        assertEquals(2, resumes.get())
    }

    @Test
    @Config(shadows = [ApkVerifierTest.ArchivePackageManager::class, ApkVerifierTest.ArchiveFlagsPackageManager::class])
    fun sourceApprovalSurvivesTheProcessDeathThatAndroid11CausesWhenTheGrantChanges() {
        UpdateTestServer().use { server ->
            server.json("/latest/android-update.json", CoreTestFixtures.manifest(version = 2).toString())
            server.bytes("/latest/${CoreTestFixtures.APK_NAME}", CoreTestFixtures.payload)
            val manager = shadowOf(context.packageManager)
            manager.installPackage(CoreTestFixtures.packageInfo(context, 1))
            manager.setCanRequestPackageInstalls(false)
            val store = UpdateStore(context)
            val apk = withActivity { activity ->
                val first = updaterFor(activity, repository(server))
                first.enabled = false
                first.onLaunch()
                await { first.state.initialized }
                first.checkNow()
                await { first.state.phase == UpdatePhase.AVAILABLE }
                first.requestUpdate()
                await { first.state.phase == UpdatePhase.AWAITING_SOURCE_PERMISSION }
                File(store.downloadedApk!!)
            }
            assertTrue(apk.isFile)
            manager.setPackageArchiveInfo(apk.absolutePath, CoreTestFixtures.packageInfo(context, 2))

            // Android 11 kills the app when the user allows installs from it, so nothing in memory survives;
            // the activity is recreated in a new process and the Settings result is delivered before onResume.
            manager.setCanRequestPackageInstalls(true)
            withActivity { activity ->
                val stops = AtomicInteger()
                val second = updaterFor(activity, repository(server))
                second.serverController = ServerController { stops.incrementAndGet() }
                second.enabled = false
                second.onLaunch()
                second.resumeAfterSourceApproval()
                await { store.activeSessionId != null }
                assertEquals(1, stops.get())
                assertEquals(2L, store.activeVersionCode(store.activeCallback()!!))
                assertEquals(UpdatePhase.INSTALLING, second.state.phase)
                assertTrue(second.state.visible)
                assertTrue(apk.isFile)
                store.failInstall(store.activeSessionId)
            }
        }
    }

    @Test
    fun aStaleSourceApprovalIsDroppedOnALaunchWithoutTheSettingsResult() {
        UpdateTestServer().use { server ->
            server.json("/latest/android-update.json", CoreTestFixtures.manifest(version = 2).toString())
            server.bytes("/latest/${CoreTestFixtures.APK_NAME}", CoreTestFixtures.payload)
            shadowOf(context.packageManager).setCanRequestPackageInstalls(false)
            val apk = withActivity { activity ->
                val first = updaterFor(activity, repository(server))
                first.enabled = false
                first.onLaunch()
                await { first.state.initialized }
                first.checkNow()
                await { first.state.phase == UpdatePhase.AVAILABLE }
                first.requestUpdate()
                await { first.state.phase == UpdatePhase.AWAITING_SOURCE_PERMISSION }
                File(UpdateStore(context).downloadedApk!!)
            }
            withActivity { activity ->
                val second = updaterFor(activity, repository(server))
                second.enabled = false
                second.onLaunch()
                await { second.state.initialized && !apk.exists() }
                assertNull(UpdateStore(context).downloadedApk)
                assertFalse(second.state.visible)
                second.resumeAfterSourceApproval()
                assertNotEquals(UpdatePhase.INSTALLING, second.state.phase)
            }
        }
    }

    private fun <T> withActivity(block: (ComponentActivity) -> T): T {
        val activity = Robolectric.buildActivity(ComponentActivity::class.java).setup()
        stoppedActivities += activity
        try {
            return block(activity.get())
        } finally {
            // Process death never calls onCleared, so keep the ViewModel and only drop the activity.
            activity.pause().stop()
        }
    }

    private fun updaterFor(
        activity: ComponentActivity,
        repository: UpdateRepository,
        autoCheckDelayMillis: Long = AppUpdater.AUTO_CHECK_DELAY_MILLIS,
    ): AppUpdater =
        ViewModelProvider(
            activity,
            object : ViewModelProvider.Factory {
                @Suppress("UNCHECKED_CAST")
                override fun <T : ViewModel> create(modelClass: Class<T>): T =
                    AppUpdater(context, repository, autoCheckDelayMillis) as T
            },
        )[AppUpdater::class.java]

    private fun repository(server: UpdateTestServer, defaultRef: String = "release") = UpdateRepository(
        context,
        manifestUrl = server.url("/latest/android-update.json"),
        releasesApiUrl = server.url("/releases"),
        http = UpdateHttpClient(allowDebugLoopback = true),
        supportedAbis = listOf(CoreTestFixtures.ABI),
        defaultRef = defaultRef,
        installedVersionCode = { CoreTestFixtures.INSTALLED_VERSION },
        installedSigner = { CoreTestFixtures.signer },
        archiveVerifier = { _, _, _ -> true },
    )

    private fun installedVersion(version: Long) = CoreTestFixtures.pinInstalledVersion(context, version)

    private fun blockedStatus(json: String) {
        File(context.filesDir, "status/update-blocked.json").apply {
            parentFile!!.mkdirs()
            writeText(json)
        }
    }

    @Test
    fun coldLaunchReleasesAnInterruptedPrecommitInsteadOfStayingInstalling() {
        val store = UpdateStore(context)
        val apk = File(context.cacheDir, "updates/interrupted.apk")
        apk.parentFile!!.mkdirs()
        apk.writeText("verified fixture")
        assertTrue(store.beginInstall(42, "interrupted-callback", apk, 2))
        updater.enabled = false
        updater.onLaunch()
        await { updater.state.initialized }
        assertEquals(UpdatePhase.ERROR, updater.state.phase)
        assertNull(store.activeSessionId)
        assertFalse(apk.exists())
    }

    @Test
    fun automaticUpdateCheckIsDeferredWhileBlockedStatusIsImmediate() {
        UpdateTestServer().use { server ->
            server.json("/latest/android-update.json", CoreTestFixtures.manifest(version = 2).toString())
            blockedStatus("""{"required":2,"installed":1,"reason":"newer"}""")
            withActivity { activity ->
                val deferred = updaterFor(activity, repository(server))
                deferred.enabled = true
                deferred.onLaunch()
                await { deferred.state.initialized && deferred.state.blocked != null }
                // Blocked status & FileObserver are immediate for Smoke Step 5, while the remote check stays deferred.
                assertEquals(UpdatePhase.REQUIRED, deferred.state.phase)
                assertNull(deferred.lastResult)

                // Advancing the main looper past the 60s deferral window fires the automatic check.
                shadowOf(Looper.getMainLooper()).idleFor(AppUpdater.AUTO_CHECK_DELAY_MILLIS, TimeUnit.MILLISECONDS)
                await { deferred.lastResult != null }
                assertEquals(UpdatePhase.AVAILABLE, deferred.state.phase)
                assertNotNull(deferred.state.candidate)
            }
        }
    }

    @Test
    fun aRateLimitedAutomaticCheckChangesNothingAndAManualOneReportsIt() {
        UpdateTestServer().use { server ->
            server.handle("/releases") { exchange ->
                exchange.responseHeaders.set("x-ratelimit-remaining", "0")
                exchange.sendResponseHeaders(403, -1)
            }
            withActivity { activity ->
                val deferred = updaterFor(activity, repository(server, defaultRef = "staging"))
                deferred.enabled = true
                deferred.onLaunch()
                await { deferred.state.initialized }
                val before = deferred.state

                shadowOf(Looper.getMainLooper()).idleFor(AppUpdater.AUTO_CHECK_DELAY_MILLIS, TimeUnit.MILLISECONDS)
                deferred.awaitWorkerForTest()
                shadowOf(Looper.getMainLooper()).idle()
                assertTrue(server.requests.contains("/releases"))
                assertEquals(before, deferred.state)
                assertNull(deferred.lastResult)

                deferred.checkNow()
                await { deferred.lastResult != null }
                assertEquals(UpdateCheckResult.Failed(UpdateCheckFailure.RATE_LIMITED), deferred.lastResult)
                assertEquals(UpdatePhase.ERROR, deferred.state.phase)
                assertTrue(deferred.state.visible)
            }
        }
    }

    @Test
    fun aManualCheckDismissedDuringARateLimitedAutomaticCheckDoesNotLeaveTheUpdaterChecking() {
        UpdateTestServer().use { server ->
            val started = CountDownLatch(1)
            val release = CountDownLatch(1)
            server.handle("/releases") { exchange ->
                started.countDown()
                release.await(10, TimeUnit.SECONDS)
                exchange.responseHeaders.set("x-ratelimit-remaining", "0")
                exchange.sendResponseHeaders(403, -1)
            }
            withActivity { activity ->
                val subject = updaterFor(activity, repository(server, defaultRef = "staging"), autoCheckDelayMillis = 0L)
                subject.enabled = true
                subject.onLaunch()
                await { subject.state.initialized }
                assertTrue(started.await(10, TimeUnit.SECONDS))
                assertEquals(UpdatePhase.IDLE, subject.state.phase)

                subject.checkNow()
                assertEquals(UpdatePhase.CHECKING, subject.state.phase)
                subject.later()
                assertFalse(subject.state.visible)

                release.countDown()
                subject.awaitWorkerForTest()
                shadowOf(Looper.getMainLooper()).idle()
                assertEquals(UpdatePhase.IDLE, subject.state.phase)
                assertFalse(subject.state.visible)
                assertNull(subject.lastResult)
            }
        }
    }

    @Test
    fun aCancelledDownloadAfterAChannelSwitchDoesNotOfferTheOldCandidateAgain() {
        channelSwitchDuringDownload(apkStatus = 200) { subject, release ->
            subject.later()
            release.countDown()
            await { subject.state.phase != UpdatePhase.DOWNLOADING }
            assertEquals(UpdatePhase.IDLE, subject.state.phase)
        }
    }

    @Test
    fun aFailedDownloadAfterAChannelSwitchDoesNotOfferTheOldCandidateAgain() {
        channelSwitchDuringDownload(apkStatus = 500) { subject, release ->
            release.countDown()
            await { subject.state.phase != UpdatePhase.DOWNLOADING }
            assertEquals(UpdatePhase.ERROR, subject.state.phase)
        }
    }

    @Test
    fun switchingTheChannelAwayAndBackDuringADownloadKeepsTheCandidateOfThatChannel() {
        UpdateTestServer().use { server ->
            val downloadStarted = CountDownLatch(1)
            val release = CountDownLatch(1)
            val apkPath = "/rc/${CoreTestFixtures.APK_NAME}"
            server.json("/rc/android-update.json", CoreTestFixtures.manifest(version = 3, prerelease = true).toString())
            server.json(
                "/releases",
                JSONArray().put(
                    CoreTestFixtures.release(server.url("/rc/android-update.json"), server.url(apkPath)),
                ).toString(),
            )
            server.handle(apkPath) { exchange ->
                downloadStarted.countDown()
                release.await(10, TimeUnit.SECONDS)
                exchange.sendResponseHeaders(500, -1)
            }

            withActivity { activity ->
                val subject = updaterFor(activity, repository(server, defaultRef = "staging"))
                subject.enabled = false
                subject.onLaunch()
                await { subject.state.initialized }
                subject.checkNow()
                await { subject.state.phase == UpdatePhase.AVAILABLE }
                subject.requestUpdate()
                assertTrue(downloadStarted.await(10, TimeUnit.SECONDS))

                subject.channel = AppUpdateChannel.STABLE
                subject.channel = AppUpdateChannel.RELEASE_CANDIDATES
                subject.later()
                release.countDown()
                await { subject.state.phase != UpdatePhase.DOWNLOADING }

                assertEquals(UpdatePhase.AVAILABLE, subject.state.phase)
                assertNotNull(subject.state.candidate)
                assertNotNull(subject.lastResult)
            }
        }
    }

    @Test
    fun aRateLimitedAutomaticCheckDoesNotRestoreTheRequiredPhaseOfAClearedBlock() {
        UpdateTestServer().use { server ->
            val started = CountDownLatch(1)
            val release = CountDownLatch(1)
            server.handle("/releases") { exchange ->
                started.countDown()
                release.await(10, TimeUnit.SECONDS)
                exchange.responseHeaders.set("x-ratelimit-remaining", "0")
                exchange.sendResponseHeaders(403, -1)
            }
            blockedStatus("""{"required":2,"installed":1,"reason":"newer"}""")
            withActivity { activity ->
                val subject = updaterFor(activity, repository(server, defaultRef = "staging"), autoCheckDelayMillis = 0L)
                subject.enabled = true
                subject.onLaunch()
                await { subject.state.initialized && subject.state.blocked != null }
                assertTrue(started.await(10, TimeUnit.SECONDS))
                assertEquals(UpdatePhase.REQUIRED, subject.state.phase)

                subject.checkNow()
                subject.later()
                File(context.filesDir, "status/update-blocked.json").delete()
                await { subject.state.blocked == null }
                release.countDown()
                subject.awaitWorkerForTest()
                shadowOf(Looper.getMainLooper()).idle()

                assertEquals(UpdatePhase.IDLE, subject.state.phase)
                assertFalse(subject.state.visible)
            }
        }
    }

    private fun channelSwitchDuringDownload(
        apkStatus: Int,
        endTransfer: (AppUpdater, CountDownLatch) -> Unit,
    ) {
        UpdateTestServer().use { server ->
            val downloadStarted = CountDownLatch(1)
            val release = CountDownLatch(1)
            val apkPath = "/rc/${CoreTestFixtures.APK_NAME}"
            val releasesJson = JSONArray().put(
                CoreTestFixtures.release(server.url("/rc/android-update.json"), server.url(apkPath)),
            ).toString()
            server.json("/rc/android-update.json", CoreTestFixtures.manifest(version = 3, prerelease = true).toString())
            server.json("/releases", releasesJson)
            server.json("/latest/android-update.json", CoreTestFixtures.manifest(version = 1).toString())
            server.handle(apkPath) { exchange ->
                downloadStarted.countDown()
                release.await(10, TimeUnit.SECONDS)
                if (apkStatus == 200) {
                    exchange.sendResponseHeaders(200, CoreTestFixtures.payload.size.toLong())
                    exchange.responseBody.use { it.write(CoreTestFixtures.payload) }
                } else {
                    exchange.sendResponseHeaders(apkStatus, -1)
                }
            }

            withActivity { activity ->
                val subject = updaterFor(activity, repository(server, defaultRef = "staging"))
                subject.enabled = false
                subject.onLaunch()
                await { subject.state.initialized }
                subject.checkNow()
                await { subject.state.phase == UpdatePhase.AVAILABLE }
                subject.requestUpdate()
                assertTrue(downloadStarted.await(10, TimeUnit.SECONDS))
                assertEquals(UpdatePhase.DOWNLOADING, subject.state.phase)

                subject.channel = AppUpdateChannel.STABLE
                assertEquals(UpdatePhase.DOWNLOADING, subject.state.phase)
                endTransfer(subject, release)

                assertEquals(AppUpdateChannel.STABLE, subject.state.channel)
                assertNull(subject.state.candidate)
                assertNull(subject.lastResult)

                subject.requestUpdate()
                await { subject.lastResult == UpdateCheckResult.UpToDate }
                assertEquals(1, server.requests.count { it == apkPath })
            }
        }
    }

    @Test
    fun disablingAutomaticChecksBeforeDeferralWindowCancelsPendingLaunchCheck() {
        UpdateTestServer().use { server ->
            server.json("/latest/android-update.json", CoreTestFixtures.manifest(version = 2).toString())
            withActivity { activity ->
                val deferred = updaterFor(activity, repository(server))
                deferred.enabled = true
                deferred.onLaunch()
                await { deferred.state.initialized }
                assertNull(deferred.lastResult)

                deferred.enabled = false
                shadowOf(Looper.getMainLooper()).idleFor(AppUpdater.AUTO_CHECK_DELAY_MILLIS, TimeUnit.MILLISECONDS)
                deferred.awaitWorkerForTest()
                shadowOf(Looper.getMainLooper()).idle()
                assertNull(deferred.lastResult)
            }
        }
    }

    @Test
    fun dismissedPostUpdateOrRequiredDialogDoesNotReopenWhenDeferredAutoCheckRuns() {
        UpdateTestServer().use { server ->
            server.json("/latest/android-update.json", CoreTestFixtures.manifest(version = 1).toString())
            installedVersion(2)
            UpdateStore(context).recordReplacement(2)
            withActivity { activity ->
                val deferred = updaterFor(activity, repository(server))
                deferred.enabled = true
                deferred.onLaunch()
                await { deferred.state.initialized && deferred.state.visible }
                assertEquals(UpdatePhase.UPDATED, deferred.state.phase)

                deferred.later()
                assertFalse(deferred.state.visible)

                // Even when the deferred automatic check later runs (or fails offline), the dismissed dialog stays closed.
                shadowOf(Looper.getMainLooper()).idleFor(AppUpdater.AUTO_CHECK_DELAY_MILLIS, TimeUnit.MILLISECONDS)
                await { deferred.lastResult != null }
                assertFalse(deferred.state.visible)
                assertEquals(UpdatePhase.UPDATED, deferred.state.phase)
            }
        }

        // Offline failure after dismissing post-update dialog must never pop an unsolicited ERROR dialog at t=60s.
        val offlineRepo = UpdateRepository(
            context,
            manifestUrl = "http://127.0.0.1:1/unreachable",
            releasesApiUrl = "http://127.0.0.1:1/releases",
            http = UpdateHttpClient(allowDebugLoopback = true),
            supportedAbis = listOf(CoreTestFixtures.ABI),
            defaultRef = "release",
            installedVersionCode = { 2 },
            installedSigner = { CoreTestFixtures.signer },
            archiveVerifier = { _, _, _ -> true },
        )
        UpdateStore(context).recordReplacement(2)
        withActivity { activity ->
            val deferred = updaterFor(activity, offlineRepo)
            deferred.enabled = true
            deferred.onLaunch()
            await { deferred.state.initialized && deferred.state.visible }
            deferred.later()
            assertFalse(deferred.state.visible)

            shadowOf(Looper.getMainLooper()).idleFor(AppUpdater.AUTO_CHECK_DELAY_MILLIS, TimeUnit.MILLISECONDS)
            await { deferred.lastResult != null }
            assertFalse(deferred.state.visible)
            assertEquals(UpdatePhase.UPDATED, deferred.state.phase)
        }
    }

    @Test
    fun switchingChannelPersistsAndClearsStaleResult() {
        UpdateTestServer().use { server ->
            server.json("/latest/android-update.json", CoreTestFixtures.manifest(version = 2).toString())
            server.json("/releases", "[]")
            withActivity { activity ->
                val subject = updaterFor(activity, repository(server, defaultRef = "release"))
                subject.enabled = false
                assertEquals(AppUpdateChannel.STABLE, subject.channel)
                subject.checkNow()
                await { subject.state.phase == UpdatePhase.AVAILABLE }
                assertNotNull(subject.state.candidate)
                assertNotNull(subject.lastResult)

                subject.channel = AppUpdateChannel.RELEASE_CANDIDATES
                assertEquals(AppUpdateChannel.RELEASE_CANDIDATES, UpdateStore(context, defaultRef = "release").channel)
                assertEquals(AppUpdateChannel.RELEASE_CANDIDATES, subject.state.channel)
                assertNull(subject.state.candidate)
                assertNull(subject.lastResult)
                assertFalse(subject.state.visible)
                assertEquals(UpdatePhase.IDLE, subject.state.phase)

                subject.checkNow()
                await { subject.lastResult == UpdateCheckResult.UpToDate }
                assertTrue(server.requests.contains("/releases"))
            }
        }
    }

    @Test
    fun stableUpgradeWithoutBroadcastSwitchesChannelToStableWhileSameVersionKeepsOptIn() {
        UpdateTestServer().use { server ->
            server.json("/latest/android-update.json", CoreTestFixtures.manifest(version = 2).toString())
            server.json("/releases", "[]")
            CoreTestFixtures.trackCheckout(context, "release")
            val store = UpdateStore(context, defaultRef = "staging")
            store.reconcileInstalledVersion(1, defaultRef = "staging")
            store.channel = AppUpdateChannel.RELEASE_CANDIDATES
            installedVersion(2)
            withActivity { activity ->
                val upgraded = updaterFor(activity, repository(server, defaultRef = "release"))
                upgraded.enabled = false
                upgraded.onLaunch()
                await { upgraded.state.initialized }
                assertEquals(AppUpdateChannel.STABLE, upgraded.channel)
                assertEquals(AppUpdateChannel.STABLE, upgraded.state.channel)
                assertEquals(AppUpdateChannel.STABLE, UpdateStore(context, defaultRef = "staging").channel)
                upgraded.channel = AppUpdateChannel.RELEASE_CANDIDATES
            }

            withActivity { activity ->
                val relaunched = updaterFor(activity, repository(server, defaultRef = "release"))
                relaunched.enabled = false
                relaunched.onLaunch()
                await { relaunched.state.initialized }
                assertEquals(AppUpdateChannel.RELEASE_CANDIDATES, relaunched.channel)
                assertEquals(AppUpdateChannel.RELEASE_CANDIDATES, relaunched.state.channel)
            }
        }
    }

    @Test
    fun channelSwitchDuringInFlightAutomaticCheckDropsStaleCandidateQuietly() {
        UpdateTestServer().use { server ->
            val firstStarted = CountDownLatch(1)
            val releaseFirst = CountDownLatch(1)
            val rcServed = CountDownLatch(1)
            val rcManifest = CoreTestFixtures.manifest(version = 3, prerelease = true).toString()
            val releasesJson = JSONArray().put(
                CoreTestFixtures.release(server.url("/rc/android-update.json"), server.url("/rc/${CoreTestFixtures.APK_NAME}")),
            ).toString()
            server.handle("/rc/android-update.json") { exchange ->
                val body = rcManifest.toByteArray(Charsets.UTF_8)
                exchange.sendResponseHeaders(200, body.size.toLong())
                exchange.responseBody.use { it.write(body) }
                rcServed.countDown()
            }
            server.json("/latest/android-update.json", CoreTestFixtures.manifest(version = 1).toString())
            server.handle("/releases") { exchange ->
                firstStarted.countDown()
                releaseFirst.await(10, TimeUnit.SECONDS)
                val body = releasesJson.toByteArray(Charsets.UTF_8)
                exchange.sendResponseHeaders(200, body.size.toLong())
                exchange.responseBody.use { it.write(body) }
            }

            withActivity { activity ->
                val subject = updaterFor(activity, repository(server, defaultRef = "staging"), autoCheckDelayMillis = 0L)
                subject.enabled = true
                subject.onLaunch()
                await { subject.state.initialized }
                assertTrue(firstStarted.await(10, TimeUnit.SECONDS))
                assertEquals(UpdatePhase.IDLE, subject.state.phase)

                subject.channel = AppUpdateChannel.STABLE
                releaseFirst.countDown()
                assertTrue(rcServed.await(10, TimeUnit.SECONDS))
                subject.awaitWorkerForTest()
                shadowOf(Looper.getMainLooper()).idle()
                assertEquals(AppUpdateChannel.STABLE, subject.state.channel)
                assertEquals(UpdatePhase.IDLE, subject.state.phase)
                assertNull(subject.state.candidate)
                assertNull(subject.lastResult)
                assertFalse(subject.state.visible)
            }
        }
    }

    @Test
    fun externalChannelPreferenceChangeClearsStaleCandidateAndResult() {
        UpdateTestServer().use { server ->
            val rcManifest = CoreTestFixtures.manifest(version = 3, prerelease = true).toString()
            val releasesJson = JSONArray().put(
                CoreTestFixtures.release(server.url("/rc/android-update.json"), server.url("/rc/${CoreTestFixtures.APK_NAME}")),
            ).toString()
            server.json("/releases", releasesJson)
            server.json("/rc/android-update.json", rcManifest)
            withActivity { activity ->
                val subject = updaterFor(activity, repository(server, defaultRef = "staging"))
                subject.enabled = false
                subject.onLaunch()
                await { subject.state.initialized }
                subject.checkNow()
                await { subject.state.phase == UpdatePhase.AVAILABLE }
                assertNotNull(subject.state.candidate)
                assertTrue(subject.state.visible)

                UpdateStore(context, defaultRef = "staging").channel = AppUpdateChannel.STABLE
                shadowOf(Looper.getMainLooper()).idle()
                assertEquals(AppUpdateChannel.STABLE, subject.state.channel)
                assertEquals(UpdatePhase.IDLE, subject.state.phase)
                assertNull(subject.state.candidate)
                assertNull(subject.lastResult)
                assertFalse(subject.state.visible)
            }
        }
    }

    @Test
    fun dismissedManualCheckAfterChannelSwitchClearsStaleCandidateAndStaysDismissedWhenBlocked() {
        UpdateTestServer().use { server ->
            val started = CountDownLatch(1)
            val release = CountDownLatch(1)
            val rcManifest = CoreTestFixtures.manifest(version = 3, prerelease = true).toString()
            val releasesJson = JSONArray().put(
                CoreTestFixtures.release(server.url("/rc/android-update.json"), server.url("/rc/${CoreTestFixtures.APK_NAME}")),
            ).toString()
            server.json("/rc/android-update.json", rcManifest)
            server.json("/releases", releasesJson)
            blockedStatus("""{"required":2,"installed":1,"reason":"newer"}""")

            withActivity { activity ->
                val subject = updaterFor(activity, repository(server, defaultRef = "staging"))
                subject.enabled = false
                subject.onLaunch()
                await { subject.state.initialized && subject.state.blocked != null }
                subject.checkNow()
                await { subject.state.phase == UpdatePhase.AVAILABLE }
                assertNotNull(subject.state.candidate)

                server.handle("/releases") { exchange ->
                    started.countDown()
                    release.await(10, TimeUnit.SECONDS)
                    val body = releasesJson.toByteArray(Charsets.UTF_8)
                    exchange.sendResponseHeaders(200, body.size.toLong())
                    exchange.responseBody.use { it.write(body) }
                }
                subject.checkNow()
                assertTrue(started.await(10, TimeUnit.SECONDS))
                assertEquals(UpdatePhase.CHECKING, subject.state.phase)

                subject.channel = AppUpdateChannel.STABLE
                assertNull(subject.state.candidate)
                assertNull(subject.lastResult)
                subject.later()
                assertFalse(subject.state.visible)

                release.countDown()
                subject.awaitWorkerForTest()
                shadowOf(Looper.getMainLooper()).idle()
                assertEquals(AppUpdateChannel.STABLE, subject.state.channel)
                assertEquals(UpdatePhase.REQUIRED, subject.state.phase)
                assertFalse(subject.state.visible)
                assertNull(subject.state.candidate)
                assertNull(subject.lastResult)
            }
        }
    }

    @Test
    fun manualCheckAfterChannelSwitchDuringAutomaticCheckRechecksNewChannel() {
        UpdateTestServer().use { server ->
            val started = CountDownLatch(1)
            val release = CountDownLatch(1)
            val rcManifest = CoreTestFixtures.manifest(version = 3, prerelease = true).toString()
            val releasesJson = JSONArray().put(
                CoreTestFixtures.release(server.url("/rc/android-update.json"), server.url("/rc/${CoreTestFixtures.APK_NAME}")),
            ).toString()
            server.json("/rc/android-update.json", rcManifest)
            server.json("/latest/android-update.json", CoreTestFixtures.manifest(version = 1).toString())
            server.handle("/releases") { exchange ->
                started.countDown()
                release.await(10, TimeUnit.SECONDS)
                val body = releasesJson.toByteArray(Charsets.UTF_8)
                exchange.sendResponseHeaders(200, body.size.toLong())
                exchange.responseBody.use { it.write(body) }
            }

            withActivity { activity ->
                val subject = updaterFor(activity, repository(server, defaultRef = "staging"), autoCheckDelayMillis = 0L)
                subject.enabled = true
                subject.onLaunch()
                await { subject.state.initialized }
                assertTrue(started.await(10, TimeUnit.SECONDS))

                subject.channel = AppUpdateChannel.STABLE
                subject.checkNow()
                assertEquals(UpdatePhase.CHECKING, subject.state.phase)
                release.countDown()
                await { subject.lastResult == UpdateCheckResult.UpToDate }
                assertEquals(UpdatePhase.UP_TO_DATE, subject.state.phase)
                assertNull(subject.state.candidate)
                assertTrue(server.requests.contains("/latest/android-update.json"))
            }
        }
    }

    private fun waitForWorker() {
        await { updater.state.initialized }
        shadowOf(Looper.getMainLooper()).idle()
    }

    private fun await(condition: () -> Boolean) {
        val deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(30)
        while (!condition() && System.nanoTime() < deadline) {
            shadowOf(Looper.getMainLooper()).idle()
            Thread.sleep(10)
        }
        shadowOf(Looper.getMainLooper()).idle()
        assertTrue("Timed out waiting for updater state", condition())
    }
}
