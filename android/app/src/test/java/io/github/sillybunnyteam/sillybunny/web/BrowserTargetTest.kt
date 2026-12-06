package io.github.sillybunnyteam.sillybunny.web

import android.content.ComponentName
import org.junit.Assert.assertEquals
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner

/** [BrowserTarget.choose] over component lists; `ComponentName` needs the Robolectric runtime. */
@RunWith(RobolectricTestRunner::class)
class BrowserTargetTest {
    private val chrome = ComponentName("com.android.chrome", "com.google.android.apps.chrome.Main")
    private val firefox = ComponentName("org.mozilla.firefox", "org.mozilla.gecko.BrowserApp")
    private val shady = ComponentName("com.example.shady", "com.example.shady.LocalhostLink")
    private val resolver = ComponentName("android", "com.android.internal.app.ResolverActivity")

    @Test
    fun theDefaultBrowserGetsTheHandoff() {
        val target = BrowserTarget.choose(
            defaultHandler = firefox,
            webHandlers = listOf(chrome, firefox),
            uriHandlers = listOf(shady, chrome, firefox),
        )
        assertEquals(BrowserTarget.Browser(firefox.packageName), target)
    }

    @Test
    fun anAppThatOnlyClaimsTheLocalhostHostIsNeverATarget() {
        val target = BrowserTarget.choose(
            defaultHandler = null,
            webHandlers = listOf(chrome),
            uriHandlers = listOf(shady, chrome),
        )
        assertEquals(BrowserTarget.Browser(chrome.packageName), target)
    }

    @Test
    fun theSystemResolverIsNotADefaultBrowser() {
        val target = BrowserTarget.choose(
            defaultHandler = resolver,
            webHandlers = listOf(chrome, firefox),
            uriHandlers = listOf(shady, chrome, firefox),
        )
        assertEquals(BrowserTarget.AnyBrowser(packages = listOf(chrome.packageName, firefox.packageName)), target)
    }

    @Test
    fun aDefaultThatCannotTakeTheHandoffIsNotUsed() {
        val target = BrowserTarget.choose(
            defaultHandler = firefox,
            webHandlers = listOf(chrome, firefox),
            uriHandlers = listOf(shady, chrome),
        )
        assertEquals(BrowserTarget.Browser(chrome.packageName), target)
    }

    @Test
    fun severalBrowsersWithoutADefaultAreOfferedByPackage() {
        val target = BrowserTarget.choose(
            defaultHandler = null,
            webHandlers = listOf(chrome, firefox),
            uriHandlers = listOf(chrome, firefox),
        )
        assertEquals(BrowserTarget.AnyBrowser(packages = listOf(chrome.packageName, firefox.packageName)), target)
    }

    @Test
    fun withoutABrowserNothingIsTargeted() {
        assertEquals(BrowserTarget.None, BrowserTarget.choose(null, emptyList(), listOf(shady)))
        assertEquals(BrowserTarget.None, BrowserTarget.choose(chrome, listOf(chrome), emptyList()))
        assertEquals(BrowserTarget.None, BrowserTarget.choose(null, emptyList(), emptyList()))
    }

    @Test
    fun aBrowserWithSeveralActivitiesCountsOnce() {
        val second = ComponentName(chrome.packageName, "com.google.android.apps.chrome.Other")
        val target = BrowserTarget.choose(
            defaultHandler = null,
            webHandlers = listOf(chrome, second),
            uriHandlers = listOf(chrome, second),
        )
        assertEquals(BrowserTarget.Browser(chrome.packageName), target)
    }
}
