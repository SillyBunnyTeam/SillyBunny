package io.github.sillybunnyteam.sillybunny.web

import android.content.ComponentName

/**
 * Who may receive a browser handoff URL (plan §3.3). The URL names a `*.localhost` origin and carries a
 * single-use code, so an app that only declares a `*.localhost` filter must never be offered it. A real
 * browser also handles a generic `https` link, so only apps in both lists count.
 */
internal sealed interface BrowserTarget {
    /** Start the intent in this one package. */
    data class Browser(val packageName: String) : BrowserTarget

    /**
     * Let the user choose among these browser packages only. The choice is never left to the system resolver:
     * on Android 11 it also lists apps that package visibility hides from this app, so they cannot be excluded.
     */
    data class AnyBrowser(val packages: List<String>) : BrowserTarget

    data object None : BrowserTarget

    companion object {
        /**
         * @param defaultHandler what the system resolves a neutral `https` link to. The system's own chooser
         * is not a browser, so it never appears in [webHandlers] and is ignored here.
         * @param webHandlers the activities that handle a neutral `https` VIEW/BROWSABLE intent.
         * @param uriHandlers the activities that handle the handoff URL itself.
         */
        fun choose(
            defaultHandler: ComponentName?,
            webHandlers: List<ComponentName>,
            uriHandlers: List<ComponentName>,
        ): BrowserTarget {
            val webPackages = webHandlers.mapTo(HashSet()) { it.packageName }
            val browsers = uriHandlers.map { it.packageName }.filterTo(LinkedHashSet()) { it in webPackages }
            val preferred = defaultHandler?.packageName?.takeIf { it in browsers }
            return when {
                browsers.isEmpty() -> None
                preferred != null -> Browser(preferred)
                browsers.size == 1 -> Browser(browsers.single())
                else -> AnyBrowser(browsers.toList())
            }
        }
    }
}
