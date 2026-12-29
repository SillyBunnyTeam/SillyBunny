package io.github.sillybunnyteam.sillybunny.app

import android.content.Context
import android.view.MotionEvent
import android.view.View
import androidx.activity.ComponentActivity
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.test.junit4.v2.createAndroidComposeRule
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.viewinterop.AndroidView
import androidx.core.graphics.Insets
import androidx.core.view.WindowInsetsCompat
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/**
 * The reveal gesture on a real Compose pointer pipeline, with an Android view below it that stands in for the
 * WebView: what the view is sent while the gesture is decided, and after it qualified.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [36])
class TopEdgeSwipeGestureTest {
    @get:Rule
    val compose = createAndroidComposeRule<ComponentActivity>()

    private val child get() = checkNotNull(children.lastOrNull()) { "the view was not created" }
    private val children = mutableListOf<RecordingView>()
    private var touchDowns = 0
    private var swipes = 0

    private var requestDisallowIntercept = false

    private fun show(enabled: Boolean = true, fromEdge: Boolean = false) {
        compose.setContent {
            Box(
                Modifier
                    .fillMaxSize()
                    .topEdgeSwipe(enabled = enabled, fromEdge = fromEdge, onTouchDown = { touchDowns++ }, onSwipe = { swipes++ }),
            ) {
                AndroidView(
                    factory = { RecordingView(it, requestDisallowIntercept).also(children::add) },
                    modifier = Modifier.fillMaxSize(),
                )
            }
        }
        compose.waitForIdle()
    }

    private fun actions(): List<String> = child.actions.map(MotionEvent::actionToString)

    @Test
    fun aQualifyingSwipeCancelsTheViewBelowAndSendsItNothingMore() {
        show()
        compose.onRoot().performTouchInput {
            down(Offset(100f, 10f))
            moveBy(Offset(0f, 20f), delayMillis = 40)
            moveBy(Offset(0f, 20f), delayMillis = 40)
            moveBy(Offset(0f, 20f), delayMillis = 40)
            moveBy(Offset(0f, 20f), delayMillis = 40)
            up()
        }
        val seen = actions()
        assertEquals("ACTION_DOWN", seen.first())
        assertEquals("exactly one cancel and nothing after it: $seen", "ACTION_CANCEL", seen.last())
        assertEquals(1, seen.count { it == "ACTION_CANCEL" })
        assertFalse("no UP reaches the view: $seen", "ACTION_UP" in seen)
        assertEquals(1, swipes)
    }

    @Test
    fun aViewThatAskedItsParentsNotToInterceptIsStillCancelled() {
        // Chromium's WebView does this when a page scroll starts, which is before the 32dp of travel are reached.
        requestDisallowIntercept = true
        show()
        compose.onRoot().performTouchInput {
            down(Offset(100f, 10f))
            repeat(4) { moveBy(Offset(0f, 20f), delayMillis = 40) }
            up()
        }
        val seen = actions()
        assertEquals("ACTION_CANCEL", seen.last())
        assertEquals(1, seen.count { it == "ACTION_CANCEL" })
        assertEquals(1, swipes)
    }

    @Test
    fun aTapAfterARecognisedSwipeIsDeliveredNormally() {
        show()
        compose.onRoot().performTouchInput {
            down(Offset(100f, 10f))
            repeat(4) { moveBy(Offset(0f, 20f), delayMillis = 40) }
            up()
        }
        child.actions.clear()
        compose.onRoot().performTouchInput {
            down(Offset(100f, 200f))
            up()
        }
        assertEquals(listOf("ACTION_DOWN", "ACTION_UP"), actions())
    }

    @Test
    fun theViewSeesTheTouchesWhileTheGestureIsStillBeingDecided() {
        show()
        compose.onRoot().performTouchInput {
            down(Offset(100f, 10f))
            moveBy(Offset(0f, 8f), delayMillis = 40)
        }
        assertEquals(listOf("ACTION_DOWN", "ACTION_MOVE"), actions())
        assertEquals(0, swipes)
        compose.onRoot().performTouchInput { up() }
    }

    @Test
    fun aTapInTheStripReachesTheViewUntouched() {
        show()
        compose.onRoot().performTouchInput {
            down(Offset(100f, 10f))
            up()
        }
        assertEquals(listOf("ACTION_DOWN", "ACTION_UP"), actions())
        assertEquals(1, touchDowns)
        assertEquals(0, swipes)
    }

    @Test
    fun aScrollThatStartsBelowTheStripReachesTheViewAndIsNeverCancelled() {
        show()
        compose.onRoot().performTouchInput {
            down(Offset(100f, 200f))
            repeat(5) { moveBy(Offset(0f, 30f), delayMillis = 40) }
            up()
        }
        val seen = actions()
        assertEquals(listOf("ACTION_DOWN") + List(5) { "ACTION_MOVE" } + "ACTION_UP", seen)
        assertEquals(0, swipes)
    }

    @Test
    fun aSlowDragFromTheStripIsLeftToTheView() {
        show()
        compose.onRoot().performTouchInput {
            down(Offset(100f, 10f))
            moveBy(Offset(0f, 10f), delayMillis = 400)
            moveBy(Offset(0f, 60f), delayMillis = 400)
            up()
        }
        assertFalse("ACTION_CANCEL" in actions())
        assertEquals(0, swipes)
    }

    @Test
    fun aDiagonalDragFromTheStripIsLeftToTheView() {
        show()
        compose.onRoot().performTouchInput {
            down(Offset(100f, 10f))
            moveBy(Offset(60f, 40f), delayMillis = 100)
            up()
        }
        assertFalse("ACTION_CANCEL" in actions())
        assertEquals(0, swipes)
    }

    @Test
    fun aSecondFingerEndsTheDecision() {
        show()
        compose.onRoot().performTouchInput {
            down(0, Offset(100f, 10f))
            down(1, Offset(200f, 100f))
            moveBy(0, Offset(0f, 60f), delayMillis = 40)
            up(0)
            up(1)
        }
        assertFalse("ACTION_CANCEL" in actions())
        assertEquals(0, swipes)
    }

    @Test
    fun aNewGestureCanQualifyAfterARejectedOne() {
        show()
        compose.onRoot().performTouchInput {
            down(Offset(100f, 200f))
            up()
        }
        compose.onRoot().performTouchInput {
            down(Offset(100f, 10f))
            moveBy(Offset(0f, 50f), delayMillis = 100)
            up()
        }
        assertEquals(1, swipes)
        assertEquals(2, touchDowns)
    }

    @Test
    fun whenDisabledEverythingReachesTheView() {
        show(enabled = false)
        compose.onRoot().performTouchInput {
            down(Offset(100f, 10f))
            moveBy(Offset(0f, 50f), delayMillis = 100)
            up()
        }
        assertEquals(listOf("ACTION_DOWN", "ACTION_MOVE", "ACTION_UP"), actions())
        assertEquals(0, swipes)
        assertEquals(0, touchDowns)
    }

    @Test
    fun anInsetChangeMidSwipeDoesNotCancelTheRevealGesture() {
        show(fromEdge = true)
        compose.onRoot().performTouchInput {
            down(Offset(100f, 5f))
            moveBy(Offset(0f, 12f), delayMillis = 40)
        }
        compose.runOnUiThread {
            val type = WindowInsetsCompat.Type.statusBars()
            val insets = WindowInsetsCompat.Builder()
                .setInsets(type, Insets.of(0, 72, 0, 0))
                .setVisible(type, true)
                .build()
                .toWindowInsets()!!
            compose.activity.window.decorView.dispatchApplyWindowInsets(insets)
        }
        compose.waitForIdle()
        compose.onRoot().performTouchInput {
            moveBy(Offset(0f, 24f), delayMillis = 40)
            moveBy(Offset(0f, 24f), delayMillis = 40)
            up()
        }
        assertEquals(1, swipes)
    }

    /** A clickable view, so it is the touch target, and the log of the actions of the events it was sent. */
    private class RecordingView(context: Context, private val disallowInterceptOnMove: Boolean) : View(context) {
        val actions = mutableListOf<Int>()

        init {
            isClickable = true
        }

        override fun onTouchEvent(event: MotionEvent): Boolean {
            actions += event.actionMasked
            if (disallowInterceptOnMove && event.actionMasked == MotionEvent.ACTION_MOVE) {
                parent?.requestDisallowInterceptTouchEvent(true)
            }
            return true
        }
    }
}
