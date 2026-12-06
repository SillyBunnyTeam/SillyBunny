package io.github.sillybunnyteam.sillybunny.web

import android.content.Context
import android.view.View
import androidx.core.graphics.Insets
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.test.core.app.ApplicationProvider
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [37])
class WebHostInsetsTest {
    private val context: Context = ApplicationProvider.getApplicationContext()

    private fun insetsWith(
        imeBottom: Int,
        navBottom: Int = 0,
        statusTop: Int = 0,
        cutoutBottom: Int = 0,
    ): WindowInsetsCompat = WindowInsetsCompat.Builder()
        .setInsets(WindowInsetsCompat.Type.ime(), Insets.of(0, 0, 0, imeBottom))
        .setInsets(WindowInsetsCompat.Type.systemBars(), Insets.of(0, statusTop, 0, navBottom))
        .setInsets(WindowInsetsCompat.Type.displayCutout(), Insets.of(0, 0, 0, cutoutBottom))
        .build()

    @Test
    fun computesImeOverlapAboveSystemBarsAndCutoutInCssPx() {
        // 900px IME minus 120px nav bar = 780px / 3.0 density = 260 CSS px.
        assertEquals(260, WebHostInsets.computeImeOverlapCssPx(insetsWith(imeBottom = 900, navBottom = 120), 3.0f))
        // Display cutout taller than nav bar takes precedence.
        assertEquals(250, WebHostInsets.computeImeOverlapCssPx(insetsWith(imeBottom = 900, navBottom = 100, cutoutBottom = 150), 3.0f))
        // Closed keyboard (ime <= bars) clamps cleanly to 0.
        assertEquals(0, WebHostInsets.computeImeOverlapCssPx(insetsWith(imeBottom = 0, navBottom = 120), 3.0f))
        assertEquals(0, WebHostInsets.computeImeOverlapCssPx(insetsWith(imeBottom = 80, navBottom = 120), 3.0f))
        // Invalid density returns 0 safely.
        assertEquals(0, WebHostInsets.computeImeOverlapCssPx(insetsWith(imeBottom = 900), 0f))
        assertEquals(0, WebHostInsets.computeImeOverlapCssPx(insetsWith(imeBottom = 900), Float.NaN))
    }

    @Test
    fun stripsOnlyImeInsetsWhilePreservingSystemBarsAndCutout() {
        val original = insetsWith(imeBottom = 960, navBottom = 96, statusTop = 72, cutoutBottom = 48)
        val stripped = WebHostInsets.stripImeInsets(original)

        assertEquals(Insets.NONE, stripped.getInsets(WindowInsetsCompat.Type.ime()))
        assertEquals(Insets.of(0, 72, 0, 96), stripped.getInsets(WindowInsetsCompat.Type.systemBars()))
        assertEquals(Insets.of(0, 0, 0, 48), stripped.getInsets(WindowInsetsCompat.Type.displayCutout()))
    }

    @Test
    fun listenerForwardsAndStripsWhenHostHandlesImeAndPassesThroughOtherwise() {
        val container = View(context)
        val density = container.resources.displayMetrics.density
        var hostHandles = true
        val reported = mutableListOf<Int>()
        WebHostInsets.attach(container, { hostHandles }, reported::add)

        val openInsets = insetsWith(imeBottom = (320 * density).toInt(), navBottom = (20 * density).toInt())
        val afterHostMode = ViewCompat.dispatchApplyWindowInsets(container, openInsets)
        assertEquals(300, reported.last())
        assertEquals(Insets.NONE, afterHostMode.getInsets(WindowInsetsCompat.Type.ime()))
        assertEquals((20 * density).toInt(), afterHostMode.getInsets(WindowInsetsCompat.Type.systemBars()).bottom)

        hostHandles = false
        val afterExternalMode = ViewCompat.dispatchApplyWindowInsets(container, openInsets)
        assertEquals(0, reported.last())
        assertEquals((320 * density).toInt(), afterExternalMode.getInsets(WindowInsetsCompat.Type.ime()).bottom)

        WebHostInsets.detach(container)
    }

    @Test
    fun reportsSupportedOnAndroid11Plus() {
        assertTrue(WebHostInsets.isSupported())
    }

    @Test
    @Config(sdk = [29])
    fun fallsBackToSafeDrawingOnAndroid10() {
        assertFalse(WebHostInsets.isSupported())
        val container = View(context)
        val reported = mutableListOf<Int>()
        WebHostInsets.attach(container, { WebHostInsets.isSupported() }, reported::add)

        val insets = WindowInsetsCompat.Builder().build()
        ViewCompat.dispatchApplyWindowInsets(container, insets)
        assertEquals(listOf(0), reported)

        WebHostInsets.detach(container)
    }
}
