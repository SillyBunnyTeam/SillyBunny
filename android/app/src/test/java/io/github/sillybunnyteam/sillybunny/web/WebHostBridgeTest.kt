package io.github.sillybunnyteam.sillybunny.web

import android.content.Context
import android.net.Uri
import android.webkit.WebView
import androidx.test.core.app.ApplicationProvider
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [29, 37])
class WebHostBridgeTest {
    private val context: Context = ApplicationProvider.getApplicationContext()
    private val app = WebAddress("sb-abcdefghijklmnopqrstuvwxyz").appOrigin(41_234)
    private val appUri: Uri = Uri.parse(app.url)
    private val externalUri: Uri = Uri.parse("https://openrouter.ai")

    private class FakeHostBridgePlatform : WebHostBridgePlatform {
        var installedOrigin: String? = null
        var listener: HostBridgeListener? = null
        var removeCount = 0
        var supported = true

        override fun loadScript(context: Context): String = "// test-bridge"

        override fun install(
            webView: WebView,
            origin: String,
            script: String,
            listener: HostBridgeListener,
        ): InstalledHostBridge? {
            if (!supported) return null
            installedOrigin = origin
            this.listener = listener
            return InstalledHostBridge {
                removeCount++
                this.listener = null
            }
        }
    }

    @Test
    fun rejectsCrossOriginSubframeMalformedAndStaleDocMessages() {
        val platform = FakeHostBridgePlatform()
        var backTarget = false
        var ready = false
        val bridge = WebHostBridge(context, platform, { backTarget = it }, { ready = it })
        bridge.attach(WebView(context), app)
        assertEquals(app.url, platform.installedOrigin)

        val replies = mutableListOf<String>()
        val listener = requireNotNull(platform.listener)

        // External origin and subframe messages are ignored.
        listener.onMessage("""{"t":"ready","doc":"d1"}""", externalUri, true, replies::add)
        listener.onMessage("""{"t":"ready","doc":"d1"}""", appUri, false, replies::add)
        assertFalse(ready)
        assertFalse(backTarget)

        // Malformed, oversized, or missing-doc payloads are ignored.
        listener.onMessage("not json", appUri, true, replies::add)
        listener.onMessage("""{"t":"ready"}""", appUri, true, replies::add)
        listener.onMessage("x".repeat(2048), appUri, true, replies::add)
        assertFalse(ready)

        // Valid main-frame app-origin ready activates the bridge.
        listener.onMessage("""{"t":"ready","doc":"d1"}""", appUri, true, replies::add)
        assertTrue(ready)

        // Back state from a different doc is ignored; matching doc updates state.
        listener.onMessage("""{"t":"backState","doc":"old","canDismiss":true}""", appUri, true, replies::add)
        assertFalse(backTarget)
        listener.onMessage("""{"t":"backState","doc":"d1","canDismiss":true}""", appUri, true, replies::add)
        assertTrue(backTarget)

        // Bye from an old doc does not tear down the active doc.
        listener.onMessage("""{"t":"bye","doc":"old"}""", appUri, true, replies::add)
        assertTrue(ready)
        assertTrue(backTarget)

        // Bye from the active doc resets ready and backTarget.
        listener.onMessage("""{"t":"bye","doc":"d1"}""", appUri, true, replies::add)
        assertFalse(ready)
        assertFalse(backTarget)
        assertTrue(replies.isEmpty())

        bridge.detach()
        assertEquals(1, platform.removeCount)
    }

    @Test
    fun dispatchesBackViaDocumentReplyProxyAndClearsStaleUnhandledState() {
        val platform = FakeHostBridgePlatform()
        var backTarget = false
        val bridge = WebHostBridge(context, platform, { backTarget = it }, {})
        bridge.attach(WebView(context), app)
        val listener = requireNotNull(platform.listener)
        val replies = mutableListOf<String>()

        assertFalse(bridge.dispatchBack())

        listener.onMessage("""{"t":"ready","doc":"d1"}""", appUri, true, replies::add)
        assertFalse(bridge.dispatchBack())

        listener.onMessage("""{"t":"backState","doc":"d1","canDismiss":true}""", appUri, true, replies::add)
        assertTrue(backTarget)
        assertTrue(bridge.dispatchBack())
        assertEquals(listOf("""{"t":"back"}"""), replies)

        // If the page reports unhandled, native stops intercepting Back.
        listener.onMessage("""{"t":"backResult","doc":"d1","handled":false}""", appUri, true, replies::add)
        assertFalse(backTarget)
        assertFalse(bridge.dispatchBack())

        bridge.detach()
    }

    @Test
    fun clampsDeduplicatesAndReplaysImeInsetsAfterReady() {
        val platform = FakeHostBridgePlatform()
        var ready = false
        val bridge = WebHostBridge(context, platform, {}, { ready = it })
        bridge.attach(WebView(context), app)
        val listener = requireNotNull(platform.listener)
        val replies = mutableListOf<String>()

        // Inset before ready is buffered and replayed once ready arrives.
        bridge.updateImeInset(312)
        assertTrue(replies.isEmpty())

        listener.onMessage("""{"t":"ready","doc":"d1"}""", appUri, true, replies::add)
        assertTrue(ready)
        assertEquals(listOf("""{"t":"imeInset","px":312}"""), replies)

        // Duplicate values are skipped; out-of-range values are clamped.
        bridge.updateImeInset(312)
        bridge.updateImeInset(-50)
        bridge.updateImeInset(99_999)
        assertEquals(
            listOf("""{"t":"imeInset","px":312}""", """{"t":"imeInset","px":0}""", """{"t":"imeInset","px":4096}"""),
            replies,
        )

        // Leaving the app origin clears ready so external origins receive no messages.
        bridge.onLeavingAppOrigin()
        assertFalse(ready)
        bridge.updateImeInset(200)
        assertEquals(3, replies.size)

        bridge.detach()
    }
}
