package io.github.sillybunnyteam.sillybunny.app

import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.dp
import kotlin.math.abs

/** The numbers of the reveal gesture of a hidden title bar. [TopEdgeSwipeSpec] turns them into pixels. */
internal object TopEdgeSwipe {
    /**
     * Height of the strip, below the status bar, where a downward drag can start. The web UI starts its own pull to
     * reload only below its top 32 CSS px (32dp at the default page scale) and never on its top bar. Keep this at
     * 24dp or less, so a drag that starts in the strip never also reloads the page.
     */
    val STRIP_HEIGHT = 24.dp

    val MIN_TRAVEL = 32.dp
    const val MAX_MILLIS = 600L

    /** Vertical travel must be at least this many times the horizontal travel. */
    const val VERTICAL_DOMINANCE = 2f
}

internal sealed interface TopEdgeSwipeState {
    /** The pointer is down in the strip and the drag can still qualify. */
    data class Tracking(val startX: Float, val startY: Float, val startMillis: Long) : TopEdgeSwipeState

    /** The drag qualified. The gesture stays recognised until the pointer is up. */
    data object Recognised : TopEdgeSwipeState

    /** The gesture cannot qualify any more. It stays rejected until the pointer is up. */
    data object Rejected : TopEdgeSwipeState
}

/**
 * Decides, from the touch positions of one pointer, whether a drag is the reveal gesture. It holds no state: every
 * step takes the state of the step before. Positions are in pixels from the top of the window. [stripTopPx] is the
 * height of the status bar and display cutout while the status bar shows, because a drag that starts on it belongs to
 * the system's notification shade, and 0 while it is hidden.
 */
internal data class TopEdgeSwipeSpec(
    val stripTopPx: Float,
    val stripHeightPx: Float,
    val minTravelPx: Float,
    val maxMillis: Long = TopEdgeSwipe.MAX_MILLIS,
) {
    fun begin(x: Float, y: Float, millis: Long): TopEdgeSwipeState {
        val inStrip = y >= stripTopPx && y < stripTopPx + stripHeightPx
        return if (inStrip) TopEdgeSwipeState.Tracking(x, y, millis) else TopEdgeSwipeState.Rejected
    }

    fun advance(state: TopEdgeSwipeState, x: Float, y: Float, millis: Long): TopEdgeSwipeState {
        if (state !is TopEdgeSwipeState.Tracking) return state
        if (millis - state.startMillis > maxMillis) return TopEdgeSwipeState.Rejected
        val down = y - state.startY
        val across = abs(x - state.startX)
        val qualifies = down >= minTravelPx && down >= TopEdgeSwipe.VERTICAL_DOMINANCE * across
        return if (qualifies) TopEdgeSwipeState.Recognised else state
    }

    companion object {
        /**
         * With [fromEdge], for a hidden status bar, the strip also takes what is left of the top inset, such as a display
         * cutout. The system shows its hidden bars for a swipe from the very edge, so the same swipe must qualify here.
         */
        fun forDensity(density: Density, topInsetPx: Int, fromEdge: Boolean = false): TopEdgeSwipeSpec = with(density) {
            TopEdgeSwipeSpec(
                stripTopPx = if (fromEdge) 0f else topInsetPx.toFloat(),
                stripHeightPx = TopEdgeSwipe.STRIP_HEIGHT.toPx() + if (fromEdge) topInsetPx else 0,
                minTravelPx = TopEdgeSwipe.MIN_TRAVEL.toPx(),
            )
        }
    }
}
