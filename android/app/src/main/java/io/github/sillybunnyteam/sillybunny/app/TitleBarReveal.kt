package io.github.sillybunnyteam.sillybunny.app

import android.view.accessibility.AccessibilityManager
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.EaseInCubic
import androidx.compose.animation.core.EaseOutCubic
import androidx.compose.animation.core.tween
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import io.github.sillybunnyteam.sillybunny.settings.AppSettings
import kotlinx.coroutines.delay

/** How long a revealed title bar stays after the last touch on it. */
internal const val REVEALED_BAR_TIMEOUT_MILLIS = 4_000L

// Material's enter and exit motion: a longer decelerating slide in, a shorter accelerating slide out.
private const val BAR_ENTER_MILLIS = 250
private const val BAR_EXIT_MILLIS = 200
private val BAR_SHADE = 6.dp

/**
 * Whether the title bar stays docked above the web content: the setting is on, or touch exploration (TalkBack) is
 * on. Touch exploration turns a one-finger swipe into a move of the accessibility focus, so the reveal gesture
 * could never run and the bar, the only way to Settings from a web page, would be out of reach.
 */
@Composable
internal fun rememberTitleBarDocked(): Boolean {
    val context = LocalContext.current
    val settings = remember(context) { AppSettings(context) }
    val show by remember(settings) { settings.showTitleBarUpdates() }
        .collectAsStateWithLifecycle(initialValue = settings.showTitleBar)
    return show || rememberTouchExplorationEnabled()
}

@Composable
private fun rememberTouchExplorationEnabled(): Boolean {
    val manager = LocalContext.current.getSystemService(AccessibilityManager::class.java)
    var enabled by remember(manager) { mutableStateOf(manager?.isTouchExplorationEnabled == true) }
    DisposableEffect(manager) {
        val listener = AccessibilityManager.TouchExplorationStateChangeListener { enabled = it }
        manager?.addTouchExplorationStateChangeListener(listener)
        enabled = manager?.isTouchExplorationEnabled == true
        onDispose { manager?.removeTouchExplorationStateChangeListener(listener) }
    }
    return enabled
}

/**
 * Watches the touches on this node without consuming them, until a drag from the top strip qualifies
 * ([TopEdgeSwipeSpec]). From then on it consumes the rest of that gesture, so the child views see a cancel and no
 * further moves, and calls [onSwipe]. [onTouchDown] runs for the first touch of every gesture, qualifying or not.
 *
 * The node must start at the top of the window, because the strip lies below the top inset.
 */
@Composable
internal fun Modifier.topEdgeSwipe(enabled: Boolean, onTouchDown: () -> Unit, onSwipe: () -> Unit): Modifier {
    if (!enabled) return this
    val density = LocalDensity.current
    val spec = TopEdgeSwipeSpec.forDensity(density, WindowInsets.safeDrawing.getTop(density))
    val touchDown by rememberUpdatedState(onTouchDown)
    val swiped by rememberUpdatedState(onSwipe)
    return pointerInput(spec) {
        awaitEachGesture {
            val down = awaitFirstDown(requireUnconsumed = false, pass = PointerEventPass.Initial)
            touchDown()
            var state = spec.begin(down.position.x, down.position.y, down.uptimeMillis)
            while (true) {
                val event = awaitPointerEvent(PointerEventPass.Initial)
                val change = event.changes.firstOrNull { it.id == down.id } ?: return@awaitEachGesture
                if (state is TopEdgeSwipeState.Recognised) event.changes.forEach { it.consume() }
                if (!change.pressed) return@awaitEachGesture
                if (state is TopEdgeSwipeState.Recognised) continue
                val secondPointer = event.changes.any { it.id != down.id && it.pressed }
                state = if (secondPointer) {
                    TopEdgeSwipeState.Rejected
                } else {
                    spec.advance(state, change.position.x, change.position.y, change.uptimeMillis)
                }
                if (state is TopEdgeSwipeState.Recognised) {
                    event.changes.forEach { it.consume() }
                    swiped()
                }
            }
        }
    }
}

/**
 * [bar] as an overlay that slides in from the top edge while [visible], and out again after. The slide is a
 * transform, so the content below is neither resized nor laid out again. It calls [onHide] after
 * [REVEALED_BAR_TIMEOUT_MILLIS] without a touch on the bar, and never while a finger is on it. Compose animations
 * follow the system animator duration scale, so with animations removed the bar jumps to its end state.
 */
@Composable
internal fun TemporaryTitleBar(
    visible: Boolean,
    onHide: () -> Unit,
    modifier: Modifier = Modifier,
    bar: @Composable (Modifier) -> Unit,
) {
    val progress = remember { Animatable(0f) }
    LaunchedEffect(visible) {
        if (visible) {
            progress.animateTo(1f, tween(BAR_ENTER_MILLIS, easing = EaseOutCubic))
        } else {
            progress.animateTo(0f, tween(BAR_EXIT_MILLIS, easing = EaseInCubic))
        }
    }
    val composed by remember { derivedStateOf { progress.value > 0f } }
    if (!visible && !composed) return
    var pressed by remember { mutableStateOf(false) }
    var touches by remember { mutableIntStateOf(0) }
    val hide by rememberUpdatedState(onHide)
    LaunchedEffect(visible, pressed, touches) {
        if (!visible || pressed) return@LaunchedEffect
        delay(REVEALED_BAR_TIMEOUT_MILLIS)
        hide()
    }
    val shadeBeyondEdgePx = with(LocalDensity.current) { BAR_SHADE.toPx() * 2 }
    bar(
        modifier
            .graphicsLayer { translationY = -(size.height + shadeBeyondEdgePx) * (1f - progress.value) }
            .shadow(BAR_SHADE)
            .pointerInput(Unit) {
                awaitPointerEventScope {
                    while (true) {
                        val event = awaitPointerEvent(PointerEventPass.Initial)
                        pressed = event.changes.any { it.pressed }
                        touches++
                    }
                }
            },
    )
}
