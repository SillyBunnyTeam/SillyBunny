package io.github.sillybunnyteam.sillybunny.app

import android.accessibilityservice.AccessibilityServiceInfo
import android.content.Context
import android.os.Looper
import android.view.KeyEvent
import android.view.KeyboardShortcutGroup
import android.view.View
import android.view.accessibility.AccessibilityManager
import android.webkit.WebChromeClient
import android.webkit.WebView
import androidx.compose.runtime.remember
import androidx.compose.runtime.snapshots.Snapshot
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.click
import androidx.compose.ui.test.hasTestTag
import androidx.compose.ui.test.junit4.v2.createEmptyComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTouchInput
import androidx.core.graphics.Insets
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.findViewTreeViewModelStoreOwner
import androidx.test.core.app.ActivityScenario
import androidx.test.core.app.ApplicationProvider
import io.github.sillybunnyteam.sillybunny.MainActivity
import io.github.sillybunnyteam.sillybunny.R
import io.github.sillybunnyteam.sillybunny.app.AppFixture.Companion.SESSION
import io.github.sillybunnyteam.sillybunny.server.ServerState
import io.github.sillybunnyteam.sillybunny.settings.AppSettings
import io.github.sillybunnyteam.sillybunny.settings.SettingsTags
import io.github.sillybunnyteam.sillybunny.update.UpdateStore
import io.github.sillybunnyteam.sillybunny.web.EventLog
import io.github.sillybunnyteam.sillybunny.web.FakeWebShellPlatform
import io.github.sillybunnyteam.sillybunny.web.HostHeaderColors
import io.github.sillybunnyteam.sillybunny.web.HostThemeBar
import io.github.sillybunnyteam.sillybunny.web.RecordingChooser
import io.github.sillybunnyteam.sillybunny.web.RecordingDownloads
import io.github.sillybunnyteam.sillybunny.web.WebAddress
import io.github.sillybunnyteam.sillybunny.web.WebScreenContent
import io.github.sillybunnyteam.sillybunny.web.WebScreenTags
import io.github.sillybunnyteam.sillybunny.web.WebShell
import io.github.sillybunnyteam.sillybunny.web.WebShellHolder
import io.github.sillybunnyteam.sillybunny.web.retainedWebShell
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.shadows.ShadowToast
import org.robolectric.util.ReflectionHelpers

