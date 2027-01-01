package io.github.sillybunnyteam.sillybunny.web

import android.annotation.SuppressLint
import android.content.ComponentCallbacks2
import android.content.Context
import android.content.MutableContextWrapper
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.net.Uri
import android.net.http.SslError
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.Message
import android.os.SystemClock
import android.util.Log
import android.view.HapticFeedbackConstants
import android.view.View
import android.view.ViewGroup
import android.webkit.ConsoleMessage
import android.webkit.GeolocationPermissions
import android.webkit.JsPromptResult
import android.webkit.JsResult
import android.webkit.PermissionRequest
import android.webkit.RenderProcessGoneDetail
import android.webkit.SslErrorHandler
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.annotation.MainThread
import androidx.annotation.VisibleForTesting
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.core.content.ContextCompat
import androidx.core.net.toUri
import androidx.lifecycle.VIEW_MODEL_STORE_OWNER_KEY
import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.ViewModelStore
import androidx.lifecycle.ViewModelStoreOwner
import androidx.lifecycle.viewmodel.CreationExtras
import io.github.sillybunnyteam.sillybunny.BuildConfig
import io.github.sillybunnyteam.sillybunny.R
import io.github.sillybunnyteam.sillybunny.server.LaunchSession
import io.github.sillybunnyteam.sillybunny.web.files.FolderImport
import java.util.Locale
import java.util.WeakHashMap

/**
 * Owns the app WebView for [WebScreen]. All members are main-thread only unless noted.
 *
 * Lifetime: the shell is retained by an activity-scoped `ViewModel` ([WebShellHolder]), so activity
 * recreation for a configuration change keeps the same WebView, page, history, open dialog, fullscreen
 * view and pending callbacks; nothing reloads. The WebView is built on a [MutableContextWrapper] whose
 * base is the application context, so the provider never binds an Activity that later goes stale; the
 * base becomes the current Activity only while the view is mounted in that Activity's window. The
 * WebView is destroyed when the shell is released, when [bind] receives a different [LaunchSession] or
 * [WebAddress], and after renderer death (a fresh WebView replaces it).
 *
 * Origin: pages load from the per-install web origin `http://<label>.localhost:<port>` ([WebAddress]),
 * never from the server's native address [LaunchSession.origin]. The launch cookie is set for that origin
 * only, so it is host-only on the label.
 *
 * Hook order, as `WebIntegrations.kt` documents: [WebDownloads.attach] before the first load, then the
 * launch cookie, then `origin/` once the cookie callback reports success; navigations are offered to
 * [WebDownloads.handleNavigation] before routing, but only while the main frame shows the app origin;
 * teardown calls [WebFileChooser.cancelPending] and [WebDownloads.detach] before the WebView is destroyed.
 * The [WebDownloads] attached to a WebView serves it for its whole life; the latest [WebFileChooser]
 * passed to [bind] serves new chooser requests.
 *
 * OpenRouter sign-in: the frontend's navigation to [openRouter]`/auth` with the app's
 * own `callback_url` loads in this WebView, and so do the provider's own navigations while its page is
 * shown; everything else external still goes to `ACTION_VIEW`. The provider's redirect back to
 * `/callback/openrouter` is a cross-site navigation, which does not carry the `SameSite=Strict` launch
 * cookie, so the shell cancels it and loads the URL that the server's callback route leads to itself. The
 * provider page gets no bridge, downloads, file chooser or permissions: those serve the app origin only.
 */
