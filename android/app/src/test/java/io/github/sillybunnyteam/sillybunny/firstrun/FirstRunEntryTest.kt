package io.github.sillybunnyteam.sillybunny.firstrun

import android.Manifest
import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.Intent
import android.os.Looper
import android.provider.Settings
import androidx.activity.ComponentActivity
import androidx.activity.compose.LocalActivityResultRegistryOwner
import androidx.activity.result.ActivityResult
import androidx.activity.result.ActivityResultRegistry
import androidx.activity.result.ActivityResultRegistryOwner
import androidx.activity.result.contract.ActivityResultContract
import androidx.compose.foundation.layout.Box
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.State
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.core.app.ActivityOptionsCompat
import androidx.lifecycle.Lifecycle
import io.github.sillybunnyteam.sillybunny.server.SetupState
import io.github.sillybunnyteam.sillybunny.settings.FakeLocalNetwork
import io.github.sillybunnyteam.sillybunny.settings.LOCAL_NETWORK_PERMISSION
import io.github.sillybunnyteam.sillybunny.settings.LocalNetworkAccess
import io.github.sillybunnyteam.sillybunny.settings.LocalNetworkStatus
import java.io.File
import kotlinx.coroutines.Dispatchers
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

/** [FirstRunScreen] with a real controller: lifecycle, system back, the system requests and the callbacks. */
// Espresso 3.5.0, which Compose UI tests pull in, reflects InputManager.getInstance(); Robolectric's
// API 37 image no longer has it, so the Compose tests run on API 36. The controller tests use API 37.
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [36])
class FirstRunEntryTest {
    @get:Rule(order = 0)
    val temporary = TemporaryFolder()

    @get:Rule(order = 1)
    val compose = createAndroidComposeRule<ComponentActivity>()

    private lateinit var fixture: FirstRunFixture
    private val registry = FakeResultRegistry()
    private var installedCalls = 0
    private var repairCalls = 0
    private var shareCalls = 0
    private var leftoverCalls = 0

    @Before
    fun setUp() {
        fixture = FirstRunFixture(temporary.root)
    }

    private fun start(
        localNetwork: LocalNetworkAccess? = null,
        overlayOpen: State<Boolean> = mutableStateOf(false),
    ): FirstRunController {
        val dependencies = fixture.dependencies(Dispatchers.Main, localNetwork = localNetwork)
        lateinit var controller: FirstRunController
        compose.runOnUiThread { controller = FirstRun.controller(compose.activity, dependencies) }
        val owner = object : ActivityResultRegistryOwner {
            override val activityResultRegistry: ActivityResultRegistry = registry
        }
        compose.setContent {
            CompositionLocalProvider(LocalActivityResultRegistryOwner provides owner) {
                // The app composes one screen at a time: an open overlay replaces the first-run screen.
                if (overlayOpen.value) {
                    Box(Modifier.testTag("overlay"))
                } else {
                    FirstRunScreen(
                        controller = controller,
                        onInstalled = { installedCalls++ },
                        onRepair = { repairCalls++ },
                        onShareLogs = { shareCalls++ },
                        onLeftoverFolders = { leftoverCalls++ },
                    )
                }
            }
        }
        compose.waitForIdle()
        return controller
    }

    private fun tap(tag: String) {
        compose.onNodeWithTag(tag).performScrollTo().performClick()
        compose.waitForIdle()
    }

    private fun answer(result: Any?) {
        compose.runOnUiThread { registry.answer(result) }
        compose.waitForIdle()
    }

    private fun canAskAgain(value: Boolean) = shadowOf(compose.activity.packageManager)
        .setShouldShowRequestPermissionRationale(LOCAL_NETWORK_PERMISSION, value)

    private fun moveTo(state: Lifecycle.State) {
        compose.activityRule.scenario.moveToState(state)
        shadowOf(Looper.getMainLooper()).idle()
    }

    @Test
    fun visibilityFollowsTheActivityLifecycle() {
        val controller = start()
        assertTrue(controller.state.value.visible)
        moveTo(Lifecycle.State.CREATED)
        assertFalse(controller.state.value.visible)
        moveTo(Lifecycle.State.RESUMED)
        assertTrue(controller.state.value.visible)
    }

    @Test
    fun anInstallReadyWhileStoppedStartsOnTheNextStart() {
        fixture.notifications.required = false
        fixture.network = NetworkKind.METERED
        val controller = start()
        tap("firstrun_continue")
        compose.onNodeWithTag("firstrun_metered").assertExists()

        moveTo(Lifecycle.State.CREATED)
        compose.runOnUiThread { controller.continueOnMeteredNetwork() }
        shadowOf(Looper.getMainLooper()).idle()
        assertEquals(FirstRunStage.WaitingForForeground, controller.state.value.stage)
        assertTrue(fixture.host.jobs.isEmpty())

        moveTo(Lifecycle.State.RESUMED)
        compose.waitForIdle()
        assertTrue(controller.state.value.stage is FirstRunStage.Installing)
        assertEquals(1, fixture.host.jobs.size)
        compose.onNodeWithTag("firstrun_installing").assertExists()
    }