/**
 * The title bar that the user can hide (Settings > Device): with it hidden the web content takes the window below
 * the status bar, and a swipe down from the top shows the bar over the page for a moment. Full screen hides the
 * system bars as well. The clock is the Compose test clock, so the 4 second timeout runs in virtual time.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [36])
class HiddenTitleBarTest {
    @get:Rule
    val temporary = TemporaryFolder()

    @get:Rule
    val compose = createEmptyComposeRule()

    private val context: Context = ApplicationProvider.getApplicationContext()
    private val log = EventLog()
    private val platform = FakeWebShellPlatform(log)
    private lateinit var fixture: AppFixture
    private var scenario: ActivityScenario<MainActivity>? = null

    @Before
    fun setUp() {
        UpdateStore(context).enabled = false
        AppSettings(context).showTitleBar = true
        AppSettings(context).fullScreen = false
        fixture = AppFixture(temporary.newFolder("app"))
        fixture.webContent = { session, modifier ->
            val view = LocalView.current
            val shell = remember(view) {
                retainedWebShell(checkNotNull(view.findViewTreeViewModelStoreOwner()), view.context)
            }
            WebScreenContent(shell, session, WebAddress(LABEL), RecordingChooser(log), RecordingDownloads(log), modifier)
        }
        AppComponents.replaceForTest(fixture.components)
    }

    @After
    fun tearDown() {
        scenario?.close()
        AppComponents.replaceForTest(null)
        AppSettings(context).showTitleBar = true
        AppSettings(context).fullScreen = false
        val accessibility = shadowOf(context.getSystemService(AccessibilityManager::class.java))
        accessibility.setTouchExplorationEnabled(false)
        accessibility.setEnabled(false)
        accessibility.setEnabledAccessibilityServiceList(emptyList())
    }

    /** The web route over a [STATUS_BAR_PX] high status bar, with the page loaded. */
    private fun showWeb(titleBar: Boolean, fullScreen: Boolean = false) {
        AppSettings(context).showTitleBar = titleBar
        AppSettings(context).fullScreen = fullScreen
        fixture.writeInstalledCheckout()
        fixture.host.state.value = ServerState.Starting(attempt = 1)
        scenario = ActivityScenario.launch(MainActivity::class.java)
        checkNotNull(scenario).onActivity { activity ->
            val factory = WebShellHolder.factory { WebShell(activity.applicationContext, platform) }
            ViewModelProvider(activity, factory)[WebShellHolder.KEY, WebShellHolder::class.java].shell()
        }
        fixture.host.state.value = ServerState.Running(SESSION, originChanged = false)
        shadowOf(Looper.getMainLooper()).idle()
        compose.waitForIdle()
        platform.cookies.last().done(true)
        compose.waitForIdle()
        setStatusBar(STATUS_BAR_PX, visible = !fullScreen)
    }

    /** What the system dispatches: a hidden status bar takes no room, and its height stays known. */
    private fun setStatusBar(heightPx: Int, visible: Boolean = true) {
        checkNotNull(scenario).onActivity { activity ->
            val type = WindowInsetsCompat.Type.statusBars()
            val bar = Insets.of(0, heightPx, 0, 0)
            val insets = WindowInsetsCompat.Builder()
                .setInsets(type, if (visible) bar else Insets.NONE)
                .setInsetsIgnoringVisibility(type, bar)
                .setVisible(type, visible)
                .build()
                .toWindowInsets()!!
            activity.window.decorView.dispatchApplyWindowInsets(insets)
        }
        compose.waitForIdle()
    }

    /** Asserts that the status and navigation bars are requested together and returns whether both are shown. */
    private fun systemBarsRequested(): Boolean {
        val bars = WindowInsetsCompat.Type.statusBars() or WindowInsetsCompat.Type.navigationBars()
        var requested = 0
        checkNotNull(scenario).onActivity { activity ->
            requested = ReflectionHelpers.callInstanceMethod(activity.window.decorView.windowInsetsController, "getRequestedVisibleTypes")
        }
        assertTrue("both bars are shown or hidden together", requested and bars == bars || requested and bars == 0)
        return requested and bars == bars
    }

    private fun bars() = compose.onAllNodes(hasTestTag(AppTags.BAR)).fetchSemanticsNodes()

    private fun barShown() = bars().isNotEmpty()

    private fun contentBounds() = compose.onNodeWithTag(WebScreenTags.CONTENT).fetchSemanticsNode().boundsInRoot

    /** From here the clock moves only when the test says so, so that the timeout is exact. */
    private fun manualClock() {
        compose.mainClock.autoAdvance = false
    }

    /** With the clock stopped, the test must also apply the state that the touch handlers wrote. */
    private fun advance(millis: Long) {
        Snapshot.sendApplyNotifications()
        compose.mainClock.advanceTimeBy(millis)
    }

    private fun swipeDownFromTheTop(startY: Float = STATUS_BAR_PX + 6f, travel: Float = 60f) {
        compose.onNodeWithTag(AppTags.WEB).performTouchInput {
            down(Offset(width / 2f, startY))
            moveBy(Offset(0f, travel / 2), delayMillis = 60)
            moveBy(Offset(0f, travel / 2), delayMillis = 60)
            up()
        }
        advance(400)
    }

    private fun reveal() {
        swipeDownFromTheTop()
        assertTrue("the swipe shows the bar", barShown())
    }

    @Test
    fun withTheBarOnItIsDockedAboveTheContentAsBefore() {
        showWeb(titleBar = true)
        val bar = compose.onNodeWithTag(AppTags.BAR).fetchSemanticsNode().boundsInRoot
        assertEquals(0f, bar.top, 0.5f)
        assertEquals(bar.bottom, contentBounds().top, 0.5f)
        assertTrue("the bar holds the status bar inset", bar.height > STATUS_BAR_PX)
    }

    @Test
    fun withTheBarOffThereIsNoBarAndTheContentKeepsTheStatusBarInset() {
        showWeb(titleBar = false)
        assertTrue(!barShown())
        val content = contentBounds()
        assertEquals("the content starts below the status bar", STATUS_BAR_PX.toFloat(), content.top, 0.5f)
        val window = compose.onNodeWithTag(AppTags.WEB).fetchSemanticsNode().boundsInRoot
        assertEquals(window.bottom, content.bottom, 0.5f)
    }

    @Test
    fun theSwitchTakesEffectWithoutARestart() {
        showWeb(titleBar = true)
        assertTrue(barShown())
        AppSettings(context).showTitleBar = false
        compose.waitForIdle()
        assertTrue(!barShown())
        assertEquals(STATUS_BAR_PX.toFloat(), contentBounds().top, 0.5f)
        AppSettings(context).showTitleBar = true
        compose.waitForIdle()
        assertTrue(barShown())
    }

    @Test
    fun aSwipeDownFromTheTopStripShowsTheBarOverTheContentWithoutMovingIt() {
        showWeb(titleBar = false)
        manualClock()
        val before = contentBounds()
        reveal()
        assertEquals("the page is not resized or moved", before, contentBounds())
        val bar = compose.onNodeWithTag(AppTags.BAR).fetchSemanticsNode().boundsInRoot
        assertEquals("the bar covers the top of the page", 0f, bar.top, 0.5f)
        assertTrue(bar.bottom > before.top)
    }

    @Test
    fun theRevealedBarHasTheContentActionsAndLabelsOfTheDockedBar() {
        showWeb(titleBar = false)
        manualClock()
        reveal()
        compose.onNodeWithTag(AppTags.BAR_LOGO).assertIsDisplayed()
        compose.onNodeWithTag(AppTags.OPEN_IN_BROWSER).assertIsDisplayed()
        compose.onNodeWithTag(AppTags.OPEN_SETTINGS).assertIsDisplayed()
        compose.onNodeWithContentDescription(context.getString(R.string.app_open_in_browser)).assertExists()
        compose.onNodeWithContentDescription(context.getString(R.string.app_open_settings)).assertExists()
    }

    @Test
    fun noSwipeFromTheStatusBarOrFromBelowTheStripShowsTheBar() {
        showWeb(titleBar = false)
        manualClock()
        swipeDownFromTheTop(startY = STATUS_BAR_PX - 10f)
        assertTrue("a drag from the status bar is the notification shade's", !barShown())
        swipeDownFromTheTop(startY = STATUS_BAR_PX + 80f)
        assertTrue("a drag from below the strip scrolls the page", !barShown())
        swipeDownFromTheTop(travel = 20f)
        assertTrue("a short drag is not the gesture", !barShown())
    }

    @Test
    fun aTapInTheStripShowsNothing() {
        showWeb(titleBar = false)
        manualClock()
        compose.onNodeWithTag(AppTags.WEB).performTouchInput { click(Offset(width / 2f, STATUS_BAR_PX + 6f)) }
        advance(400)
        assertTrue(!barShown())
    }

    @Test
    fun theBarHidesFourSecondsAfterItsLastTouch() {
        showWeb(titleBar = false)
        manualClock()
        reveal()
        advance(3_500)
        assertTrue("still shown before the timeout", barShown())
        advance(1_000)
        assertTrue("hidden after it", !barShown())
    }

    @Test
    fun aTouchOnTheBarStartsTheFourSecondsAgain() {
        showWeb(titleBar = false)
        manualClock()
        reveal()
        advance(3_000)
        compose.onNodeWithTag(AppTags.BAR).performTouchInput { click(Offset(width / 2f, height - 4f)) }
        advance(3_000)
        assertTrue("six seconds after the reveal, but three after the touch", barShown())
        advance(2_000)
        assertTrue(!barShown())
    }

    @Test
    fun theBarDoesNotHideWhileItIsPressed() {
        showWeb(titleBar = false)
        manualClock()
        reveal()
        compose.onNodeWithTag(AppTags.BAR).performTouchInput { down(Offset(width / 2f, height - 4f)) }
        advance(10_000)
        assertTrue("a finger on the bar keeps it", barShown())
        compose.onNodeWithTag(AppTags.BAR).performTouchInput { up() }
        advance(3_500)
        assertTrue(barShown())
        advance(1_000)
        assertTrue(!barShown())
    }

    @Test
    fun theNextTouchOnTheContentBelowHidesTheBar() {
        showWeb(titleBar = false)
        manualClock()
        reveal()
        compose.onNodeWithTag(WebScreenTags.CONTENT).performTouchInput { click(Offset(width / 2f, height / 2f)) }
        advance(400)
        assertTrue(!barShown())
    }

    @Test
    fun openInBrowserRunsAndThenHidesTheBar() {
        showWeb(titleBar = false)
        manualClock()
        reveal()
        compose.onNodeWithTag(AppTags.OPEN_IN_BROWSER).performClick()
        advance(400)
        assertEquals(
            "the action ran: with no browser the app says so",
            context.getString(R.string.web_no_browser),
            ShadowToast.getTextOfLatestToast(),
        )
        assertTrue(!barShown())
    }

    @Test
    fun settingsOpensFromTheRevealedBar() {
        showWeb(titleBar = false)
        manualClock()
        reveal()
        compose.onNodeWithTag(AppTags.OPEN_SETTINGS).performClick()
        advance(400)
        compose.onNodeWithTag(SettingsTags.MAIN).assertExists()
        assertTrue(!barShown())
    }

    @Test
    fun theBarIsHiddenAgainAfterARecreation() {
        showWeb(titleBar = false)
        manualClock()
        reveal()
        compose.mainClock.autoAdvance = true
        checkNotNull(scenario).recreate()
        compose.waitForIdle()
        assertTrue(!barShown())
    }

    @Test
    fun webFullscreenKeepsTheBarAwayInBothModesAndTheGestureDoesNothing() {
        showWeb(titleBar = true)
        enterFullscreen()
        assertTrue("fullscreen hides the docked bar", !barShown())

        AppSettings(context).showTitleBar = false
        compose.waitForIdle()
        manualClock()
        swipeDownFromTheTop(startY = 6f)
        assertTrue("the gesture does nothing in fullscreen", !barShown())
    }

    @Test
    fun aBarRevealedBeforeFullscreenDoesNotReturnAfterIt() {
        showWeb(titleBar = false)
        manualClock()
        reveal()
        enterFullscreen()
        advance(400)
        assertTrue(!barShown())
        checkNotNull(scenario).onActivity { platform.views.single().chrome.onHideCustomView() }
        advance(400)
        assertTrue(!barShown())
    }

    @Test
    fun fullScreenHidesTheSystemBarsAndTheTitleBarAndFillsTheWindow() {
        showWeb(titleBar = true, fullScreen = true)
        assertTrue(!barShown())
        assertTrue(!systemBarsRequested())
        val window = compose.onNodeWithTag(AppTags.WEB).fetchSemanticsNode().boundsInRoot
        assertEquals("the page takes the whole window", window, contentBounds())
    }

    @Test
    fun fullScreenTakesEffectWithoutARestartAndGivesTheTitleBarItsOwnSettingBack() {
        showWeb(titleBar = true)
        assertTrue(systemBarsRequested())
        AppSettings(context).fullScreen = true
        compose.waitForIdle()
        assertTrue(!barShown())
        assertTrue(!systemBarsRequested())
        AppSettings(context).fullScreen = false
        compose.waitForIdle()
        assertTrue("the title bar was on before", barShown())
        assertTrue(systemBarsRequested())
    }

    @Test
    fun inFullScreenASwipeFromTheVeryEdgeShowsTheTitleBarBelowTheRoomOfTheStatusBar() {
        showWeb(titleBar = true, fullScreen = true)
        manualClock()
        val before = contentBounds()
        swipeDownFromTheTop(startY = 0f)
        assertTrue(barShown())
        assertEquals("the page is not resized or moved", before, contentBounds())
        val logo = compose.onNodeWithTag(AppTags.BAR_LOGO).fetchSemanticsNode().boundsInRoot
        assertTrue("the system draws its status bar over the first $STATUS_BAR_PX px", logo.top >= STATUS_BAR_PX)
        advance(REVEALED_BAR_TIMEOUT_MILLIS + 400)
        assertTrue(!barShown())
    }

    @Test
    fun aVideoThatLeavesFullscreenDoesNotEndFullScreen() {
        showWeb(titleBar = true, fullScreen = true)
        enterFullscreen()
        compose.onNodeWithTag(WebScreenTags.FULLSCREEN).assertExists()
        assertTrue(!systemBarsRequested())
        checkNotNull(scenario).onActivity { platform.views.single().chrome.onHideCustomView() }
        compose.waitForIdle()
        compose.onNodeWithTag(WebScreenTags.FULLSCREEN).assertDoesNotExist()
        assertTrue(!systemBarsRequested())
        assertTrue(!barShown())
    }

    @Test
    fun aVideoHidesTheSystemBarsOnlyWhileItIsFullscreen() {
        showWeb(titleBar = true)
        enterFullscreen()
        assertTrue(!systemBarsRequested())
        checkNotNull(scenario).onActivity { platform.views.single().chrome.onHideCustomView() }
        compose.waitForIdle()
        assertTrue(systemBarsRequested())
    }

    @Test
    fun theAppsOwnSettingsShowTheSystemBarsAndTheWebRouteHidesThemAgain() {
        showWeb(titleBar = true, fullScreen = true)
        manualClock()
        swipeDownFromTheTop(startY = 0f)
        compose.onNodeWithTag(AppTags.OPEN_SETTINGS).performClick()
        advance(400)
        compose.onNodeWithTag(SettingsTags.MAIN).assertExists()
        assertTrue(systemBarsRequested())
        checkNotNull(scenario).onActivity { it.onBackPressedDispatcher.onBackPressed() }
        advance(400)
        compose.onNodeWithTag(AppTags.WEB).assertExists()
        assertTrue(!systemBarsRequested())
    }

    @Test
    fun inFullScreenAnAssistiveServiceStillGetsTheDockedBar() {
        shadowOf(context.getSystemService(AccessibilityManager::class.java)).setTouchExplorationEnabled(true)
        showWeb(titleBar = false, fullScreen = true)
        val bar = compose.onNodeWithTag(AppTags.BAR).fetchSemanticsNode().boundsInRoot
        assertEquals("the page starts below the bar, so the bar is docked", bar.bottom, contentBounds().top, 0.5f)
        assertTrue(!systemBarsRequested())
    }

    @Test
    fun f11TurnsFullScreenOnAndOffOnceForEachPress() {
        showWeb(titleBar = true)
        assertTrue(press(KeyEvent.KEYCODE_F11))
        assertTrue(!systemBarsRequested())
        assertTrue(!barShown())
        assertTrue("a held key repeats", press(KeyEvent.KEYCODE_F11, repeat = 1))
        assertTrue(!systemBarsRequested())
        assertTrue(press(KeyEvent.KEYCODE_F11))
        assertTrue(systemBarsRequested())
        assertTrue(barShown())
        assertTrue(!AppSettings(context).fullScreen)
    }

    @Test
    fun ctrlCommaOpensSettingsWhileTheTitleBarIsHidden() {
        showWeb(titleBar = false)
        assertTrue("a comma is text for the page", !press(KeyEvent.KEYCODE_COMMA))
        assertTrue(!press(KeyEvent.KEYCODE_COMMA, KeyEvent.META_CTRL_ON or KeyEvent.META_SHIFT_ON))
        compose.onNodeWithTag(SettingsTags.MAIN).assertDoesNotExist()
        assertTrue(press(KeyEvent.KEYCODE_COMMA, KeyEvent.META_CTRL_ON))
        compose.onNodeWithTag(SettingsTags.MAIN).assertExists()

        assertTrue("Settings leaves the keys alone", !press(KeyEvent.KEYCODE_F11))
        assertTrue(!AppSettings(context).fullScreen)
        assertEquals("and does not list them", emptyList<String>(), listedShortcuts())
    }

    @Test
    fun theSystemsListOfShortcutsNamesTheKeysOfTheWebRoute() {
        showWeb(titleBar = true)
        assertEquals(
            listOf(context.getString(R.string.settings_full_screen), context.getString(R.string.app_open_settings)),
            listedShortcuts(),
        )
    }

    @Test
    fun aVideoKeepsTheKeysWhileItIsFullscreen() {
        showWeb(titleBar = true)
        enterFullscreen()
        assertTrue(!press(KeyEvent.KEYCODE_F11))
        assertTrue(!AppSettings(context).fullScreen)
        checkNotNull(scenario).onActivity { platform.views.single().chrome.onHideCustomView() }
        compose.waitForIdle()
        assertTrue(press(KeyEvent.KEYCODE_F11))
        assertTrue(AppSettings(context).fullScreen)
    }

    @Test
    fun f11WithFunctionModifierTogglesFullScreenAndConsumesKeyUp() {
        showWeb(titleBar = true)
        assertTrue("Shift+F11 is ignored", !press(KeyEvent.KEYCODE_F11, KeyEvent.META_SHIFT_ON))
        assertTrue(!AppSettings(context).fullScreen)
        assertTrue("Fn+F11 toggles full screen", press(KeyEvent.KEYCODE_F11, KeyEvent.META_FUNCTION_ON))
        assertTrue(AppSettings(context).fullScreen)
        assertTrue("key up is consumed without toggling back", press(KeyEvent.KEYCODE_F11, KeyEvent.META_FUNCTION_ON, action = KeyEvent.ACTION_UP))
        assertTrue(AppSettings(context).fullScreen)
    }

    @Test
    fun f11HidesARevealedTitleBarAtOnce() {
        showWeb(titleBar = false)
        manualClock()
        reveal()
        assertTrue(barShown())
        assertTrue(press(KeyEvent.KEYCODE_F11))
        advance(400)
        assertTrue(AppSettings(context).fullScreen)
        assertTrue(!barShown())
    }

    @Test
    fun fullScreenRehidesSystemBarsAfterImeCloseAndResume() {
        showWeb(titleBar = true, fullScreen = true)
        assertTrue(!systemBarsRequested())

        // Drain the show() traversal first so ViewRootImpl does not overwrite the synthetic IME insets below.
        checkNotNull(scenario).onActivity { activity ->
            WindowCompat.getInsetsController(activity.window, activity.window.decorView)
                .show(WindowInsetsCompat.Type.systemBars())
        }
        compose.waitForIdle()
        checkNotNull(scenario).onActivity { activity ->
            val ime = WindowInsetsCompat.Type.ime()
            val shown = WindowInsetsCompat.Builder()
                .setInsets(ime, Insets.of(0, 0, 0, 300))
                .setVisible(ime, true)
                .build()
                .toWindowInsets()!!
            activity.window.decorView.dispatchApplyWindowInsets(shown)
        }
        compose.waitForIdle()
        assertTrue("bars stay alone while the keyboard is open", systemBarsRequested())

        checkNotNull(scenario).onActivity { activity ->
            val ime = WindowInsetsCompat.Type.ime()
            val hidden = WindowInsetsCompat.Builder()
                .setInsets(ime, Insets.NONE)
                .setVisible(ime, false)
                .build()
                .toWindowInsets()!!
            activity.window.decorView.dispatchApplyWindowInsets(hidden)
        }
        compose.waitForIdle()
        assertTrue("closing the keyboard hides the system bars again", !systemBarsRequested())

        checkNotNull(scenario).onActivity { activity ->
            WindowCompat.getInsetsController(activity.window, activity.window.decorView)
                .show(WindowInsetsCompat.Type.systemBars())
        }
        checkNotNull(scenario).moveToState(Lifecycle.State.STARTED)
        checkNotNull(scenario).moveToState(Lifecycle.State.RESUMED)
        compose.waitForIdle()
        assertTrue("resuming the activity hides the system bars again", !systemBarsRequested())
    }

    @Test
    fun fullScreenRehidesSystemBarsWhenWindowFocusReturns() {
        showWeb(titleBar = true, fullScreen = true)
        assertTrue(!systemBarsRequested())

        // Compose's LocalWindowInfo listens to ViewTreeObserver rather than View.dispatchWindowFocusChanged.
        checkNotNull(scenario).onActivity { activity ->
            ReflectionHelpers.callInstanceMethod<Unit>(
                activity.window.decorView.viewTreeObserver,
                "dispatchOnWindowFocusChange",
                ReflectionHelpers.ClassParameter.from(Boolean::class.javaPrimitiveType, false),
            )
            WindowCompat.getInsetsController(activity.window, activity.window.decorView)
                .show(WindowInsetsCompat.Type.systemBars())
        }
        compose.waitForIdle()
        assertTrue("bars stay shown while another window holds focus", systemBarsRequested())
        checkNotNull(scenario).onActivity { activity ->
            ReflectionHelpers.callInstanceMethod<Unit>(
                activity.window.decorView.viewTreeObserver,
                "dispatchOnWindowFocusChange",
                ReflectionHelpers.ClassParameter.from(Boolean::class.javaPrimitiveType, true),
            )
        }
        compose.waitForIdle()
        assertTrue("regaining window focus hides the system bars again", !systemBarsRequested())
    }

    @Test
    fun fullScreenStaysHiddenAcrossActivityRecreation() {
        showWeb(titleBar = true, fullScreen = true)
        assertTrue(!systemBarsRequested())
        var outgoingController: Any? = null
        checkNotNull(scenario).onActivity { activity ->
            outgoingController = activity.window.decorView.windowInsetsController
        }
        checkNotNull(scenario).recreate()
        compose.waitForIdle()
        val bars = WindowInsetsCompat.Type.statusBars() or WindowInsetsCompat.Type.navigationBars()
        val outgoingRequested: Int = ReflectionHelpers.callInstanceMethod(outgoingController, "getRequestedVisibleTypes")
        assertEquals("recreation does not flash the system bars during disposal", 0, outgoingRequested and bars)
        assertTrue(AppSettings(context).fullScreen)
        assertTrue(!systemBarsRequested())
        assertTrue(!barShown())
    }

    @Test
    fun touchExplorationKeepsTheBarDockedWhateverTheSettingIs() {
        val accessibility = shadowOf(context.getSystemService(AccessibilityManager::class.java))
        showWeb(titleBar = false)
        assertTrue(!barShown())
        accessibility.setTouchExplorationEnabled(true)
        compose.waitForIdle()
        assertTrue("with TalkBack on the bar is docked", barShown())
        accessibility.setTouchExplorationEnabled(false)
        compose.waitForIdle()
        assertTrue(!barShown())
    }

    @Test
    fun aServiceThatActsForTheUserDocksTheBarAndOneThatOnlyReadsTheWindowDoesNot() {
        val accessibility = shadowOf(context.getSystemService(AccessibilityManager::class.java))
        showWeb(titleBar = false)
        accessibility.setEnabledAccessibilityServiceList(listOf(service(RETRIEVE)))
        accessibility.setEnabled(true)
        compose.waitForIdle()
        assertTrue("an autofill helper that only reads the window leaves the bar hidden", !barShown())
        accessibility.setEnabled(false)
        accessibility.setEnabledAccessibilityServiceList(listOf(service(RETRIEVE or KEY_EVENTS)))
        accessibility.setEnabled(true)
        compose.waitForIdle()
        assertTrue("a switch service docks the bar", barShown())
        accessibility.setEnabled(false)
        compose.waitForIdle()
        assertTrue(!barShown())
    }

    @Test
    fun statusBarIconsFollowTheBarWhileItIsUnderTheStatusBarAndTheWebThemeOtherwise() {
        showWeb(titleBar = true)
        checkNotNull(scenario).onActivity { activity ->
            val factory = WebShellHolder.factory { WebShell(activity.applicationContext, platform) }
            ViewModelProvider(activity, factory)[WebShellHolder.KEY, WebShellHolder::class.java].shell()
                .hostThemeBar = HostThemeBar(isDark = false, backgroundArgb = 0xFFFAFAFA.toInt())
        }
        compose.waitForIdle()
        assertEquals("the dark docked bar gets light icons; the navigation bar follows the light web theme", listOf(false, true), lightIcons())
        AppSettings(context).showTitleBar = false
        compose.waitForIdle()
        assertEquals("with the bar hidden both follow the light web theme", listOf(true, true), lightIcons())
        manualClock()
        reveal()
        assertEquals("the revealed bar lies under the status bar again", listOf(false, true), lightIcons())
        advance(REVEALED_BAR_TIMEOUT_MILLIS + 400)
        assertEquals(listOf(true, true), lightIcons())
    }

    @Test
    fun theBarTakesTheWebHeaderColoursAndTheStatusBarIconsFollowThem() {
        showWeb(titleBar = true)
        setThemeBar(
            HostThemeBar(
                isDark = false,
                backgroundArgb = 0xFFFAFAFA.toInt(),
                header = HostHeaderColors(backgroundArgb = 0xFFFFFFFF.toInt(), foregroundArgb = 0xFF1E1E1E.toInt()),
            ),
        )
        // The status bar icons read the bar's colour from the same place the bar paints it from.
        assertEquals("a light bar under the status bar gets dark icons", listOf(true, true), lightIcons())
        setThemeBar(
            HostThemeBar(
                isDark = true,
                backgroundArgb = 0xFF1E1E1E.toInt(),
                header = HostHeaderColors(backgroundArgb = 0xFF2E2E32.toInt(), foregroundArgb = 0xFFFFFFFF.toInt()),
            ),
        )
        assertEquals(listOf(false, false), lightIcons())
    }

    @Test
    fun theWebHeaderColoursGiveTheBarItsBackgroundTextAndLibadwaitaShade() {
        val light = HostHeaderColors(backgroundArgb = 0xFFFFFFFF.toInt(), foregroundArgb = 0xFF1E1E1E.toInt()).toTitleBarColors()
        assertEquals(TitleBarColors(Color.White, Color(0xFF1E1E1E), Color(0f, 0f, 6f / 255f, 0.12f)), light)
        val dark = HostHeaderColors(backgroundArgb = 0xFF2E2E32.toInt(), foregroundArgb = 0xFFFFFFFF.toInt()).toTitleBarColors()
        assertEquals(Color(0f, 0f, 6f / 255f, 0.36f), dark.shade)
    }

    /** Sends a key to the activity as the system does. Returns whether it was taken: the page of these tests takes none. */
    private fun press(keyCode: Int, modifiers: Int = 0, repeat: Int = 0, action: Int = KeyEvent.ACTION_DOWN): Boolean {
        var taken = false
        checkNotNull(scenario).onActivity { activity ->
            taken = activity.dispatchKeyEvent(KeyEvent(0L, 0L, action, keyCode, repeat, modifiers))
        }
        compose.waitForIdle()
        return taken
    }

    private fun listedShortcuts(): List<String> {
        val groups = mutableListOf<KeyboardShortcutGroup>()
        checkNotNull(scenario).onActivity { it.onProvideKeyboardShortcuts(groups, null, 0) }
        return groups.flatMap { group -> group.items.map { it.label.toString() } }
    }

    private fun setThemeBar(themeBar: HostThemeBar) {
        checkNotNull(scenario).onActivity { activity ->
            val factory = WebShellHolder.factory { WebShell(activity.applicationContext, platform) }
            ViewModelProvider(activity, factory)[WebShellHolder.KEY, WebShellHolder::class.java].shell().hostThemeBar = themeBar
        }
        compose.waitForIdle()
    }

    /** Whether the status bar and the navigation bar have dark icons for a light background. */
    private fun lightIcons(): List<Boolean> {
        Snapshot.sendApplyNotifications()
        compose.waitForIdle()
        var icons = emptyList<Boolean>()
        checkNotNull(scenario).onActivity { activity ->
            val controller = WindowCompat.getInsetsController(activity.window, activity.window.decorView)
            icons = listOf(controller.isAppearanceLightStatusBars, controller.isAppearanceLightNavigationBars)
        }
        return icons
    }

    private fun service(capabilities: Int) = AccessibilityServiceInfo().also {
        ReflectionHelpers.callInstanceMethod<Unit>(
            it,
            "setCapabilities",
            ReflectionHelpers.ClassParameter.from(Int::class.javaPrimitiveType, capabilities),
        )
    }

    private val WebView.chrome get() = shadowOf(this).webChromeClient

    private fun enterFullscreen() {
        checkNotNull(scenario).onActivity {
            platform.views.single().chrome.onShowCustomView(View(context), WebChromeClient.CustomViewCallback { })
        }
        compose.waitForIdle()
    }

    private companion object {
        const val RETRIEVE = AccessibilityServiceInfo.CAPABILITY_CAN_RETRIEVE_WINDOW_CONTENT
        const val KEY_EVENTS = AccessibilityServiceInfo.CAPABILITY_CAN_REQUEST_FILTER_KEY_EVENTS
        const val LABEL = "sb-abcdefghijklmnopqrstuvwxyz"
        const val STATUS_BAR_PX = 72
    }
}
