package io.github.sillybunnyteam.sillybunny.app

import android.content.Intent
import android.os.Build
import android.window.OnBackInvokedDispatcher
import android.window.SystemOnBackInvokedCallbacks
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback

/**
 * Makes Back at the top level minimise the app. Android 10 and 11 finish the activity, which destroys the WebView with the
 * page in it. Android 12 and later do that too when the app was not opened from the home screen, but from its notification or
 * from "Open" after an update.
 *
 * Call it before the content is set: the callback that was added last runs first, so this one runs only when no screen
 * handles Back. An activity that another app started, to share a file for example, still finishes and returns to that app.
 */
internal fun ComponentActivity.minimiseOnBackAtTopLevel() {
    val startedByLauncher = intent?.action == Intent.ACTION_MAIN && intent.hasCategory(Intent.CATEGORY_LAUNCHER)
    if (!startedByLauncher || !isTaskRoot) return
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.BAKLAVA) {
        // The system knows what this one does, so Back keeps its preview of the home screen.
        onBackInvokedDispatcher.registerOnBackInvokedCallback(
            OnBackInvokedDispatcher.PRIORITY_DEFAULT,
            SystemOnBackInvokedCallbacks.moveTaskToBackCallback(this),
        )
        return
    }
    onBackPressedDispatcher.addCallback(
        object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                if (!moveTaskToBack(false)) finish()
            }
        },
    )
}
