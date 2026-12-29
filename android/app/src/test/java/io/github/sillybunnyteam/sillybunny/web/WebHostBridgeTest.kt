package io.github.sillybunnyteam.sillybunny.web

import android.content.Context
import android.net.Uri
import android.webkit.WebView
import androidx.test.core.app.ApplicationProvider
import io.github.sillybunnyteam.sillybunny.web.files.FolderFailure
import io.github.sillybunnyteam.sillybunny.web.files.FolderPart
import io.github.sillybunnyteam.sillybunny.web.files.FolderState
import org.json.JSONObject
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

    @Test
    fun syncsValidatedThemeBarAndRateLimitsAllowlistedHaptics() {
        val platform = FakeHostBridgePlatform()
        val themes = mutableListOf<HostThemeBar?>()
        val haptics = mutableListOf<HostHapticKind>()
        var now = 1000L
        val bridge = WebHostBridge(
            appContext = context,
            platform = platform,
            onBackTargetChanged = {},
            onReadyChanged = {},
            onThemeBarChanged = themes::add,
            onHaptic = haptics::add,
            clock = { now },
        )
        bridge.attach(WebView(context), app)
        val listener = requireNotNull(platform.listener)
        val replies = mutableListOf<String>()

        listener.onMessage("""{"t":"ready","doc":"d1"}""", appUri, true, replies::add)

        // Malformed or stale-doc themeBar messages are ignored.
        listener.onMessage("""{"t":"themeBar","doc":"old","dark":false,"color":"#fafafa"}""", appUri, true, replies::add)
        listener.onMessage("""{"t":"themeBar","doc":"d1","dark":false,"color":"not-a-color"}""", appUri, true, replies::add)
        listener.onMessage("""{"t":"themeBar","doc":"d1","dark":"yes","color":"#fafafa"}""", appUri, true, replies::add)
        assertTrue(themes.isEmpty())

        // Valid light and dark theme updates deduplicate and produce opaque ARGB.
        listener.onMessage("""{"t":"themeBar","doc":"d1","dark":false,"color":"#fafafa"}""", appUri, true, replies::add)
        listener.onMessage("""{"t":"themeBar","doc":"d1","dark":false,"color":"#FAFAFA"}""", appUri, true, replies::add)
        listener.onMessage("""{"t":"themeBar","doc":"d1","dark":true,"color":"#1e1e1e"}""", appUri, true, replies::add)
        // Header bar colours ride along; an incomplete or malformed header leaves them out.
        listener.onMessage(
            """{"t":"themeBar","doc":"d1","dark":false,"color":"#fafafa","header":{"color":"#ffffff","foreground":"#1e1e1e"}}""",
            appUri,
            true,
            replies::add,
        )
        listener.onMessage(
            """{"t":"themeBar","doc":"d1","dark":true,"color":"#1e1e1e","header":{"color":"#2e2e32","foreground":"bad"}}""",
            appUri,
            true,
            replies::add,
        )
        assertEquals(
            listOf(
                HostThemeBar(isDark = false, backgroundArgb = 0xFFFAFAFA.toInt()),
                HostThemeBar(isDark = true, backgroundArgb = 0xFF1E1E1E.toInt()),
                HostThemeBar(
                    isDark = false,
                    backgroundArgb = 0xFFFAFAFA.toInt(),
                    header = HostHeaderColors(backgroundArgb = 0xFFFFFFFF.toInt(), foregroundArgb = 0xFF1E1E1E.toInt()),
                ),
                HostThemeBar(isDark = true, backgroundArgb = 0xFF1E1E1E.toInt()),
            ),
            themes,
        )

        // Haptics enforce allowlist + 35ms rate limit.
        listener.onMessage("""{"t":"haptic","doc":"d1","kind":"unknown"}""", appUri, true, replies::add)
        listener.onMessage("""{"t":"haptic","doc":"d1","kind":"tap"}""", appUri, true, replies::add)
        now += 10L
        listener.onMessage("""{"t":"haptic","doc":"d1","kind":"confirm"}""", appUri, true, replies::add)
        now += 40L
        listener.onMessage("""{"t":"haptic","doc":"d1","kind":"confirm"}""", appUri, true, replies::add)
        now += 50L
        listener.onMessage("""{"t":"haptic","doc":"d1","kind":"reject"}""", appUri, true, replies::add)
        now += 50L
        listener.onMessage("""{"t":"haptic","doc":"d1","kind":"longPress"}""", appUri, true, replies::add)
        assertEquals(
            listOf(HostHapticKind.TAP, HostHapticKind.CONFIRM, HostHapticKind.REJECT, HostHapticKind.LONG_PRESS),
            haptics,
        )

        // Leaving the app origin resets themeBar back to null (default dark).
        bridge.onLeavingAppOrigin()
        assertEquals(null, themes.last())

        bridge.detach()
    }

    @Test
    fun sendShareDeliversOnlyToActiveReadyAppOriginDocument() {
        val platform = FakeHostBridgePlatform()
        val bridge = WebHostBridge(context, platform, {}, {})
        bridge.attach(WebView(context), app)
        val listener = requireNotNull(platform.listener)
        val replies = mutableListOf<String>()

        val textPayload = PendingSharePayload.Text("Shared prompt")
        val filePayload = PendingSharePayload.File("alice.png", "image/png", "iVBORw==")

        assertFalse(bridge.sendShare(textPayload))
        assertTrue(replies.isEmpty())

        listener.onMessage("""{"t":"ready","doc":"d1"}""", appUri, true, replies::add)
        assertTrue(bridge.sendShare(textPayload))
        assertTrue(bridge.sendShare(filePayload))
        assertEquals(2, replies.size)
        val first = org.json.JSONObject(replies[0])
        assertEquals("share", first.getString("t"))
        assertEquals("text", first.getString("kind"))
        assertEquals("Shared prompt", first.getString("text"))
        val second = org.json.JSONObject(replies[1])
        assertEquals("share", second.getString("t"))
        assertEquals("file", second.getString("kind"))
        assertEquals("alice.png", second.getString("fileName"))
        assertEquals("image/png", second.getString("mimeType"))
        assertEquals("iVBORw==", second.getString("base64"))

        // Leaving app origin (e.g. OpenRouter sign-in) blocks any further share delivery.
        bridge.onLeavingAppOrigin()
        assertFalse(bridge.sendShare(textPayload))
        assertEquals(2, replies.size)

        bridge.detach()
    }

    @Test
    fun restoresBridgeStateAndDeliveryAfterBfCacheByeAndReadyReHandshake() {
        val platform = FakeHostBridgePlatform()
        var backTarget = false
        var ready = false
        val themes = mutableListOf<HostThemeBar?>()
        val bridge = WebHostBridge(
            appContext = context,
            platform = platform,
            onBackTargetChanged = { backTarget = it },
            onReadyChanged = { ready = it },
            onThemeBarChanged = themes::add,
        )
        bridge.attach(WebView(context), app)
        val listener = requireNotNull(platform.listener)
        val firstReplies = mutableListOf<String>()
        val restoredReplies = mutableListOf<String>()

        listener.onMessage("""{"t":"ready","doc":"d1"}""", appUri, true, firstReplies::add)
        listener.onMessage("""{"t":"backState","doc":"d1","canDismiss":true}""", appUri, true, firstReplies::add)
        listener.onMessage("""{"t":"themeBar","doc":"d1","dark":false,"color":"#fafafa"}""", appUri, true, firstReplies::add)
        bridge.updateImeInset(240)
        assertTrue(ready)
        assertTrue(backTarget)
        assertEquals(listOf("""{"t":"imeInset","px":240}"""), firstReplies)

        listener.onMessage("""{"t":"bye","doc":"d1"}""", appUri, true, firstReplies::add)
        assertFalse(ready)
        assertFalse(backTarget)
        assertEquals(null, themes.last())
        assertFalse(bridge.sendShare(PendingSharePayload.Text("queued")))

        listener.onMessage("""{"t":"ready","doc":"d2"}""", appUri, true, restoredReplies::add)
        listener.onMessage("""{"t":"backState","doc":"d2","canDismiss":true}""", appUri, true, restoredReplies::add)
        listener.onMessage("""{"t":"themeBar","doc":"d2","dark":false,"color":"#fafafa"}""", appUri, true, restoredReplies::add)
        assertTrue(ready)
        assertTrue(backTarget)
        assertEquals(HostThemeBar(isDark = false, backgroundArgb = 0xFFFAFAFA.toInt()), themes.last())
        assertTrue(bridge.dispatchBack())
        assertTrue(bridge.sendShare(PendingSharePayload.Text("restored")))
        assertEquals(1, firstReplies.size)
        assertEquals("""{"t":"imeInset","px":240}""", restoredReplies[0])
        assertEquals("""{"t":"back"}""", restoredReplies[1])
        assertEquals("restored", org.json.JSONObject(restoredReplies[2]).getString("text"))

        bridge.detach()
    }

    @Test
    fun folderRequestsComeFromTheActiveDocumentAndEndWithIt() {
        val platform = FakeHostBridgePlatform()
        val requests = mutableListOf<HostFolderRequest>()
        val bridge = WebHostBridge(context, platform, {}, {}, onFolderRequest = requests::add)
        bridge.attach(WebView(context), app)
        val listener = requireNotNull(platform.listener)
        val replies = mutableListOf<String>()

        listener.onMessage("""{"t":"ready","doc":"d1"}""", appUri, true, replies::add)
        requests.clear()
        listener.onMessage("""{"t":"pickFolder","doc":"old"}""", appUri, true, replies::add)
        listener.onMessage("""{"t":"pickFolder","doc":"d1"}""", externalUri, true, replies::add)
        listener.onMessage("""{"t":"copyFolder","doc":"d1","part":"everything"}""", appUri, true, replies::add)
        assertTrue(requests.isEmpty())

        listener.onMessage("""{"t":"pickFolder","doc":"d1"}""", appUri, true, replies::add)
        listener.onMessage("""{"t":"copyFolder","doc":"d1","part":"account"}""", appUri, true, replies::add)
        listener.onMessage("""{"t":"copyFolder","doc":"d1","part":"extensions"}""", appUri, true, replies::add)
        listener.onMessage("""{"t":"releaseFolder","doc":"d1"}""", appUri, true, replies::add)
        assertEquals(
            listOf(
                HostFolderRequest.Pick,
                HostFolderRequest.Copy(FolderPart.ACCOUNT),
                HostFolderRequest.Copy(FolderPart.EXTENSIONS),
                HostFolderRequest.Release,
            ),
            requests,
        )

        requests.clear()
        listener.onMessage("""{"t":"bye","doc":"d1"}""", appUri, true, replies::add)
        assertEquals(listOf<HostFolderRequest>(HostFolderRequest.Abandon), requests)
        bridge.sendFolderState(FolderState.Cancelled)
        assertTrue("a page that is gone gets no answer", replies.isEmpty())
        bridge.detach()
    }

    @Test
    fun folderStatesAreSentToThePage() {
        val platform = FakeHostBridgePlatform()
        val bridge = WebHostBridge(context, platform, {}, {})
        bridge.attach(WebView(context), app)
        val replies = mutableListOf<JSONObject>()
        requireNotNull(platform.listener).onMessage("""{"t":"ready","doc":"d1"}""", appUri, true) { replies += JSONObject(it) }

        bridge.sendFolderState(FolderState.Picked("SillyTavern\u0000/\u0007data/default-user"))
        bridge.sendFolderState(FolderState.Copying(3, 40))
        bridge.sendFolderState(FolderState.Copied("/data/copy"))
        FolderFailure.entries.forEach { bridge.sendFolderState(FolderState.Failed(it)) }

        assertTrue(replies.all { it.getString("t") == "folder" })
        assertEquals("SillyTavern/data/default-user", replies[0].getString("name"))
        assertEquals(3 to 40, replies[1].getInt("done") to replies[1].getInt("total"))
        assertEquals("/data/copy", replies[2].getString("path"))
        assertEquals(listOf("notFound", "noExtensions", "several", "storage", "unreadable"), replies.drop(3).map { it.getString("reason") })
        bridge.detach()
    }
}