    @Test
    fun backDuringAnInstallLeavesTheAppWithoutCancelling() {
        fixture.notifications.required = false
        start()
        tap("firstrun_continue")
        compose.onNodeWithTag("firstrun_installing").assertExists()
        assertFalse(compose.activity.onBackPressedDispatcher.hasEnabledCallbacks())
        compose.runOnUiThread { compose.activity.onBackPressedDispatcher.onBackPressed() }
        shadowOf(Looper.getMainLooper()).idle()
        assertEquals(0, fixture.host.cancelCount)
        assertTrue(fixture.host.setup.value is SetupState.Running)
    }

    @Test
    fun backClosesTheLogViewFirst() {
        fixture.notifications.required = false
        fixture.network = NetworkKind.NONE
        val controller = start()
        tap("firstrun_continue")
        tap("firstrun_view_logs")
        compose.onNodeWithTag("firstrun_logs").assertExists()
        assertTrue(compose.activity.onBackPressedDispatcher.hasEnabledCallbacks())

        compose.runOnUiThread { compose.activity.onBackPressedDispatcher.onBackPressed() }
        compose.waitForIdle()
        compose.onNodeWithTag("firstrun_logs").assertDoesNotExist()
        compose.onNodeWithTag("firstrun_error_offline").assertExists()
        assertTrue(controller.state.value.stage is FirstRunStage.Failed)
        assertFalse(compose.activity.onBackPressedDispatcher.hasEnabledCallbacks())
    }

    @Test
    fun successIsReportedOnceTheActivityIsStarted() {
        fixture.notifications.required = false
        val controller = start()
        tap("firstrun_continue")
        val job = fixture.host.jobs.single()

        moveTo(Lifecycle.State.CREATED)
        fixture.writeInstalledCheckout()
        compose.runOnUiThread { fixture.host.setup.value = SetupState.Finished(job, 0, listOf("done")) }
        shadowOf(Looper.getMainLooper()).idle()
        assertEquals(FirstRunStage.Installed, controller.state.value.stage)
        assertEquals(0, installedCalls)

        moveTo(Lifecycle.State.RESUMED)
        compose.waitForIdle()
        assertEquals(1, installedCalls)
    }

    @Test
    fun continueAsksForNotificationsOnceAndNeverWaitsOnTheAnswer() {
        val controller = start()
        tap("firstrun_continue")
        assertEquals(listOf<Any?>(Manifest.permission.POST_NOTIFICATIONS), registry.inputs)
        assertEquals(FirstRunStage.Welcome, controller.state.value.stage)

        answer(false)
        assertEquals(NotificationStatus.DENIED, controller.state.value.notifications)
        assertTrue(controller.state.value.stage is FirstRunStage.Installing)
        assertEquals(1, registry.inputs.size)
    }

    @Test
    fun theAllowButtonShowsTheAnswerAndContinueDoesNotAskAgain() {
        val controller = start()
        tap("firstrun_notifications_allow")
        assertEquals(listOf<Any?>(Manifest.permission.POST_NOTIFICATIONS), registry.inputs)
        fixture.notifications.granted = true
        answer(true)
        compose.onNodeWithTag("firstrun_notifications_granted").assertExists()
        assertEquals(FirstRunStage.Welcome, controller.state.value.stage)

        tap("firstrun_continue")
        assertEquals(1, registry.inputs.size)
        assertTrue(controller.state.value.stage is FirstRunStage.Installing)
    }

    @Test
    fun theExemptionDialogIsTriedFirst() {
        start()
        tap("firstrun_battery_allow")
        val intent = registry.inputs.single() as Intent
        assertEquals(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, intent.action)
        assertEquals("package:${compose.activity.packageName}", intent.dataString)
        fixture.exempt = true
        answer(ActivityResult(Activity.RESULT_OK, null))
        compose.onNodeWithTag("firstrun_battery_exempt").assertExists()
    }

    @Test
    fun theSettingsListIsTheFallbackAndADeclineCountsAsASkip() {
        registry.unavailable = { (it as? Intent)?.action == Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS }
        start()
        tap("firstrun_battery_allow")
        assertEquals(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS, (registry.inputs.single() as Intent).action)
        answer(ActivityResult(Activity.RESULT_CANCELED, null))
        compose.onNodeWithTag("firstrun_battery_skipped").assertExists()
    }

    @Test
    fun noExemptionScreenCountsAsASkip() {
        registry.unavailable = { it is Intent }
        start()
        tap("firstrun_battery_allow")
        assertTrue(registry.inputs.isEmpty())
        compose.onNodeWithTag("firstrun_battery_skipped").assertExists()
        compose.onNodeWithTag("firstrun_continue").assertExists()
    }

