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
    fun aScreenThatHandlesBackGoesFirst() {
        val activity = start(launcher)
        var handled = 0
        val screen = object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                handled += 1
            }
        }
        activity.onBackPressedDispatcher.addCallback(activity, screen)
        // A callback with an owner is added again at each start, as those of the Compose screens are.
        activity.onBackPressedDispatcher.addCallback(screen)
        activity.onBackPressedDispatcher.onBackPressed()
        assertEquals(1, handled)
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