internal class WebShell(
    appContext: Context,
    private val platform: WebShellPlatform = AndroidWebShellPlatform,
    private val permissionPolicy: WebPermissionPolicy = WebPermissionPolicy.DEFAULT,
    private val clock: () -> Long = SystemClock::elapsedRealtime,
    /** The OpenRouter origin whose sign-in may load in-app; device tests pass a fixture origin. */
    private val openRouter: Uri = WebNavigationPolicy.OPENROUTER_ORIGIN.toUri(),
    private val staticAssets: StaticAssetInterceptor? = StaticAssetInterceptor.forContext(appContext),
    hostBridgePlatform: WebHostBridgePlatform = AndroidWebHostBridgePlatform,
    private val hostImeSupported: () -> Boolean = WebHostInsets::isSupported,
) {
    private val appContext: Context = appContext.applicationContext

    /** Increments whenever the shell switches to a different WebView instance. */
    var generation by mutableIntStateOf(0)
        private set

    /** True when the cookie could not be set or the renderer keeps dying; [retry] starts over. */
    var loadFailed by mutableStateOf(false)
        private set

    var canGoBack by mutableStateOf(false)
        private set

    /** True when the loaded SillyBunny document has an open overlay/sheet/dialog/subpage Back can close. */
    var hasWebBackTarget by mutableStateOf(false)
        private set

    /** True once the origin-pinned host bridge reported ready for the active SillyBunny document. */
    var hostBridgeReady by mutableStateOf(false)
        private set

    /** Dynamic system-bar appearance and backdrop color synced from the active SillyBunny theme. */
    var hostThemeBar by mutableStateOf<HostThemeBar?>(null)
        @VisibleForTesting(otherwise = VisibleForTesting.PRIVATE) internal set

    private var inExternalSignIn by mutableStateOf(false)

    /** True when the active app document consumes native host IME insets without resizing the WebView. */
    val handlesHostImeInsets: Boolean
        get() = hostBridgeReady && !inExternalSignIn && hostImeSupported()

    var fullscreen by mutableStateOf<FullscreenView?>(null)
        private set

    var dialog by mutableStateOf<JsDialog?>(null)
        private set

    var permissionRequest by mutableStateOf<PendingPermission?>(null)
        private set

    var versionWarning by mutableStateOf<VersionWarning?>(null)
        private set

    var webView: WebView? = null
        private set

    var session: LaunchSession? = null
        private set

    var address: WebAddress? = null
        private set

    /** The exact origin of the current session's pages; null before the first [bind]. */
    var appOrigin: AppOrigin? = null
        private set

    var isReleased = false
        private set

    private val handler = Handler(Looper.getMainLooper())
    private var contextWrapper: MutableContextWrapper? = null
    private var container: ViewGroup? = null
    private var fileChooser: WebFileChooser = NoWebFileChooser
    private var requestedDownloads: WebDownloads = NoWebDownloads
    private var attachedDownloads: WebDownloads = NoWebDownloads
    private val popups = mutableSetOf<WebView>()
    private val rendererDeaths = ArrayDeque<Long>()
    private var paused = false
    private var clearHistoryOnFirstLoad = false

    /** Set when the frontend started the OpenRouter sign-in in-app; cleared once the app origin loads again. */
    @Volatile
    private var openRouterArmed = false

    private val folderImport = FolderImport(this.appContext, report = { hostBridge.sendFolderState(it) })

    private val hostBridge = WebHostBridge(
        appContext = this.appContext,
        platform = hostBridgePlatform,
        onBackTargetChanged = { hasWebBackTarget = it },
        onReadyChanged = { hostBridgeReady = it },
        onThemeBarChanged = { hostThemeBar = it },
        onHaptic = ::performHostHaptic,
        onFolderRequest = ::onFolderRequest,
        clock = clock,
    )

    init {
        val provider = platform.currentWebViewPackage(this.appContext)
        val major = WebViewVersion.parseMajor(provider?.versionName)
        if (WebViewVersion.isBelowMinimum(major)) {
            versionWarning = VersionWarning(major!!, provider?.packageName)
        }
    }

    /** Shows [session] on [address]'s web origin; called on every composition, so it only acts on changes. */
    fun bind(session: LaunchSession, address: WebAddress, fileChooser: WebFileChooser, downloads: WebDownloads) {
        check(!isReleased) { "released" }
        this.fileChooser = fileChooser
        requestedDownloads = downloads
        if (session == this.session && address == this.address) return
        teardownWebView()
        this.session = session
        this.address = address
        val app = address.appOrigin(session.port)
        appOrigin = app
        LaunchCookieContainment.app = app
        LaunchCookieContainment.staticAssets = staticAssets
        rendererDeaths.clear()
        startWebView()
    }

    /** Puts the current WebView into [container], an Activity-window view. */
    fun mount(container: ViewGroup) {
        this.container = container
        val view = webView ?: return
        val parent = view.parent as? ViewGroup
        // Switch the base before the view reaches the new window, and only while it is detached.
        if (parent !== container) parent?.removeView(view)
        contextWrapper?.baseContext = container.context
        if (view.parent == null) {
            container.addView(view, ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
        }
    }

    /** Takes the WebView out of [container] when its Activity window goes away. */
    fun unmount(container: ViewGroup) {
        if (this.container !== container) return
        this.container = null
        webView?.let { if (it.parent === container) container.removeView(it) }
        contextWrapper?.baseContext = appContext
    }

    /**
     * Pauses per-view rendering and media without calling `pauseTimers()`, which is process-wide and would
     * freeze active background chat streams.
     */
    @MainThread
    fun onPause() {
        paused = true
        webView?.onPause()
    }

    @MainThread
    fun onResume() {
        paused = false
        webView?.onResume()
    }

    /** Drops in-memory decoded resource caches under pressure without evicting disk storage or active pages. */
    @MainThread
    fun onTrimMemory(level: Int) {
        if (MemoryPressure.shouldClearWebCache(level)) {
            webView?.clearCache(false)
        }
    }

    /** Back: leaves fullscreen first, then closes one SillyBunny overlay, then WebView history. */
    fun onBack(): Boolean {
        if (fullscreen != null) {
            exitFullscreen()
            return true
        }
        if (hasWebBackTarget && hostBridge.dispatchBack()) {
            return true
        }
        val view = webView ?: return false
        if (!canLeavePage(view, view.url)) {
            // Stale state: stop intercepting so the next Back reaches the system.
            canGoBack = false
            return false
        }
        view.goBack()
        return true
    }

    /**
     * Whether Back walks the WebView's history. On SillyBunny's own page it does not: that page closes its layers itself, and
     * behind it lie only its login page or a sign-in that has ended.
     */
    private fun canLeavePage(view: WebView, url: String?): Boolean {
        val page = url?.toUri()
        val isMainPage = appOrigin?.let { WebNavigationPolicy.isAppUrl(page, it) } == true && page?.path.orEmpty().trimEnd('/').isEmpty()
        return view.canGoBack() && !isMainPage
    }

    /** Forwards native host IME overlap in CSS px to the active SillyBunny document. */
    fun updateHostImeInset(cssPx: Int) {
        hostBridge.updateImeInset(cssPx)
    }

    /** Delivers a validated Android `ACTION_SEND` payload strictly to the active app-origin document. */
    fun deliverShare(payload: PendingSharePayload): Boolean {
        if (!hostBridgeReady || inExternalSignIn) return false
        return hostBridge.sendShare(payload)
    }

    private fun performHostHaptic(kind: HostHapticKind) {
        val view = webView ?: return
        val constant = when (kind) {
            HostHapticKind.TAP -> HapticFeedbackConstants.CLOCK_TICK
            HostHapticKind.CONFIRM -> if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                HapticFeedbackConstants.CONFIRM
            } else {
                HapticFeedbackConstants.VIRTUAL_KEY
            }
            HostHapticKind.REJECT -> if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                HapticFeedbackConstants.REJECT
            } else {
                HapticFeedbackConstants.LONG_PRESS
            }
            HostHapticKind.LONG_PRESS -> HapticFeedbackConstants.LONG_PRESS
        }
        view.performHapticFeedback(constant)
    }

    private fun onFolderRequest(request: HostFolderRequest) {
        when (request) {
            HostFolderRequest.Pick -> folderImport.pick(fileChooser)
            is HostFolderRequest.Copy -> folderImport.copy(request.part)
            HostFolderRequest.Release -> folderImport.release()
            HostFolderRequest.Abandon -> folderImport.abandon()
        }
    }

    fun exitFullscreen() {
        val current = fullscreen ?: return
        fullscreen = null
        current.callback.onCustomViewHidden()
    }

    fun answerDialog(answered: JsDialog, accept: Boolean) {
        if (dialog !== answered) return
        dialog = null
        answered.complete(accept)
    }

    fun onAndroidPermissionsResult(results: Map<String, Boolean>) {
        val pending = permissionRequest ?: return
        permissionRequest = null
        val granted = permissionPolicy.grantable(pending.candidates) { results[it] == true || isGranted(it) }
        if (granted.isEmpty()) pending.request.deny() else pending.request.grant(granted.toTypedArray())
    }

    fun dismissVersionWarning() {
        versionWarning = null
    }

    /**
     * Opens the current session in the browser; false without a session or a browser. The browser then
     * holds the launch token as a cookie; see [io.github.sillybunnyteam.sillybunny.web.openInBrowser].
     */
    fun openInBrowser(context: Context): Boolean {
        val current = session ?: return false
        val web = address ?: return false
        return platform.openHandoff(context, BrowserHandoff.uri(current, web))
    }

    /** Opens the store page of the current WebView provider; false when none could be opened. */
    fun openWebViewUpdate(context: Context): Boolean =
        WebViewVersion.updateUris(versionWarning?.providerPackage).any { platform.openExternal(context, it) }

    fun retry() {
        if (!loadFailed || isReleased || session == null) return
        rendererDeaths.clear()
        teardownWebView()
        startWebView()
    }

    fun release() {
        if (isReleased) return
        isReleased = true
        val currentApp = appOrigin
        if (currentApp != null && LaunchCookieContainment.app == currentApp) {
            LaunchCookieContainment.app = null
        }
        teardownWebView()
        folderImport.shutdown()
        popups.toList().forEach(::destroyPopup)
        handler.removeCallbacksAndMessages(null)
        session = null
    }

    private fun startWebView() {
        val current = checkNotNull(session)
        val app = checkNotNull(appOrigin)
        loadFailed = false
        val warm = takePrewarmed(platform)
        val wrapper: MutableContextWrapper
        val view: WebView
        if (warm != null) {
            wrapper = warm.wrapper
            view = warm.view
            clearHistoryOnFirstLoad = true
        } else {
            wrapper = MutableContextWrapper(appContext)
            view = try {
                platform.configureProcess(LaunchCookieContainment::blocks, LaunchCookieContainment::interceptStatic)
                platform.newWebView(wrapper)
            } catch (e: RuntimeException) {
                // No usable WebView provider, for example while it is being updated: offer Retry and the browser.
                if (BuildConfig.DEBUG) Log.w(TAG, "WebView unavailable", e)
                loadFailed = true
                return
            }
            clearHistoryOnFirstLoad = false
        }
        configure(view, app)
        if (paused) view.onPause()
        contextWrapper = wrapper
        webView = view
        canGoBack = false
        attachedDownloads = requestedDownloads
        attachedDownloads.attach(view, current)
        generation++
        container?.let(::mount)
        // The cookie callback is the barrier: the first request for origin/ must carry the launch cookie.
        var settled = false
        val timeout = Runnable {
            if (!settled && webView === view) {
                settled = true
                loadFailed = true
            }
        }
        handler.postDelayed(timeout, COOKIE_TIMEOUT_MILLIS)
        // Set for the web origin only and without a Domain attribute, so the cookie is host-only on the label.
        platform.setCookie(app.url, launchCookie(current)) { accepted ->
            handler.removeCallbacks(timeout)
            // A late answer after the timeout is ignored; Retry starts over with a fresh WebView.
            if (settled || webView !== view || isReleased) return@setCookie
            settled = true
            if (accepted) view.loadUrl(app.url + "/") else loadFailed = true
        }
    }

    private fun configure(view: WebView, app: AppOrigin) {
        configureSettings(view, appContext)
        view.webViewClient = ShellWebViewClient(app)
        view.webChromeClient = ShellChromeClient(app)
        hostBridge.attach(view, app)
    }

    private fun teardownWebView() {
        val view = webView ?: return
        webView = null
        canGoBack = false
        clearHistoryOnFirstLoad = false
        openRouterArmed = false
        inExternalSignIn = false
        hostBridge.detach()
        dialog?.let {
            dialog = null
            it.complete(false)
        }
        fullscreen?.let {
            fullscreen = null
            it.callback.onCustomViewHidden()
        }
        permissionRequest?.let {
            permissionRequest = null
            runCatching { it.request.deny() }
        }
        fileChooser.cancelPending()
        attachedDownloads.detach(view)
        attachedDownloads = NoWebDownloads
        (view.parent as? ViewGroup)?.removeView(view)
        contextWrapper?.baseContext = appContext
        contextWrapper = null
        view.stopLoading()
        view.destroy()
    }

    /** Routes a navigation; true when the WebView must not load it itself. */
    private fun onNavigation(view: WebView, url: Uri, isMainFrame: Boolean, hasGesture: Boolean, newWindow: Boolean): Boolean {
        val app = appOrigin
        if (view !== webView || app == null) return true
        val topLevel = isMainFrame || newWindow
        val page = if (topLevel) view.url?.toUri() else null
        if (topLevel) {
            // The page that started it: the main frame's current document (the opener's, for a new window).
            routeOpenRouter(view, url, page, app, newWindow)?.let { return it }
            // Downloads serve the app origin only, never the OpenRouter page. For popups, view.url names the
            // main frame rather than a subframe opener, so data: popups (which carry no origin) and cross-origin
            // blob: popups are blocked here; same-origin page exports use the transfers.js bridge instead.
            val scheme = url.scheme?.lowercase(Locale.ROOT)
            val blockPopupDownload = newWindow && (
                scheme == "data" ||
                    (scheme == "blob" && !url.toString().startsWith("blob:${app.url}/", ignoreCase = true))
                )
            if (!blockPopupDownload &&
                WebNavigationPolicy.isAppUrl(page, app) &&
                attachedDownloads.handleNavigation(view, url, true, hasGesture)
            ) {
                return true
            }
        }
        return when (WebNavigationPolicy.route(url, app, topLevel, hasGesture)) {
            WebRoute.InApp -> {
                // A new window for the app origin opens in place only when the app origin itself opened it;
                // a cross-site page (such as OpenRouter) must not trigger an embedder-initiated view.loadUrl()
                // that carries the SameSite=Strict launch cookie to an arbitrary app path.
                if (newWindow) {
                    if (WebNavigationPolicy.isAppUrl(page, app)) {
                        view.loadUrl(url.toString())
                    }
                    return true
                }
                false
            }
            WebRoute.External -> {
                platform.openExternal(container?.context ?: appContext, url)
                true
            }
            WebRoute.Block -> true
        }
    }

    /**
     * The OpenRouter exception for a top-level navigation that [page] started; null
     * when it does not apply. Only the exact [openRouter] origin loads in-app, and only once the app origin
     * started the sign-in or while the provider's page is shown. The redirect back to the app's callback is
     * replaced by an app-initiated load, which carries the launch cookie.
     */
    private fun routeOpenRouter(view: WebView, url: Uri, page: Uri?, app: AppOrigin, newWindow: Boolean): Boolean? {
        val inFlow = openRouterArmed || WebNavigationPolicy.isSameOrigin(page, openRouter)
        if (WebNavigationPolicy.isSameOrigin(url, openRouter)) {
            val starts = WebNavigationPolicy.isAppUrl(page, app) && WebNavigationPolicy.isOpenRouterStart(url, openRouter, app)
            if (!inFlow && !starts) return null
            openRouterArmed = true
            inExternalSignIn = true
            hostBridge.onLeavingAppOrigin()
            // A new window for it opens in place, like one for the app origin.
            if (newWindow) view.loadUrl(url.toString())
            return newWindow
        }
        if (!inFlow) return null
        val target = WebNavigationPolicy.openRouterReturn(url, app) ?: return null
        openRouterArmed = false
        inExternalSignIn = false
        // Not from inside shouldOverrideUrlLoading: the cancelled navigation ends first.
        handler.post { if (webView === view && !isReleased) view.loadUrl(target) }
        return true
    }

    private fun onRendererGone(view: WebView) {
        if (view in popups) {
            destroyPopup(view)
            return
        }
        if (view !== webView) return
        // The renderer is gone, so this WebView is unusable: tear it down now and start a fresh one.
        teardownWebView()
        val now = clock()
        rendererDeaths.addLast(now)
        while (rendererDeaths.first() < now - RENDERER_DEATH_WINDOW_MILLIS) rendererDeaths.removeFirst()
        if (rendererDeaths.size >= RENDERER_DEATH_LIMIT) {
            loadFailed = true
            return
        }
        handler.post { if (!isReleased && webView == null && session != null) startWebView() }
    }

    /**
     * `window.open` and `target=_blank`: a hidden, script-less WebView receives the new
     * window only to learn its URL, which is then routed like a main-frame navigation of the opener. Every
     * request it would make is answered locally, so nothing, and no cookie, leaves through it.
     */
    private fun catchPopup(opener: WebView, isUserGesture: Boolean, resultMsg: Message): Boolean {
        val transport = resultMsg.obj as? WebView.WebViewTransport ?: return false
        val catcher = platform.newWebView(MutableContextWrapper(appContext))
        var settled = false
        fun settle(url: Uri?) {
            // Every new window starts at about:blank; wait for the real target or the timeout.
            if (settled || url?.toString() == BLANK) return
            settled = true
            handler.post { destroyPopup(catcher) }
            if (url != null && !isReleased) {
                onNavigation(opener, url, isMainFrame = true, hasGesture = isUserGesture, newWindow = true)
            }
        }
        catcher.settings.apply {
            javaScriptEnabled = false
            allowFileAccess = false
            allowContentAccess = false
            setGeolocationEnabled(false)
        }
        catcher.webViewClient = PopupCatcherClient(::settle)
        // Chromium logs the console messages that no client takes, with the opener's URL (and so the label) as
        // their source; a blocked data: popup adds one.
        catcher.webChromeClient = SilentChromeClient
        popups += catcher
        transport.webView = catcher
        resultMsg.sendToTarget()
        handler.postDelayed({ settle(null) }, POPUP_TIMEOUT_MILLIS)
        return true
    }

    private fun destroyPopup(popup: WebView) {
        if (!popups.remove(popup)) return
        popup.stopLoading()
        popup.destroy()
    }

    private fun isGranted(permission: String): Boolean =
        ContextCompat.checkSelfPermission(appContext, permission) == PackageManager.PERMISSION_GRANTED

    /** Takes a popup catcher's console messages, so that Chromium does not log them; see [catchPopup]. */
    private object SilentChromeClient : WebChromeClient() {
        override fun onConsoleMessage(consoleMessage: ConsoleMessage): Boolean = true
    }

    /** Learns a caught popup's target without loading anything; see [catchPopup]. */
    // MissingOnRenderProcessGone also flags the supertype constructor call of a Kotlin WebViewClient
    // subclass. This client implements onRenderProcessGone and returns true.
    @SuppressLint("MissingOnRenderProcessGone")
    private inner class PopupCatcherClient(private val settle: (Uri?) -> Unit) : WebViewClient() {
        override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
            settle(request.url)
            return true
        }

        override fun onPageStarted(view: WebView, url: String?, favicon: Bitmap?) {
            if (url == null || url == BLANK) return
            view.stopLoading()
            settle(url.toUri())
        }

        // Runs off the main thread: answers every request locally and reports the main frame's URL.
        override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse {
            if (request.isForMainFrame) {
                val url = request.url
                handler.post { settle(url) }
            }
            return blockedResponse()
        }

        override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
            settle(null)
            return true
        }
    }

    // MissingOnRenderProcessGone also flags the supertype constructor call of a Kotlin WebViewClient
    // subclass. This client implements onRenderProcessGone and returns true.
    @SuppressLint("MissingOnRenderProcessGone")
    private inner class ShellWebViewClient(private val app: AppOrigin) : WebViewClient() {
        override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean =
            onNavigation(view, request.url, request.isForMainFrame, request.hasGesture(), newWindow = false)

        // Runs off the main thread; reads only [app], [openRouter] and [staticAssets]. The real OpenRouter
        // origin is never a local name; device tests serve a fixture provider on one.
        override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? {
            val url = request.url
            val refused = WebNavigationPolicy.refusesRequest(url, app) && !WebNavigationPolicy.isSameOrigin(url, openRouter)
            if (refused) return blockedResponse()
            if (openRouterArmed) return null
            return staticAssets?.intercept(request, app)
        }

        override fun onPageStarted(view: WebView, url: String?, favicon: Bitmap?) {
            if (view !== webView) return
            val uri = url?.toUri()
            // Back on the app origin: the OpenRouter sign-in is over, or was left.
            if (WebNavigationPolicy.isAppUrl(uri, app)) {
                openRouterArmed = false
                inExternalSignIn = false
            } else if (url != null && url != BLANK) {
                hostBridge.onLeavingAppOrigin()
            }
        }

        override fun doUpdateVisitedHistory(view: WebView, url: String?, isReload: Boolean) {
            if (view !== webView || url == BLANK) return
            // BFCache restores back to the app origin can bypass onPageStarted, so clear external sign-in state here.
            if (inExternalSignIn && WebNavigationPolicy.isAppUrl(url?.toUri(), app)) {
                openRouterArmed = false
                inExternalSignIn = false
            }
            prunePrewarmHistory(view)
            canGoBack = canLeavePage(view, url)
        }

        override fun onPageFinished(view: WebView, url: String?) {
            if (view !== webView || url == BLANK) return
            prunePrewarmHistory(view)
            canGoBack = canLeavePage(view, url)
        }

        @SuppressLint("WebViewClientOnReceivedSslError") // Always cancels; never proceeds.
        override fun onReceivedSslError(view: WebView, handler: SslErrorHandler, error: SslError) {
            handler.cancel()
        }

        override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
            onRendererGone(view)
            return true
        }
    }

    private fun prunePrewarmHistory(view: WebView) {
        if (!clearHistoryOnFirstLoad) return
        clearHistoryOnFirstLoad = false
        view.clearHistory()
    }

    private inner class ShellChromeClient(private val app: AppOrigin) : WebChromeClient() {
        override fun onJsAlert(view: WebView, url: String?, message: String?, result: JsResult): Boolean =
            show(view, JsDialog.Alert(message.orEmpty(), result))

        override fun onJsConfirm(view: WebView, url: String?, message: String?, result: JsResult): Boolean =
            show(view, JsDialog.Confirm(message.orEmpty(), result))

        override fun onJsPrompt(
            view: WebView,
            url: String?,
            message: String?,
            defaultValue: String?,
            result: JsPromptResult,
        ): Boolean = show(view, JsDialog.Prompt(message.orEmpty(), defaultValue.orEmpty(), result))

        override fun onJsBeforeUnload(view: WebView, url: String?, message: String?, result: JsResult): Boolean =
            show(view, JsDialog.BeforeUnload(message.orEmpty(), result))

        private fun show(view: WebView, request: JsDialog): Boolean {
            if (view !== webView || dialog != null) {
                request.complete(false)
            } else {
                dialog = request
            }
            return true
        }

        override fun onShowCustomView(view: View, callback: CustomViewCallback) {
            if (webView == null || fullscreen != null) {
                callback.onCustomViewHidden()
                return
            }
            fullscreen = FullscreenView(view, callback)
        }

        override fun onHideCustomView() {
            fullscreen = null
        }

        override fun onPermissionRequest(request: PermissionRequest) {
            val candidates = permissionPolicy.candidates(request.origin, app, request.resources)
            if (candidates.isEmpty()) {
                request.deny()
                return
            }
            val missing = permissionPolicy.missingAndroidPermissions(candidates, ::isGranted)
            when {
                missing.isEmpty() -> request.grant(candidates.toTypedArray())
                permissionRequest != null -> request.deny()
                else -> permissionRequest = PendingPermission(request, candidates, missing)
            }
        }

        override fun onPermissionRequestCanceled(request: PermissionRequest) {
            if (permissionRequest?.request === request) permissionRequest = null
        }

        override fun onGeolocationPermissionsShowPrompt(origin: String?, callback: GeolocationPermissions.Callback) {
            callback.invoke(origin, false, false)
        }

        override fun onConsoleMessage(consoleMessage: ConsoleMessage): Boolean {
            if (BuildConfig.DEBUG) {
                // Chromium's messages can name the page's origin, and so the label.
                Log.d(TAG, "${consoleMessage.messageLevel()} ${consoleMessage.lineNumber()}: ${WebAddress.redact(consoleMessage.message())}")
            }
            return true
        }

        override fun onShowFileChooser(
            webView: WebView,
            filePathCallback: ValueCallback<Array<Uri>>,
            fileChooserParams: FileChooserParams,
        ): Boolean {
            if (webView !== this@WebShell.webView || !WebNavigationPolicy.isAppUrl(webView.url?.toUri(), app)) {
                filePathCallback.onReceiveValue(null)
                return true
            }
            return fileChooser.show(webView, filePathCallback, fileChooserParams)
        }

        override fun onCreateWindow(view: WebView, isDialog: Boolean, isUserGesture: Boolean, resultMsg: Message): Boolean =
            view === webView && catchPopup(view, isUserGesture, resultMsg)

        override fun onCloseWindow(window: WebView) {
            // The app window ignores window.close(); a popup catcher closes for good.
            if (window in popups) destroyPopup(window)
        }
    }

    /** A JavaScript dialog waiting for the user; [complete] hands the answer back to the page. */
    sealed class JsDialog(val message: String) {
        abstract fun complete(accept: Boolean)

        class Alert(message: String, private val result: JsResult) : JsDialog(message) {
            override fun complete(accept: Boolean) = result.confirm()
        }

        class Confirm(message: String, private val result: JsResult) : JsDialog(message) {
            override fun complete(accept: Boolean) = if (accept) result.confirm() else result.cancel()
        }

        class Prompt(message: String, defaultValue: String, private val result: JsPromptResult) : JsDialog(message) {
            /** The text field's current value; kept here so it survives activity recreation. */
            var text by mutableStateOf(defaultValue)

            override fun complete(accept: Boolean) = if (accept) result.confirm(text) else result.cancel()
        }

        /** `beforeunload`: accept leaves the page, decline stays. */
        class BeforeUnload(message: String, private val result: JsResult) : JsDialog(message) {
            override fun complete(accept: Boolean) = if (accept) result.confirm() else result.cancel()
        }
    }

    class FullscreenView(val view: View, val callback: WebChromeClient.CustomViewCallback)

    /** A web permission request waiting for Android permissions [missing]. */
    class PendingPermission(val request: PermissionRequest, val candidates: List<String>, val missing: List<String>) {
        /** Set once the Android request is shown, so a recreated screen does not ask twice. */
        var launched = false
    }

    class VersionWarning(val major: Int, val providerPackage: String?)

    private class PrewarmedWebView(
        val platform: WebShellPlatform,
        val wrapper: MutableContextWrapper,
        val view: WebView,
    )

    @SuppressLint("MissingOnRenderProcessGone")
    private class PrewarmWebViewClient : WebViewClient() {
        override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean = true

        override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? =
            if (request.url.toString() == BLANK) null else blockedResponse()

        override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
            if (prewarmed?.view === view) {
                prewarmed = null
                view.stopLoading()
                view.destroy()
            }
            return true
        }
    }

    companion object {
        private const val TAG = "SillyBunnyWeb"
        private const val BLANK = "about:blank"
        const val COOKIE_TIMEOUT_MILLIS = 10_000L
        const val POPUP_TIMEOUT_MILLIS = 10_000L
        const val RENDERER_DEATH_LIMIT = 3
        const val RENDERER_DEATH_WINDOW_MILLIS = 60_000L

        // Holds an application-context-backed MutableContextWrapper only (never an Activity) and is
        // cleared on MainActivity.onDestroy() and low-memory trim.
        @SuppressLint("StaticFieldLeak")
        private var prewarmed: PrewarmedWebView? = null

        fun launchCookie(session: LaunchSession): String =
            "${LaunchSession.COOKIE_NAME}=${session.token}; HttpOnly; SameSite=Strict; Path=/"

        /**
         * Warms the WebView provider, cookie store and a reusable application-scoped [WebView] on the main
         * thread while the server is still starting, without retaining an Activity or loading an app URL.
         */
        @MainThread
        @JvmOverloads
        fun prewarm(
            context: Context,
            platform: WebShellPlatform = AndroidWebShellPlatform,
        ) {
            check(Looper.myLooper() == Looper.getMainLooper()) { "WebShell.prewarm must run on the main thread" }
            if (prewarmed?.platform === platform) return
            discardPrewarmed()
            val app = context.applicationContext
            val wrapper = (context as? MutableContextWrapper)?.also { it.baseContext = app }
                ?: MutableContextWrapper(app)
            val view = try {
                platform.configureProcess(LaunchCookieContainment::blocks, LaunchCookieContainment::interceptStatic)
                platform.warmCookieManager()
                platform.newWebView(wrapper)
            } catch (e: RuntimeException) {
                if (BuildConfig.DEBUG) Log.w(TAG, "WebView prewarm unavailable", e)
                return
            } catch (e: LinkageError) {
                if (BuildConfig.DEBUG) Log.w(TAG, "WebView prewarm glue unavailable", e)
                return
            }
            configureSettings(view, app)
            view.webViewClient = PrewarmWebViewClient()
            view.webChromeClient = SilentChromeClient
            prewarmed = PrewarmedWebView(platform, wrapper, view)
            platform.warmRenderer(view)
        }

        /** Returns the active [WebShell] for [owner] without instantiating a [WebShellHolder] when absent. */
        fun existing(owner: ViewModelStoreOwner): WebShell? = WebShellHolder.existing(owner)

        /** Forwards memory pressure to [owner]'s active [WebShell] and evicts any unclaimed prewarmed [WebView]. */
        @MainThread
        fun onTrimMemory(owner: ViewModelStoreOwner, level: Int) {
            if (shouldDiscardPrewarmed(level)) {
                discardPrewarmed()
            }
            existing(owner)?.onTrimMemory(level)
        }

        @VisibleForTesting
        internal fun hasPrewarmed(platform: WebShellPlatform = AndroidWebShellPlatform): Boolean =
            prewarmed?.platform === platform

        internal fun discardPrewarmed() {
            val current = prewarmed ?: return
            prewarmed = null
            current.wrapper.baseContext = current.wrapper.baseContext.applicationContext
            current.view.stopLoading()
            current.view.destroy()
        }

        private fun takePrewarmed(platform: WebShellPlatform): PrewarmedWebView? {
            val current = prewarmed ?: return null
            if (current.platform !== platform) return null
            prewarmed = null
            return current
        }

        @Suppress("DEPRECATION")
        private fun shouldDiscardPrewarmed(level: Int): Boolean =
            level >= ComponentCallbacks2.TRIM_MEMORY_RUNNING_LOW

        @SuppressLint("SetJavaScriptEnabled") // The frontend is a JavaScript app; only its exact origin loads.
        private fun configureSettings(view: WebView, appContext: Context) {
            view.setBackgroundColor(ContextCompat.getColor(appContext, R.color.libadwaita_view))
            // Keep foreground rendering at full priority while still allowing reclaim when backgrounded.
            view.setRendererPriorityPolicy(WebView.RENDERER_PRIORITY_IMPORTANT, true)
            // Ensure Android password managers (Bitwarden/1Password/Google) traverse WebView login & API key fields.
            view.importantForAutofill = View.IMPORTANT_FOR_AUTOFILL_YES
            view.settings.apply {
                javaScriptEnabled = true
                domStorageEnabled = true
                allowFileAccess = false
                allowContentAccess = false
                @Suppress("DEPRECATION") // Deprecated defaults; set explicitly so no provider can differ.
                allowFileAccessFromFileURLs = false
                @Suppress("DEPRECATION")
                allowUniversalAccessFromFileURLs = false
                setGeolocationEnabled(false)
                setSupportMultipleWindows(true)
                javaScriptCanOpenWindowsAutomatically = false
                // TTS, previews and notification sounds start after async work, without a fresh gesture.
                mediaPlaybackRequiresUserGesture = false
            }
        }
    }
}

