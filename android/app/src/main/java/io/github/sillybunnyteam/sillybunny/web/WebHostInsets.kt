package io.github.sillybunnyteam.sillybunny.web

import android.os.Build
import android.view.View
import androidx.core.graphics.Insets
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsAnimationCompat
import androidx.core.view.WindowInsetsCompat
import kotlin.math.roundToInt

/**
 * Native IME keyboard inset observation for [WebScreen] (APK-4 Option A).
 *
 * On Android 11+ (API 30+), keeps the WebView surface at a constant size
 * (`systemBars ∪ displayCutout`) while SillyBunny is active so Blink never relayouts the DOM per
 * keyboard animation frame, and streams the exact bottom overlap in CSS px
 * (`max(0, imeBottom - systemBarsAndCutoutBottom) / density`) over the origin-pinned
 * [WebHostBridge] (with smooth per-VSYNC frames via [WindowInsetsAnimationCompat]). On Android 10
 * (API 29), where `WindowInsets.Builder` cannot strip `Type.ime()` independently of system bars,
 * [isSupported] returns false and [WebScreen] keeps standard `WindowInsets.safeDrawing` resizing.
 */
internal object WebHostInsets {
    private const val MAX_CSS_PX = 4096

    /** True on Android 11+ (API 30+), where native IME stripping and animation callbacks are supported. */
    fun isSupported(): Boolean = Build.VERSION.SDK_INT >= Build.VERSION_CODES.R

    /** Bottom overlap of the IME above the container's system-bar/cutout padding, in CSS px. */
    fun computeImeOverlapCssPx(insets: WindowInsetsCompat, density: Float): Int {
        if (!density.isFinite() || density <= 0f) return 0
        val imeBottom = insets.getInsets(WindowInsetsCompat.Type.ime()).bottom
        val barsBottom = insets.getInsets(
            WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout(),
        ).bottom
        val overlapPx = (imeBottom - barsBottom).coerceAtLeast(0)
        return (overlapPx / density).roundToInt().coerceIn(0, MAX_CSS_PX)
    }

    /** Strips IME insets before forwarding to the child WebView so Chromium does not double-inset. */
    fun stripImeInsets(insets: WindowInsetsCompat): WindowInsetsCompat =
        WindowInsetsCompat.Builder(insets)
            .setInsets(WindowInsetsCompat.Type.ime(), Insets.NONE)
            .build()

    fun attach(
        container: View,
        handlesHostImeInsets: () -> Boolean,
        onImeInsetChanged: (Int) -> Unit,
    ) {
        val density = { container.resources.displayMetrics.density }
        ViewCompat.setOnApplyWindowInsetsListener(container) { _, insets ->
            if (handlesHostImeInsets()) {
                onImeInsetChanged(computeImeOverlapCssPx(insets, density()))
                stripImeInsets(insets)
            } else {
                onImeInsetChanged(0)
                insets
            }
        }
        ViewCompat.setWindowInsetsAnimationCallback(
            container,
            object : WindowInsetsAnimationCompat.Callback(DISPATCH_MODE_CONTINUE_ON_SUBTREE) {
                override fun onProgress(
                    insets: WindowInsetsCompat,
                    runningAnimations: MutableList<WindowInsetsAnimationCompat>,
                ): WindowInsetsCompat {
                    if (handlesHostImeInsets()) {
                        onImeInsetChanged(computeImeOverlapCssPx(insets, density()))
                        return stripImeInsets(insets)
                    }
                    return insets
                }

                override fun onEnd(animation: WindowInsetsAnimationCompat) {
                    if (handlesHostImeInsets()) {
                        val rootInsets = ViewCompat.getRootWindowInsets(container)
                        if (rootInsets != null) {
                            onImeInsetChanged(computeImeOverlapCssPx(rootInsets, density()))
                        }
                    } else {
                        onImeInsetChanged(0)
                    }
                }
            },
        )
        ViewCompat.requestApplyInsets(container)
    }

    fun detach(container: View) {
        ViewCompat.setWindowInsetsAnimationCallback(container, null)
        ViewCompat.setOnApplyWindowInsetsListener(container, null)
    }
}
