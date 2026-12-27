package io.github.sillybunnyteam.sillybunny.settings

import android.content.Context
import androidx.test.core.app.ApplicationProvider
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.flow.toList
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.yield
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner

@RunWith(RobolectricTestRunner::class)
class AppSettingsTest {
    private val context = ApplicationProvider.getApplicationContext<Context>()

    @Test
    fun gitAutoUpdateDefaultsOnAndPersists() {
        assertTrue(AppSettings(context).autoUpdateGit)
        AppSettings(context).autoUpdateGit = false
        assertFalse(AppSettings(context).autoUpdateGit)
        AppSettings(context).autoUpdateGit = true
        assertTrue(AppSettings(context).autoUpdateGit)
    }

    @Test
    fun titleBarDefaultsOnAndPersists() {
        assertTrue(AppSettings(context).showTitleBar)
        AppSettings(context).showTitleBar = false
        assertFalse(AppSettings(context).showTitleBar)
        AppSettings(context).showTitleBar = true
        assertTrue(AppSettings(context).showTitleBar)
    }

    @Test
    fun titleBarUpdatesReportTheCurrentValueAndEveryChangeFromAnyInstance() = runBlocking {
        val seen = mutableListOf<Boolean>()
        val settings = AppSettings(context)
        val collector = launch(start = CoroutineStart.UNDISPATCHED) { settings.showTitleBarUpdates().toList(seen) }
        // The flow's producer starts on the next turn of the loop and reads the value when it does.
        yield()
        for (value in listOf(false, false, true)) {
            AppSettings(context).showTitleBar = value
            yield()
        }
        collector.cancelAndJoin()
        assertEquals(listOf(true, false, true), seen)
    }

    @Test
    fun fullScreenDefaultsOffPersistsAndLeavesTheTitleBarSettingAlone() {
        AppSettings(context).showTitleBar = true
        assertFalse(AppSettings(context).fullScreen)
        AppSettings(context).fullScreen = true
        assertTrue(AppSettings(context).fullScreen)
        assertTrue(AppSettings(context).showTitleBar)
        AppSettings(context).fullScreen = false
        assertFalse(AppSettings(context).fullScreen)
    }

    @Test
    fun fullScreenUpdatesReportOnlyItsOwnChanges() = runBlocking {
        val seen = mutableListOf<Boolean>()
        val settings = AppSettings(context)
        val collector = launch(start = CoroutineStart.UNDISPATCHED) { settings.fullScreenUpdates().toList(seen) }
        yield()
        AppSettings(context).showTitleBar = false
        yield()
        AppSettings(context).fullScreen = true
        yield()
        AppSettings(context).fullScreen = false
        yield()
        collector.cancelAndJoin()
        assertEquals(listOf(false, true, false), seen)
    }

    @Test
    fun runtimeEngineDefaultsToBunAndPersistsNodeSelection() {
        assertEquals(RuntimeEngine.BUN, AppSettings(context).runtimeEngine)
        AppSettings(context).runtimeEngine = RuntimeEngine.NODE
        assertEquals(RuntimeEngine.NODE, AppSettings(context).runtimeEngine)
        AppSettings(context).runtimeEngine = RuntimeEngine.BUN
        assertEquals(RuntimeEngine.BUN, AppSettings(context).runtimeEngine)
    }
}
