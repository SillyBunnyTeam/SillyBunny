package io.github.sillybunnyteam.sillybunny.web

import android.app.Application
import android.content.ComponentName
import android.content.Intent
import android.content.IntentFilter
import androidx.core.content.IntentCompat
import androidx.test.core.app.ApplicationProvider
import io.github.sillybunnyteam.sillybunny.server.LaunchSession
import java.nio.ByteBuffer
import java.util.Base64
import javax.crypto.Mac
import javax.crypto.spec.SecretKeySpec
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.shadows.ShadowApplicationPackageManager

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [37])
class BrowserHandoffTest {
    private val token = "0123456789abcdef".repeat(4)
    private val nonce = ByteArray(16) { it.toByte() }
    private val expiry = 1_700_000_030_000L
    private val address = WebAddress("sb-abcdefghijklmnopqrstuvwxyz")

    @Test
    fun matchesTheServerImplementation() {
        val code = BrowserHandoff.code(token, nonce, expiry)
        // Printed so the same code can be fed back to the Node middleware (see the track report).
        println("handoff vector (Kotlin): $code")
        assertEquals(SERVER_VECTOR, code)
    }

    @Test
    fun serverVectorCarriesItsInputsAndAValidMac() {
        val bytes = Base64.getUrlDecoder().decode(SERVER_VECTOR)
        assertEquals(56, bytes.size)
        assertArrayEquals(nonce, bytes.copyOfRange(0, 16))
        assertEquals(expiry, ByteBuffer.wrap(bytes, 16, 8).long)
        val mac = Mac.getInstance("HmacSHA256").run {
            init(SecretKeySpec(token.toByteArray(Charsets.UTF_8), "HmacSHA256"))
            doFinal("handoff".toByteArray(Charsets.US_ASCII) + bytes.copyOfRange(0, 24))
        }
        assertArrayEquals(mac, bytes.copyOfRange(24, 56))
    }

    @Test
    fun codesAreUnpaddedBase64UrlOf75Characters() {
        val code = BrowserHandoff.code(token, ByteArray(16) { 0xFF.toByte() }, Long.MAX_VALUE)
        assertEquals(BrowserHandoff.CODE_LENGTH, code.length)
        assertTrue(code.matches(Regex("[A-Za-z0-9_-]{75}")))
    }

    @Test(expected = IllegalArgumentException::class)
    fun rejectsAShortNonce() {
        BrowserHandoff.code(token, ByteArray(15), expiry)
    }

    @Test(expected = IllegalArgumentException::class)
    fun rejectsANegativeExpiry() {
        BrowserHandoff.code(token, nonce, -1)
    }

    @Test
    fun uriIsFreshShortLivedAndFreeOfTheToken() {
        val session = LaunchSession(41_234, token)
        val now = 1_800_000_000_000L
        val first = BrowserHandoff.uri(session, address, now)
        val second = BrowserHandoff.uri(session, address, now)
        assertEquals("http", first.scheme)
        // The per-install web origin, so the browser holds the cookie host-only on the label.
        assertEquals("sb-abcdefghijklmnopqrstuvwxyz.localhost", first.host)
        assertEquals(41_234, first.port)
        assertEquals("/__sillybunny/handoff", first.path)
        assertEquals(setOf("c"), first.queryParameterNames)
        assertFalse(first.toString().contains(token))
        val code = first.getQueryParameter("c")!!
        assertEquals(75, code.length)
        val bytes = Base64.getUrlDecoder().decode(code)
        val expiresAt = ByteBuffer.wrap(bytes, 16, 8).long
        assertTrue(expiresAt > now)
        // The server refuses codes that expire more than 60 s ahead.
        assertTrue(expiresAt - now < 60_000)
        assertEquals(code, BrowserHandoff.code(token, bytes.copyOfRange(0, 16), expiresAt))
        assertNotEquals(code, second.getQueryParameter("c"))
    }

    @Test
    fun openInBrowserStartsABrowsableViewIntentForTheHandoff() {
        val app = ApplicationProvider.getApplicationContext<Application>()
        register(chrome, browserFilter())
        assertTrue(openInBrowser(app, LaunchSession(41_234, token), address))
        val intent = shadowOf(app).nextStartedActivity
        assertEquals(Intent.ACTION_VIEW, intent.action)
        assertEquals(chrome.packageName, intent.`package`)
        assertTrue(intent.hasCategory(Intent.CATEGORY_BROWSABLE))
        assertTrue(intent.flags and Intent.FLAG_ACTIVITY_NEW_TASK != 0)
        assertEquals("/__sillybunny/handoff", intent.data!!.path)
        assertEquals("http://${address.host}:41234", "${intent.data!!.scheme}://${intent.data!!.authority}")
        assertFalse(intent.dataString!!.contains(token))
    }

