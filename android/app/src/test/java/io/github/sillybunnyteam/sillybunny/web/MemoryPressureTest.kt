package io.github.sillybunnyteam.sillybunny.web

import android.content.ComponentCallbacks2
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

@Suppress("DEPRECATION")
class MemoryPressureTest {
    private val clearing = listOf(
        ComponentCallbacks2.TRIM_MEMORY_RUNNING_CRITICAL,
        ComponentCallbacks2.TRIM_MEMORY_BACKGROUND,
        ComponentCallbacks2.TRIM_MEMORY_MODERATE,
        ComponentCallbacks2.TRIM_MEMORY_COMPLETE,
    )

    @Test
    fun leavingTheAppIsNotPressureForTheWebViewCache() {
        assertFalse(MemoryPressure.shouldClearWebCache(ComponentCallbacks2.TRIM_MEMORY_UI_HIDDEN))
        assertFalse(MemoryPressure.shouldClearWebCache(ComponentCallbacks2.TRIM_MEMORY_RUNNING_MODERATE))
        assertFalse(MemoryPressure.shouldClearWebCache(ComponentCallbacks2.TRIM_MEMORY_RUNNING_LOW))
    }

    @Test
    fun realPressureClearsTheWebViewCache() {
        clearing.forEach { assertTrue("level $it", MemoryPressure.shouldClearWebCache(it)) }
    }

    @Test
    fun leavingTheAppDoesNotTrimTheServer() {
        assertFalse(MemoryPressure.shouldTrimServer(ComponentCallbacks2.TRIM_MEMORY_UI_HIDDEN))
        assertFalse(MemoryPressure.shouldTrimServer(ComponentCallbacks2.TRIM_MEMORY_RUNNING_MODERATE))
    }

    @Test
    fun realPressureTrimsTheServerAndRunningLowCountsToo() {
        assertTrue(MemoryPressure.shouldTrimServer(ComponentCallbacks2.TRIM_MEMORY_RUNNING_LOW))
        clearing.forEach { assertTrue("level $it", MemoryPressure.shouldTrimServer(it)) }
    }

    @Test
    fun onlyStayingHiddenStartsTheDelayedServerTrim() {
        assertTrue(MemoryPressure.trimsServerAfterStayingHidden(ComponentCallbacks2.TRIM_MEMORY_UI_HIDDEN))
        (clearing + ComponentCallbacks2.TRIM_MEMORY_RUNNING_LOW + ComponentCallbacks2.TRIM_MEMORY_RUNNING_MODERATE)
            .forEach { assertFalse("level $it", MemoryPressure.trimsServerAfterStayingHidden(it)) }
        // Long enough that a glance at another app or a screen lock keeps the server's caches.
        assertTrue(MemoryPressure.HIDDEN_SERVER_TRIM_DELAY_MILLIS >= 30_000L)
    }

    @Test
    fun onlyTheCriticalRunningLevelIsExactAndBackgroundIsAThreshold() {
        // 15 is RUNNING_CRITICAL; the levels above it up to UI_HIDDEN (20) are not pressure.
        assertFalse(MemoryPressure.shouldClearWebCache(16))
        assertFalse(MemoryPressure.shouldClearWebCache(19))
        assertTrue(MemoryPressure.shouldClearWebCache(41))
    }
}
