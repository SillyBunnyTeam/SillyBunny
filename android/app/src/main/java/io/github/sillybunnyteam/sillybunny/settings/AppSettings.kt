package io.github.sillybunnyteam.sillybunny.settings

import android.content.Context
import androidx.core.content.edit

/** Server JavaScript runtime engine choice (APK-10b). Bun is the default when bundled; Node.js is used otherwise. */
enum class RuntimeEngine(val id: String) {
    NODE("node"),
    BUN("bun"),
    ;

    companion object {
        fun fromId(raw: String?): RuntimeEngine = entries.firstOrNull { it.id == raw } ?: BUN
    }
}

/**
 * Native settings shared by the server and the Settings screen (plan §4.6). The APK update-check
 * toggle lives in `update.UpdateStore`.
 */
class AppSettings(context: Context) {
    private val preferences = context.applicationContext.getSharedPreferences(FILE, Context.MODE_PRIVATE)

    /** Auto-update SillyBunny (git) on launch; maps to `SILLYBUNNY_AUTO_UPDATE`. Default on. */
    var autoUpdateGit: Boolean
        get() = preferences.getBoolean(AUTO_UPDATE_GIT, true)
        set(value) = preferences.edit { putBoolean(AUTO_UPDATE_GIT, value) }

    /** Server runtime engine: dedicated Bun (default when bundled) or dedicated Node.js (APK-10b). */
    var runtimeEngine: RuntimeEngine
        get() = RuntimeEngine.fromId(preferences.getString(RUNTIME_ENGINE, RuntimeEngine.BUN.id))
        set(value) = preferences.edit { putString(RUNTIME_ENGINE, value.id) }

    private companion object {
        const val FILE = "app_settings"
        const val AUTO_UPDATE_GIT = "auto_update_git"
        const val RUNTIME_ENGINE = "runtime_engine"
    }
}
