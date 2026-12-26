package io.github.sillybunnyteam.sillybunny.app

import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.dp
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** The reveal gesture as a pure state machine: which drags show the hidden title bar and which never do. */
class TopEdgeSwipeTest {
    private val density = Density(2f)
    private val statusBar = 48f
    private val spec = TopEdgeSwipeSpec.forDensity(density, statusBar.toInt())

    private fun dp(value: Int): Float = with(density) { value.dp.toPx() }

    /** Feeds a down at [startY] and then the moves of [moves], each an (x, y, millis since the down) triple. */
    private fun run(
        startX: Float = 100f,
        startY: Float = statusBar + 2f,
        vararg moves: Triple<Float, Float, Long>,
    ): TopEdgeSwipeState {
        var state = spec.begin(startX, startY, millis = 1_000)
        for ((x, y, elapsed) in moves) state = spec.advance(state, x, y, millis = 1_000 + elapsed)
        return state
    }

    private fun drag(dx: Float, dy: Float, elapsed: Long = 100) = Triple(100f + dx, statusBar + 2f + dy, elapsed)

    @Test
    fun theContractWithTheWebPullToReloadStaysUnderItsDeadZone() {
        // The web UI starts its own pull to reload only below its top 32 CSS px, which are 32dp at the default scale.
        assertTrue(TopEdgeSwipe.STRIP_HEIGHT <= 32.dp)
    }

    @Test
    fun aTapNeverRevealsTheBar() {
        assertTrue(run() is TopEdgeSwipeState.Tracking)
        assertTrue(run(moves = arrayOf(drag(0f, 0f, 40))) is TopEdgeSwipeState.Tracking)
    }

    @Test
    fun aDownwardDragOfAtLeast32dpRevealsTheBar() {
        assertTrue(run(moves = arrayOf(drag(0f, dp(32), 120))) is TopEdgeSwipeState.Recognised)
        assertTrue(run(moves = arrayOf(drag(10f, dp(80), 300))) is TopEdgeSwipeState.Recognised)
    }

    @Test
    fun aDragShorterThan32dpDoesNot() {
        assertTrue(run(moves = arrayOf(drag(0f, dp(32) - 1f))) is TopEdgeSwipeState.Tracking)
    }

    @Test
    fun theDragCanGrowInSteps() {
        val state = run(moves = arrayOf(drag(0f, dp(10), 40), drag(0f, dp(20), 80), drag(0f, dp(34), 120)))
        assertTrue(state is TopEdgeSwipeState.Recognised)
    }

    @Test
    fun aDiagonalOrHorizontalDragDoesNot() {
        // Vertical travel must be at least twice the horizontal travel.
        assertTrue(run(moves = arrayOf(drag(dp(25), dp(40)))) is TopEdgeSwipeState.Tracking)
        assertTrue(run(moves = arrayOf(drag(dp(60), dp(40)))) is TopEdgeSwipeState.Tracking)
        assertTrue(run(moves = arrayOf(drag(dp(80), 0f))) is TopEdgeSwipeState.Tracking)
        assertTrue(run(moves = arrayOf(drag(dp(20), dp(40)))) is TopEdgeSwipeState.Recognised)
    }

    @Test
    fun anUpwardDragDoesNot() {
        assertTrue(run(startY = statusBar + dp(20), moves = arrayOf(Triple(100f, statusBar, 100L))) is TopEdgeSwipeState.Tracking)
    }

    @Test
    fun aSlowDragDoesNot() {
        assertTrue(run(moves = arrayOf(drag(0f, dp(40), TopEdgeSwipe.MAX_MILLIS))) is TopEdgeSwipeState.Recognised)
        assertEquals(
            TopEdgeSwipeState.Rejected,
            run(moves = arrayOf(drag(0f, dp(40), TopEdgeSwipe.MAX_MILLIS + 1))),
        )
    }

    @Test
    fun aGestureThatRanOutOfTimeStaysRejectedEvenIfItThenMovesFast() {
        val state = run(moves = arrayOf(drag(0f, dp(5), 700), drag(0f, dp(60), 710)))
        assertEquals(TopEdgeSwipeState.Rejected, state)
    }

    @Test
    fun aDragThatStartsBelowTheStripDoesNot() {
        val stripEnd = statusBar + dp(24)
        assertTrue(spec.begin(100f, stripEnd - 1f, millis = 0) is TopEdgeSwipeState.Tracking)
        assertEquals(TopEdgeSwipeState.Rejected, spec.begin(100f, stripEnd, millis = 0))
        assertEquals(TopEdgeSwipeState.Rejected, spec.begin(100f, stripEnd + dp(100), millis = 0))
    }

    @Test
    fun aDragThatStartsInTheStatusBarBelongsToTheNotificationShade() {
        assertEquals(TopEdgeSwipeState.Rejected, spec.begin(100f, 0f, millis = 0))
        assertEquals(TopEdgeSwipeState.Rejected, spec.begin(100f, statusBar - 1f, millis = 0))
        assertTrue(spec.begin(100f, statusBar, millis = 0) is TopEdgeSwipeState.Tracking)
    }

    @Test
    fun aRejectedGestureCannotRecoverAndARecognisedOneStaysRecognised() {
        val rejected = spec.begin(100f, 0f, millis = 0)
        assertEquals(TopEdgeSwipeState.Rejected, spec.advance(rejected, 100f, dp(200), millis = 50))
        val recognised = run(moves = arrayOf(drag(0f, dp(40))))
        assertEquals(recognised, spec.advance(recognised, 400f, 0f, millis = 5_000))
    }

    @Test
    fun aTallerTopInsetMovesTheStripDown() {
        val tall = TopEdgeSwipeSpec.forDensity(density, topInsetPx = 120)
        assertFalse(tall.begin(100f, 119f, millis = 0) is TopEdgeSwipeState.Tracking)
        assertTrue(tall.begin(100f, 120f, millis = 0) is TopEdgeSwipeState.Tracking)
    }

    @Test
    fun withAHiddenStatusBarTheStripStartsAtTheEdgeAndEndsWhereItDoesBelowACutout() {
        val cutout = 120
        val hidden = TopEdgeSwipeSpec.forDensity(density, topInsetPx = cutout, fromEdge = true)
        assertTrue("the system's own swipe starts here", hidden.begin(100f, 0f, millis = 0) is TopEdgeSwipeState.Tracking)
        val end = cutout + with(density) { TopEdgeSwipe.STRIP_HEIGHT.toPx() }
        assertTrue(hidden.begin(100f, end - 1f, millis = 0) is TopEdgeSwipeState.Tracking)
        assertFalse(hidden.begin(100f, end, millis = 0) is TopEdgeSwipeState.Tracking)
    }
}
