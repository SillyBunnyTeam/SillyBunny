package io.github.sillybunnyteam.sillybunny.app

import android.content.Intent
import android.os.Build
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback

/**
 * Makes Back at the top level minimise the app on Android 10 and 11, as Android 12 and later do by themselves. The older
 * versions finish the activity, which destroys the WebView with the page in it.
 *
 * Call it before the content is set: the callback that was added last runs first, so this one runs only when no screen
 * handles Back. From Android 12 on nothing is added, because a callback would take away the system's preview animation.
 * An activity that another app started, to share a file for example, still finishes and returns to that app.
 */
internal fun ComponentActivity.minimiseOnBackAtTopLevel() {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) return
    val startedByLauncher = intent?.action == Intent.ACTION_MAIN && intent.hasCategory(Intent.CATEGORY_LAUNCHER)
    if (!startedByLauncher) return
    onBackPressedDispatcher.addCallback(
        object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                if (!isTaskRoot || !moveTaskToBack(false)) finish()
            }
        },
    )
}
