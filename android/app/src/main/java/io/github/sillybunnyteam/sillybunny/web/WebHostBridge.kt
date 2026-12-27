package io.github.sillybunnyteam.sillybunny.web

import android.content.Context
import android.net.Uri
import android.os.SystemClock
import android.webkit.WebView
import androidx.annotation.MainThread
import androidx.webkit.WebMessageCompat
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import io.github.sillybunnyteam.sillybunny.web.files.FolderFailure
import io.github.sillybunnyteam.sillybunny.web.files.FolderPart
import io.github.sillybunnyteam.sillybunny.web.files.FolderState
import org.json.JSONException
import org.json.JSONObject

/**
 * System bar appearance and opaque backdrop color requested by the active SillyBunny web theme, and the colours of the
 * web UI's header bar, which the app's own title bar takes. A page from an older checkout sends no header colours.
 */
internal data class HostThemeBar(
    val isDark: Boolean,
    val backgroundArgb: Int,
    val header: HostHeaderColors? = null,
)

/** The web UI's header bar background and text colours, both opaque ARGB. */
internal data class HostHeaderColors(val backgroundArgb: Int, val foregroundArgb: Int)

/** Subtle, allowlisted haptic cues forwarded from the web UI to Android's HapticFeedbackConstants. */
internal enum class HostHapticKind {
    TAP,
    CONFIRM,
    REJECT,
    LONG_PRESS,
}

/** What the web UI asks for when it imports a SillyTavern folder. */
internal sealed interface HostFolderRequest {
    data object Pick : HostFolderRequest
    data class Copy(val part: FolderPart) : HostFolderRequest

    data object Release : HostFolderRequest

    /** The page is gone. */
    data object Abandon : HostFolderRequest
}

/** Receives text messages from the document-start host script; [reply] is document-bound. */
internal fun interface HostBridgeListener {
    fun onMessage(text: String, sourceOrigin: Uri, isMainFrame: Boolean, reply: (String) -> Unit)
}

/** Removes an installed [WebHostBridge] listener and document-start script. */
internal fun interface InstalledHostBridge {
    fun remove()
}

/** Seam around `WebViewCompat` so [WebHostBridge] and [WebShell] stay unit-testable under Robolectric. */
internal interface WebHostBridgePlatform {
    fun loadScript(context: Context): String

    /**
     * Registers the origin-pinned message listener and document-start script on [webView] for
     * [origin] only. Returns null when the WebView provider lacks the required features or refuses them.
     */
    fun install(
        webView: WebView,
        origin: String,
        script: String,
        listener: HostBridgeListener,
    ): InstalledHostBridge?
}

internal object AndroidWebHostBridgePlatform : WebHostBridgePlatform {
    const val BRIDGE_NAME = "sillybunnyHost"
    const val SCRIPT_ASSET = "web/shell-bridge.js"

    @Volatile
    private var cachedScript: String? = null

    override fun loadScript(context: Context): String =
        cachedScript ?: context.assets.open(SCRIPT_ASSET).bufferedReader().use { it.readText() }
            .also { cachedScript = it }

    override fun install(
        webView: WebView,
        origin: String,
        script: String,
        listener: HostBridgeListener,
    ): InstalledHostBridge? {
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER) ||
            !WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)
        ) {
            return null
        }
        val rules = setOf(origin)
        try {
            WebViewCompat.addWebMessageListener(webView, BRIDGE_NAME, rules) { _, message, sourceOrigin, isMainFrame, reply ->
                if (message.type != WebMessageCompat.TYPE_STRING) return@addWebMessageListener
                val text = message.data ?: return@addWebMessageListener
                listener.onMessage(text, sourceOrigin, isMainFrame) { payload -> reply.postMessage(payload) }
            }
        } catch (_: IllegalArgumentException) {
            return null
        } catch (_: UnsupportedOperationException) {
            return null
        } catch (_: LinkageError) {
            return null
        }
        val scriptHandle = try {
            WebViewCompat.addDocumentStartJavaScript(webView, script, rules)
        } catch (_: IllegalArgumentException) {
            null
        } catch (_: UnsupportedOperationException) {
            null
        } catch (_: LinkageError) {
            null
        }
        if (scriptHandle == null) {
            runCatching { WebViewCompat.removeWebMessageListener(webView, BRIDGE_NAME) }
            return null
        }
        return InstalledHostBridge {
            runCatching { scriptHandle.remove() }
            runCatching { WebViewCompat.removeWebMessageListener(webView, BRIDGE_NAME) }
        }
    }
}

