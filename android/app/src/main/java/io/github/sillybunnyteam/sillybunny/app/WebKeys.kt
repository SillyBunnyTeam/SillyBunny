package io.github.sillybunnyteam.sillybunny.app

import android.content.Context
import android.view.KeyEvent
import android.view.KeyboardShortcutGroup
import android.view.KeyboardShortcutInfo
import androidx.activity.compose.LocalActivity
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.rememberUpdatedState
import io.github.sillybunnyteam.sillybunny.R

/** An activity that offers every key to [webKeys] before its views, because a focused web page consumes them all. */
internal interface WebKeysHost {
    /** Returns true for a key that it takes. Null while the web route does not show. */
    var webKeys: ((KeyEvent) -> Boolean)?
}

/**
 * The app's keys on the web route: F11 for Full screen and Ctrl+, for Settings. With the title bar hidden they are the
 * only way there without a pointer, because the bar comes back only for a swipe.
 */
@Composable
internal fun WebKeys(enabled: Boolean, onToggleFullScreen: () -> Unit, onOpenSettings: () -> Unit) {
    val host = LocalActivity.current as? WebKeysHost ?: return
    val toggleFullScreen by rememberUpdatedState(onToggleFullScreen)
    val openSettings by rememberUpdatedState(onOpenSettings)
    DisposableEffect(host, enabled) {
        if (enabled) {
            host.webKeys = { event ->
                val action = when {
                    // Compact keyboards may keep META_FUNCTION_ON set when Fn+F11 is pressed.
                    event.keyCode == KeyEvent.KEYCODE_F11 &&
                        KeyEvent.metaStateHasNoModifiers(event.metaState and KeyEvent.META_FUNCTION_ON.inv()) -> toggleFullScreen
                    event.keyCode == KeyEvent.KEYCODE_COMMA && event.hasModifiers(KeyEvent.META_CTRL_ON) -> openSettings
                    else -> null
                }
                if (event.action == KeyEvent.ACTION_DOWN && event.repeatCount == 0) action?.invoke()
                action != null
            }
        }
        onDispose { host.webKeys = null }
    }
}

internal fun webKeyShortcuts(context: Context) = KeyboardShortcutGroup(
    context.getString(R.string.app_name),
    listOf(
        KeyboardShortcutInfo(context.getString(R.string.settings_full_screen), KeyEvent.KEYCODE_F11, 0),
        KeyboardShortcutInfo(context.getString(R.string.app_open_settings), KeyEvent.KEYCODE_COMMA, KeyEvent.META_CTRL_ON),
    ),
)
