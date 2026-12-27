package io.github.sillybunnyteam.sillybunny.settings

import android.content.Context
import android.content.SharedPreferences
import androidx.core.content.edit
import kotlinx.coroutines.channels.awaitClose
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.callbackFlow
import kotlinx.coroutines.flow.distinctUntilChanged

/**
 * Server JavaScript runtime engine choice. Bun is the default when the device can run the bundled Bun
 * (`RuntimePaths.canRunBun`); Node.js is used otherwise, whatever is saved.
 */
enum class RuntimeEngine(val id: String) {
    NODE("node"),
    BUN("bun"),
    ;

    companion object {
        fun fromId(raw: String?): RuntimeEngine = entries.firstOrNull { it.id == raw } ?: BUN
    }
}

/**
 * Native settings shared by the server and the Settings screen. The APK update-check
 * toggle lives in `update.UpdateStore`.
 */
class AppSettings(context: Context) {
    private val preferences = context.applicationContext.getSharedPreferences(FILE, Context.MODE_PRIVATE)

    /** Auto-update SillyBunny (git) on launch; maps to `SILLYBUNNY_AUTO_UPDATE`. Default on. */
    var autoUpdateGit: Boolean
        get() = preferences.getBoolean(AUTO_UPDATE_GIT, true)
        set(value) = preferences.edit { putBoolean(AUTO_UPDATE_GIT, value) }

    /** Server runtime engine: dedicated Bun (default when bundled) or dedicated Node.js. */
    var runtimeEngine: RuntimeEngine
        get() = RuntimeEngine.fromId(preferences.getString(RUNTIME_ENGINE, RuntimeEngine.BUN.id))
        set(value) = preferences.edit { putString(RUNTIME_ENGINE, value.id) }

    /** Whether the persistent title bar shows above the web UI. Off, a swipe down from the top shows it briefly. Default on. */
    var showTitleBar: Boolean
        get() = preferences.getBoolean(SHOW_TITLE_BAR, true)
        set(value) = preferences.edit { putBoolean(SHOW_TITLE_BAR, value) }

    /** [showTitleBar] now and after every change, whichever [AppSettings] instance makes it. */
    fun showTitleBarUpdates(): Flow<Boolean> = updates(SHOW_TITLE_BAR) { showTitleBar }

    /**
     * Whether the web UI takes the whole screen: the system bars and the title bar are hidden, and a swipe down from the
     * top shows both briefly. It wins over [showTitleBar] and leaves its value alone. Default off.
     */
    var fullScreen: Boolean
        get() = preferences.getBoolean(FULL_SCREEN, false)
        set(value) = preferences.edit { putBoolean(FULL_SCREEN, value) }

    /** [fullScreen] now and after every change, whichever [AppSettings] instance makes it. */
    fun fullScreenUpdates(): Flow<Boolean> = updates(FULL_SCREEN) { fullScreen }

    private fun <T> updates(changedKey: String, read: () -> T): Flow<T> = callbackFlow {
        val listener = SharedPreferences.OnSharedPreferenceChangeListener { _, key ->
            if (key == changedKey) trySend(read())
        }
        preferences.registerOnSharedPreferenceChangeListener(listener)
        trySend(read())
        awaitClose { preferences.unregisterOnSharedPreferenceChangeListener(listener) }
    }.distinctUntilChanged()

    private companion object {
        const val FILE = "app_settings"
        const val AUTO_UPDATE_GIT = "auto_update_git"
        const val RUNTIME_ENGINE = "runtime_engine"
        const val SHOW_TITLE_BAR = "show_title_bar"
        const val FULL_SCREEN = "full_screen"
    }
}