    @Test
    fun belowApi37ThereIsNoLocalNetworkItem() {
        val controller = start()
        assertEquals(LocalNetworkStatus.NOT_REQUIRED, controller.state.value.localNetwork)
        compose.onNodeWithTag("firstrun_battery").assertExists()
        compose.onNodeWithTag("firstrun_local_network").assertDoesNotExist()
    }

    @Test
    fun theLocalNetworkItemAsksOnlyWhenTappedUntilTheSystemStops() {
        val access = FakeLocalNetwork()
        val controller = start(access)
        compose.onNodeWithTag("firstrun_local_network").assertExists()
        assertTrue("nothing is requested on its own", registry.inputs.isEmpty())

        tap("firstrun_local_network_allow")
        assertEquals(listOf<Any?>(LOCAL_NETWORK_PERMISSION), registry.inputs)
        canAskAgain(true)
        answer(false)
        assertEquals(LocalNetworkStatus.DENIED, controller.state.value.localNetwork)
        compose.onNodeWithTag("firstrun_local_network_denied").assertExists()

        tap("firstrun_local_network_allow")
        assertEquals(2, registry.inputs.size)
        canAskAgain(false)
        answer(false)
        assertEquals(LocalNetworkStatus.BLOCKED, controller.state.value.localNetwork)
        compose.onNodeWithTag("firstrun_local_network_blocked").assertExists()
        compose.onNodeWithTag("firstrun_local_network_allow").assertDoesNotExist()
        assertEquals(listOf(false to true, false to false), access.answers)
        assertEquals(FirstRunStage.Welcome, controller.state.value.stage)
    }

    @Test
    fun aGrantShowsOnTheLocalNetworkItem() {
        val controller = start(FakeLocalNetwork())
        tap("firstrun_local_network_allow")
        answer(true)
        assertEquals(LocalNetworkStatus.GRANTED, controller.state.value.localNetwork)
        compose.onNodeWithTag("firstrun_local_network_granted").assertExists()
        compose.onNodeWithTag("firstrun_local_network_allow").assertDoesNotExist()
    }

    @Test
    fun continueNeverAsksForLocalNetworkAccess() {
        fixture.notifications.required = false
        val access = FakeLocalNetwork()
        val controller = start(access)
        tap("firstrun_continue")
        assertTrue(registry.inputs.isEmpty())
        assertTrue(controller.state.value.stage is FirstRunStage.Installing)
        assertEquals(1, fixture.host.jobs.size)
        assertEquals(LocalNetworkStatus.NOT_ASKED, controller.state.value.localNetwork)
        assertTrue(access.answers.isEmpty())
    }

    @Test
    fun repairLeftoversAndShareReachTheCaller() {
        fixture.writePartialCheckout()
        File(fixture.filesDir, "SillyBunny.broken-20261020T000000Z").mkdirs()
        start()
        compose.onNodeWithTag("firstrun_error_interrupted").assertExists()
        tap("firstrun_repair")
        tap("firstrun_leftover_folders")
        tap("firstrun_share_logs")
        assertEquals(1, repairCalls)
        assertEquals(1, leftoverCalls)
        assertEquals(1, shareCalls)
        assertEquals(0, installedCalls)
    }

    @Test
    fun theLeftoverFoldersButtonGoesWhenTheOverlayDeletedTheLastFolder() {
        fixture.writePartialCheckout()
        val leftover = File(fixture.filesDir, "SillyBunny.broken-20261020T000000Z").apply { mkdirs() }
        val overlayOpen = mutableStateOf(false)
        start(overlayOpen = overlayOpen)
        compose.onNodeWithTag("firstrun_leftover_folders").assertExists()

        compose.runOnUiThread { overlayOpen.value = true }
        compose.waitForIdle()
        compose.onNodeWithTag("overlay").assertExists()
        leftover.deleteRecursively()
        compose.runOnUiThread { overlayOpen.value = false }
        compose.waitForIdle()
        shadowOf(Looper.getMainLooper()).idle()

        compose.onNodeWithTag("firstrun_leftover_folders").assertDoesNotExist()
    }

    /** Records launches instead of starting anything; [answer] delivers the oldest pending result. */
    private class FakeResultRegistry : ActivityResultRegistry() {
        val inputs = mutableListOf<Any?>()
        private val pending = mutableListOf<Int>()
        var unavailable: (Any?) -> Boolean = { false }

        override fun <I, O> onLaunch(
            requestCode: Int,
            contract: ActivityResultContract<I, O>,
            input: I,
            options: ActivityOptionsCompat?,
        ) {
            if (unavailable(input)) throw ActivityNotFoundException()
            inputs += input
            pending += requestCode
        }

        fun answer(result: Any?) {
            dispatchResult(pending.removeAt(0), result)
        }
    }
}