/**
 * Origin-pinned, zero-`addJavascriptInterface` host bridge between [WebShell] and SillyBunny's
 * top-level web document (Back gesture dismissal and host IME keyboard insets).
 *
 * Security invariants:
 * - Installed only for the exact app origin (`setOf(app.url)`).
 * - Drops every message whose `isMainFrame` is false or whose `sourceOrigin` does not match [app].
 * - Tracks per-document identity (`doc` from `ready` / `bye`) so stale messages from an unloading
 *   document cannot overwrite state of a newly loaded document, and native -> web messages travel
 *   strictly over the document-bound `JavaScriptReplyProxy` (never `evaluateJavascript`).
 */
@MainThread
internal class WebHostBridge(
    private val appContext: Context,
    private val platform: WebHostBridgePlatform = AndroidWebHostBridgePlatform,
    private val onBackTargetChanged: (Boolean) -> Unit,
    private val onReadyChanged: (Boolean) -> Unit,
    private val onThemeBarChanged: (HostThemeBar?) -> Unit = {},
    private val onHaptic: (HostHapticKind) -> Unit = {},
    private val onFolderRequest: (HostFolderRequest) -> Unit = {},
    private val clock: () -> Long = SystemClock::elapsedRealtime,
) {
    private var app: AppOrigin? = null
    private var installed: InstalledHostBridge? = null
    private var activeDoc: String? = null
    private var replyProxy: ((String) -> Unit)? = null
    private var hasBackTarget = false
    private var ready = false
    private var themeBar: HostThemeBar? = null
    private var lastHapticAtMs = Long.MIN_VALUE
    private var lastImeInsetPx = 0
    private var lastDeliveredImeInsetPx: Int? = null

    fun attach(webView: WebView, app: AppOrigin) {
        detach()
        this.app = app
        val script = try {
            platform.loadScript(appContext)
        } catch (_: Exception) {
            return
        }
        installed = platform.install(webView, app.url, script, ::onMessage)
    }

    /** Clears active document state immediately when the main frame navigates to a non-app origin. */
    fun onLeavingAppOrigin() {
        onFolderRequest(HostFolderRequest.Abandon)
        activeDoc = null
        replyProxy = null
        lastDeliveredImeInsetPx = null
        setBackTarget(false)
        setThemeBar(null)
        setReady(false)
    }

    /** Sends a single Back gesture request to the active app document; false if nothing is open or ready. */
    fun dispatchBack(): Boolean {
        val reply = replyProxy
        if (!hasBackTarget || reply == null) {
            setBackTarget(false)
            return false
        }
        reply(BACK_MESSAGE)
        return true
    }

    /** Forwards the current host IME bottom overlap in CSS px to the active app document. */
    fun updateImeInset(cssPx: Int) {
        val clamped = cssPx.coerceIn(0, MAX_INSET_PX)
        lastImeInsetPx = clamped
        deliverImeInsetIfReady(force = false)
    }

    /** Delivers a validated Android share payload strictly to the active app-origin document. */
    fun sendShare(payload: PendingSharePayload): Boolean {
        val reply = replyProxy ?: return false
        if (!ready) return false
        val json = JSONObject().put("t", "share")
        when (payload) {
            is PendingSharePayload.Text -> {
                json.put("kind", "text")
                json.put("text", payload.text)
            }
            is PendingSharePayload.File -> {
                json.put("kind", "file")
                json.put("fileName", payload.fileName)
                json.put("mimeType", payload.mimeType)
                json.put("base64", payload.base64)
            }
        }
        reply(json.toString())
        return true
    }

    /** Answers the folder request of the active app document. */
    fun sendFolderState(state: FolderState) {
        val reply = replyProxy ?: return
        val json = JSONObject().put("t", "folder")
        when (state) {
            is FolderState.Picked -> json.put("state", "picked").put("name", state.name.takeLast(MAX_FOLDER_NAME_CHARS))
            FolderState.Cancelled -> json.put("state", "cancelled")
            is FolderState.Copying -> json.put("state", "copying").put("done", state.done).put("total", state.total)
            is FolderState.Copied -> json.put("state", "copied").put("path", state.path)
            is FolderState.Failed -> json.put("state", "failed").put(
                "reason",
                when (state.reason) {
                    FolderFailure.NOT_FOUND -> "notFound"
                    FolderFailure.SEVERAL -> "several"
                    FolderFailure.STORAGE -> "storage"
                    FolderFailure.UNREADABLE -> "unreadable"
                },
            )
        }
        reply(json.toString())
    }

    fun detach() {
        onFolderRequest(HostFolderRequest.Abandon)
        installed?.remove()
        installed = null
        app = null
        activeDoc = null
        replyProxy = null
        lastDeliveredImeInsetPx = null
        setBackTarget(false)
        setThemeBar(null)
        setReady(false)
    }

    private fun onMessage(text: String, sourceOrigin: Uri, isMainFrame: Boolean, reply: (String) -> Unit) {
        val currentApp = app ?: return
        if (!isMainFrame || !WebNavigationPolicy.isAppUrl(sourceOrigin, currentApp)) return
        if (text.length > MAX_MESSAGE_CHARS) return
        val json = try {
            JSONObject(text)
        } catch (_: JSONException) {
            return
        }
        val doc = json.optString("doc").takeIf { it.isNotEmpty() && it.length <= MAX_DOC_CHARS } ?: return
        when (json.optString("t")) {
            "ready" -> {
                onFolderRequest(HostFolderRequest.Abandon)
                activeDoc = doc
                replyProxy = reply
                lastDeliveredImeInsetPx = null
                setBackTarget(false)
                setReady(true)
                if (lastImeInsetPx > 0) {
                    deliverImeInsetIfReady(force = true)
                }
            }
            "bye" -> {
                if (doc == activeDoc) {
                    onLeavingAppOrigin()
                }
            }
            "backState" -> {
                if (doc != activeDoc) return
                if (json.has("canDismiss") && json.opt("canDismiss") is Boolean) {
                    setBackTarget(json.optBoolean("canDismiss"))
                }
            }
            "backResult" -> {
                if (doc != activeDoc) return
                if (json.has("handled") && json.opt("handled") == false) {
                    setBackTarget(false)
                }
            }
            "themeBar" -> {
                if (doc != activeDoc) return
                val isDark = json.opt("dark") as? Boolean ?: return
                val colorHex = json.opt("color") as? String ?: return
                val argb = parseOpaqueHexColor(colorHex) ?: return
                val header = (json.opt("header") as? JSONObject)?.let { header ->
                    val background = (header.opt("color") as? String)?.let(::parseOpaqueHexColor)
                    val foreground = (header.opt("foreground") as? String)?.let(::parseOpaqueHexColor)
                    if (background != null && foreground != null) HostHeaderColors(background, foreground) else null
                }
                setThemeBar(HostThemeBar(isDark = isDark, backgroundArgb = argb, header = header))
            }
            "haptic" -> {
                if (doc != activeDoc) return
                val kind = when (json.opt("kind") as? String) {
                    "tap" -> HostHapticKind.TAP
                    "confirm" -> HostHapticKind.CONFIRM
                    "reject" -> HostHapticKind.REJECT
                    "longPress" -> HostHapticKind.LONG_PRESS
                    else -> return
                }
                val now = clock()
                if (lastHapticAtMs != Long.MIN_VALUE && now - lastHapticAtMs < MIN_HAPTIC_INTERVAL_MS) return
                lastHapticAtMs = now
                onHaptic(kind)
            }
            "pickFolder" -> if (doc == activeDoc) onFolderRequest(HostFolderRequest.Pick)
            "copyFolder" -> {
                if (doc != activeDoc) return
                val part = when (json.opt("part") as? String) {
                    "account" -> FolderPart.ACCOUNT
                    "extensions" -> FolderPart.EXTENSIONS
                    else -> return
                }
                onFolderRequest(HostFolderRequest.Copy(part))
            }
            "releaseFolder" -> if (doc == activeDoc) onFolderRequest(HostFolderRequest.Release)
        }
    }

    private fun deliverImeInsetIfReady(force: Boolean) {
        val reply = replyProxy ?: return
        if (!ready) return
        if (!force && lastDeliveredImeInsetPx == lastImeInsetPx) return
        lastDeliveredImeInsetPx = lastImeInsetPx
        reply("""{"t":"imeInset","px":$lastImeInsetPx}""")
    }

    private fun setBackTarget(value: Boolean) {
        if (hasBackTarget == value) return
        hasBackTarget = value
        onBackTargetChanged(value)
    }

    private fun setThemeBar(value: HostThemeBar?) {
        if (themeBar == value) return
        themeBar = value
        onThemeBarChanged(value)
    }

    private fun setReady(value: Boolean) {
        if (ready == value) return
        ready = value
        onReadyChanged(value)
    }

    private companion object {
        const val MAX_MESSAGE_CHARS = 1024
        const val MAX_DOC_CHARS = 64
        const val MAX_INSET_PX = 4096
        const val MIN_HAPTIC_INTERVAL_MS = 35L
        const val MAX_FOLDER_NAME_CHARS = 200
        const val BACK_MESSAGE = """{"t":"back"}"""
        val HEX_COLOR = Regex("^#[0-9a-fA-F]{6}$")

        fun parseOpaqueHexColor(hex: String): Int? {
            if (!HEX_COLOR.matches(hex)) return null
            val rgb = hex.substring(1).toIntOrNull(16) ?: return null
            return (0xFF shl 24) or rgb
        }
    }
}
