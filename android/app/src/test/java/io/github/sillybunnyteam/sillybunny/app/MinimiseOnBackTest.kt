package io.github.sillybunnyteam.sillybunny.app

import android.content.Intent
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
class MinimiseOnBackTest {
    /** Records the calls instead of asking the system, whose answer Robolectric makes up. */
    class RecordingActivity : ComponentActivity() {
        var movedToBack = 0
        var root = true
        override fun isTaskRoot() = root
        override fun moveTaskToBack(nonRoot: Boolean): Boolean {
            movedToBack += 1
            return true
        }
    }

    private fun start(intent: Intent): RecordingActivity =
        Robolectric.buildActivity(RecordingActivity::class.java, intent).create().get().apply { minimiseOnBackAtTopLevel() }

    private val launcher get() = Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER)

    @Test
    @Config(sdk = [29])
    fun backMinimisesTheAppThatTheLauncherStarted() {
        val activity = start(launcher)
        activity.onBackPressedDispatcher.onBackPressed()
        assertEquals(1, activity.movedToBack)
        assertFalse(activity.isFinishing)
    }

    @Test
    @Config(sdk = [29])
    fun aScreenThatHandlesBackGoesFirstAlsoAfterTheAppWasInTheBackground() {
        val controller = Robolectric.buildActivity(RecordingActivity::class.java, launcher).create()
        val activity = controller.get().apply { minimiseOnBackAtTopLevel() }
        var handled = 0
        // Like the Back handlers of the Compose screens, this one belongs to the lifecycle, which adds it again at each start.
        val screen = object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                handled += 1
            }
        }
        activity.onBackPressedDispatcher.addCallback(activity, screen)
        controller.start().resume()
        activity.onBackPressedDispatcher.onBackPressed()
        assertEquals(1, handled)

        controller.pause().stop().restart().start().resume()
        activity.onBackPressedDispatcher.onBackPressed()
        assertEquals(2, handled)
        assertEquals(0, activity.movedToBack)

        screen.isEnabled = false
        activity.onBackPressedDispatcher.onBackPressed()
        assertEquals(1, activity.movedToBack)
    }

    @Test
    @Config(sdk = [29])
    fun anActivityThatAnotherAppStartedReturnsToIt() {
        val shared = start(Intent(Intent.ACTION_SEND))
        assertFalse(shared.onBackPressedDispatcher.hasEnabledCallbacks())

        val aboveAnotherTask = start(launcher).apply { root = false }
        aboveAnotherTask.onBackPressedDispatcher.onBackPressed()
        assertEquals(0, aboveAnotherTask.movedToBack)
        assertTrue(aboveAnotherTask.isFinishing)
    }

    @Test
    @Config(sdk = [31, 37])
    fun android12AndLaterMinimiseByThemselves() {
        assertFalse(start(launcher).onBackPressedDispatcher.hasEnabledCallbacks())
    }
}