/**
 * Process-wide request containment for requests that bypass [WebViewClient]: service worker fetches.
 * The app origin is the current session's; without one, every request to a local name is refused.
 */
internal object LaunchCookieContainment {
    @Volatile
    var app: AppOrigin? = null

    @Volatile
    var staticAssets: StaticAssetInterceptor? = null

    fun blocks(url: Uri): Boolean = WebNavigationPolicy.refusesRequest(url, app)

    fun interceptStatic(request: WebResourceRequest): WebResourceResponse? {
        val currentApp = app ?: return null
        return staticAssets?.intercept(request, currentApp)
    }
}

/** Keeps one [WebShell] per Activity across configuration changes. */
internal class WebShellHolder(private val create: () -> WebShell) : ViewModel() {
    private var shell: WebShell? = null

    fun shell(): WebShell = shell?.takeUnless { it.isReleased } ?: create().also { shell = it }

    internal fun existingShell(): WebShell? = shell?.takeUnless { it.isReleased }

    override fun onCleared() {
        synchronized(holders) {
            holders.values.removeIf { it === this }
        }
        shell?.release()
        shell = null
    }

    companion object {
        const val KEY = "io.github.sillybunnyteam.sillybunny.web.WebShell"
        private val holders = WeakHashMap<ViewModelStore, WebShellHolder>()

        fun get(owner: ViewModelStoreOwner, factory: ViewModelProvider.Factory): WebShellHolder {
            val holder = ViewModelProvider(owner, factory)[KEY, WebShellHolder::class.java]
            synchronized(holders) {
                holders[owner.viewModelStore] = holder
            }
            return holder
        }

        fun existing(owner: ViewModelStoreOwner): WebShell? {
            val holder = synchronized(holders) { holders[owner.viewModelStore] } ?: return null
            return holder.existingShell()
        }

        fun factory(create: () -> WebShell): ViewModelProvider.Factory = object : ViewModelProvider.Factory {
            override fun <T : ViewModel> create(modelClass: Class<T>, extras: CreationExtras): T {
                require(modelClass == WebShellHolder::class.java) { "modelClass" }
                val holder = WebShellHolder(create)
                extras[VIEW_MODEL_STORE_OWNER_KEY]?.viewModelStore?.let { store ->
                    synchronized(holders) {
                        holders[store] = holder
                    }
                }
                @Suppress("UNCHECKED_CAST")
                return holder as T
            }

            override fun <T : ViewModel> create(modelClass: Class<T>): T = create(modelClass, CreationExtras.Empty)
        }
    }
}
