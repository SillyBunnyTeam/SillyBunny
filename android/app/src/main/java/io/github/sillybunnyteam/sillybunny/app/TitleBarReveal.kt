package io.github.sillybunnyteam.sillybunny.app

import android.accessibilityservice.AccessibilityServiceInfo
import android.os.Build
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
import androidx.lifecycle.compose.LifecycleResumeEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import io.github.sillybunnyteam.sillybunny.settings.AppSettings
import kotlinx.coroutines.delay

/** How long a revealed title bar stays after the last touch on it. */
internal const val REVEALED_BAR_TIMEOUT_MILLIS = 4_000L

// Material's enter and exit motion: a longer decelerating slide in, a shorter accelerating slide out.
private const val BAR_ENTER_MILLIS = 250
private const val BAR_EXIT_MILLIS = 200
private val BAR_SHADE = 6.dp

@Composable
internal fun rememberFullScreen(): Boolean {
    val context = LocalContext.current
    val settings = remember(context) { AppSettings(context) }
    val fullScreen by remember(settings) { settings.fullScreenUpdates() }
        .collectAsStateWithLifecycle(initialValue = settings.fullScreen)
    return fullScreen
}

/**
 * Whether the title bar stays docked above the web content: the setting is on and [fullScreen] does not hide the bar,
 * or an assistive service drives input ([drivesInput]). Such a service cannot perform the reveal swipe, and a hidden
 * bar is not in the semantics tree, so the bar, the only way to Settings from a web page without a hardware keyboard,
 * would be out of reach.
 */
@Composable
internal fun rememberTitleBarDocked(fullScreen: Boolean): Boolean {
    val context = LocalContext.current
    val settings = remember(context) { AppSettings(context) }
    val show by remember(settings) { settings.showTitleBarUpdates() }
        .collectAsStateWithLifecycle(initialValue = settings.showTitleBar)
    val assistiveInput = rememberAssistiveInputActive()
    return (show && !fullScreen) || assistiveInput
}

private const val INPUT_CAPABILITIES = AccessibilityServiceInfo.CAPABILITY_CAN_REQUEST_TOUCH_EXPLORATION or
    AccessibilityServiceInfo.CAPABILITY_CAN_PERFORM_GESTURES or
    AccessibilityServiceInfo.CAPABILITY_CAN_REQUEST_FILTER_KEY_EVENTS

/**
 * Whether this service reads window content and acts for the user: TalkBack explores by touch, Switch Access takes
 * switch keys and Voice Access performs gestures. A service that only reads window content, such as the autofill
 * helper of a password manager, does not count, so the setting keeps working for most users who run one.
 */
internal fun AccessibilityServiceInfo.drivesInput(): Boolean =
    capabilities and AccessibilityServiceInfo.CAPABILITY_CAN_RETRIEVE_WINDOW_CONTENT != 0 &&
        capabilities and INPUT_CAPABILITIES != 0

internal fun AccessibilityManager.assistiveInputActive(): Boolean =
    isTouchExplorationEnabled ||
        (isEnabled && getEnabledAccessibilityServiceList(AccessibilityServiceInfo.FEEDBACK_ALL_MASK).any { it.drivesInput() })

@Composable
private fun rememberAssistiveInputActive(): Boolean {
    val manager = LocalContext.current.getSystemService(AccessibilityManager::class.java)
    var active by remember(manager) { mutableStateOf(manager?.assistiveInputActive() == true) }
    DisposableEffect(manager) {
        val refresh = { active = manager?.assistiveInputActive() == true }
        val touchListener = AccessibilityManager.TouchExplorationStateChangeListener { refresh() }
        val stateListener = AccessibilityManager.AccessibilityStateChangeListener { refresh() }
        manager?.addTouchExplorationStateChangeListener(touchListener)
        manager?.addAccessibilityStateChangeListener(stateListener)
        // Before API 33 nothing reports a second service that starts while one already runs; the resume check covers it.
        val servicesListener = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            AccessibilityManager.AccessibilityServicesStateChangeListener { refresh() }
                .also { manager?.addAccessibilityServicesStateChangeListener(it) }
        } else {
            null
        }
        refresh()
        onDispose {
            manager?.removeTouchExplorationStateChangeListener(touchListener)
            manager?.removeAccessibilityStateChangeListener(stateListener)
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU && servicesListener != null) {
                manager?.removeAccessibilityServicesStateChangeListener(servicesListener)
            }
        }
    }
    LifecycleResumeEffect(manager) {
        active = manager?.assistiveInputActive() == true
        onPauseOrDispose { }
    }
    return active
}

/**
 * Watches the touches on this node without consuming them, until a drag from the top strip qualifies
 * ([TopEdgeSwipeSpec]). From then on it consumes the rest of that gesture, so the child views see a cancel and no
 * further moves, and calls [onSwipe]. [onTouchDown] runs for the first touch of every gesture, qualifying or not.
 *
 * The node must start at the top of the window, because the strip lies below the top inset, or at the edge itself with
 * [fromEdge].
 */
@Composable
internal fun Modifier.topEdgeSwipe(
    enabled: Boolean,
    fromEdge: Boolean = false,
    onTouchDown: () -> Unit,
    onSwipe: () -> Unit,
): Modifier {
    if (!enabled) return this
    val density = LocalDensity.current
    val currentSpec by rememberUpdatedState(
        TopEdgeSwipeSpec.forDensity(density, WindowInsets.safeDrawing.getTop(density), fromEdge),
    )
    val touchDown by rememberUpdatedState(onTouchDown)
    val swiped by rememberUpdatedState(onSwipe)
    // Key on Unit so an inset update during a swipe does not cancel the active gesture.
    return pointerInput(Unit) {
        awaitEachGesture {
            val down = awaitFirstDown(requireUnconsumed = false, pass = PointerEventPass.Initial)
            touchDown()
            val gestureSpec = currentSpec
            var state = gestureSpec.begin(down.position.x, down.position.y, down.uptimeMillis)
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
                    gestureSpec.advance(state, change.position.x, change.position.y, change.uptimeMillis)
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
