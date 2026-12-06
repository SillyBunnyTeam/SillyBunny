package io.github.sillybunnyteam.sillybunny.web

import android.content.ComponentCallbacks2

/**
 * Which `onTrimMemory` levels justify dropping caches that the next foreground start needs again.
 *
 * `TRIM_MEMORY_UI_HIDDEN` is not pressure. The system sends it each time the user leaves the app or the
 * screen turns off, so clearing caches for it makes every return refetch and decode its assets. Since API 34
 * an app is told only about `UI_HIDDEN` and `TRIM_MEMORY_BACKGROUND`; the `RUNNING_*` levels still arrive on
 * API 29 to 33. `BACKGROUND` and above mean that the process is on the LRU list and may be killed.
 */
@Suppress("DEPRECATION")
internal object MemoryPressure {
    fun shouldClearWebCache(level: Int): Boolean =
        level == ComponentCallbacks2.TRIM_MEMORY_RUNNING_CRITICAL || level >= ComponentCallbacks2.TRIM_MEMORY_BACKGROUND

    /**
     * The server's trim empties its static compression and manifest caches, which cost CPU to rebuild, so it
     * follows the same rule. `RUNNING_LOW` also counts: the process is still in use but memory is short.
     */
    fun shouldTrimServer(level: Int): Boolean =
        level == ComponentCallbacks2.TRIM_MEMORY_RUNNING_LOW || shouldClearWebCache(level)

    /**
     * The server runs under a foreground service, so the process is not on the LRU list and `BACKGROUND` does
     * not arrive while it runs. On API 34 and later nothing else reports pressure, so an app that stays hidden
     * this long trims the server once. A short absence (another app for a moment, the screen off and on) ends
     * before the delay and keeps the caches.
     */
    fun trimsServerAfterStayingHidden(level: Int): Boolean = level == ComponentCallbacks2.TRIM_MEMORY_UI_HIDDEN

    const val HIDDEN_SERVER_TRIM_DELAY_MILLIS = 60_000L
}