    @Test
    fun openInBrowserDefaultsToThisInstallsAddress() {
        val app = ApplicationProvider.getApplicationContext<Application>()
        register(chrome, browserFilter())
        assertTrue(openInBrowser(app, LaunchSession(41_234, token)))
        val uri = shadowOf(app).nextStartedActivity.data!!
        assertEquals("${WebAddress.forInstall(app).host}:41234", uri.authority)
    }

    @Test
    fun openInBrowserReportsAMissingBrowser() {
        val app = ApplicationProvider.getApplicationContext<Application>()
        shadowOf(app).checkActivities(true)
        assertFalse(openInBrowser(app, LaunchSession(41_234, token)))
        assertNull(shadowOf(app).nextStartedActivity)
    }

    @Test
    fun anAppThatOnlyClaimsTheLocalhostHostDoesNotReceiveTheHandoff() {
        val app = ApplicationProvider.getApplicationContext<Application>()
        register(shady, localhostFilter())
        assertFalse(openInBrowser(app, LaunchSession(41_234, token), address))
        assertNull(shadowOf(app).nextStartedActivity)

        register(chrome, browserFilter())
        assertTrue(openInBrowser(app, LaunchSession(41_234, token), address))
        assertEquals(chrome.packageName, shadowOf(app).nextStartedActivity.`package`)
    }

    @Test
    fun theDefaultBrowserIsTargetedEvenWhenAnotherAppClaimsTheHost() {
        val app = ApplicationProvider.getApplicationContext<Application>()
        register(chrome, browserFilter())
        register(firefox, browserFilter())
        register(shady, localhostFilter())
        (shadowOf(app.packageManager) as ShadowApplicationPackageManager).addPreferredActivity(browserFilter(), 0, null, firefox)

        assertTrue(openInBrowser(app, LaunchSession(41_234, token), address))

        val intent = shadowOf(app).nextStartedActivity
        assertEquals(Intent.ACTION_VIEW, intent.action)
        assertEquals(firefox.packageName, intent.`package`)
    }

    @Test
    fun withoutADefaultTheChooserOffersTheBrowserPackagesAndNothingElse() {
        // A plain intent would go to the system resolver, which on Android 11 also lists apps that this app cannot
        // see. Robolectric resolves two matching activities to the first one, so the chooser is built directly.
        val uri = BrowserHandoff.uri(LaunchSession(41_234, token), address)
        val chooser = browserChooser(uri, listOf(chrome.packageName, firefox.packageName))

        assertEquals(Intent.ACTION_CHOOSER, chooser.action)
        val first = IntentCompat.getParcelableExtra(chooser, Intent.EXTRA_INTENT, Intent::class.java)!!
        val rest = IntentCompat.getParcelableArrayExtra(chooser, Intent.EXTRA_INITIAL_INTENTS, Intent::class.java)!!
            .map { it as Intent }
        val offered = listOf(first) + rest
        assertEquals(listOf(chrome.packageName, firefox.packageName), offered.map { it.`package` })
        assertTrue(offered.all { it.action == Intent.ACTION_VIEW && it.data == uri && it.hasCategory(Intent.CATEGORY_BROWSABLE) })
    }

    private val chrome = ComponentName("com.android.chrome", "com.google.android.apps.chrome.Main")
    private val firefox = ComponentName("org.mozilla.firefox", "org.mozilla.gecko.BrowserApp")
    private val shady = ComponentName("com.example.shady", "com.example.shady.LocalhostLink")

    private fun register(component: ComponentName, filter: IntentFilter) {
        val packages = shadowOf(ApplicationProvider.getApplicationContext<Application>().packageManager)
        packages.addActivityIfNotPresent(component)
        packages.addIntentFilterForActivity(component, filter)
    }

    private fun browserFilter() = IntentFilter(Intent.ACTION_VIEW).apply {
        addCategory(Intent.CATEGORY_DEFAULT)
        addCategory(Intent.CATEGORY_BROWSABLE)
        addDataScheme("http")
        addDataScheme("https")
    }

    private fun localhostFilter() = IntentFilter(Intent.ACTION_VIEW).apply {
        addCategory(Intent.CATEGORY_DEFAULT)
        addCategory(Intent.CATEGORY_BROWSABLE)
        addDataScheme("http")
        addDataAuthority("*.localhost", null)
    }

    private companion object {
        /** `createHandoffCode(token, { nonce: 00..0f, expiry })` from `src/middleware/launchToken.js`, Node 24. */
        const val SERVER_VECTOR = "AAECAwQFBgcICQoLDA0ODwAAAYvP5d0wgwTfxdwSCIRp_R40FV2xHLDh0Ku86otNDYPib2O5W3g"
    }
}
