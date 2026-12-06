package io.github.sillybunnyteam.sillybunny.web

import android.content.ClipData
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.util.Base64
import androidx.test.core.app.ApplicationProvider
import io.github.sillybunnyteam.sillybunny.web.files.ContentUriPolicy
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import java.io.ByteArrayInputStream

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [29, 37])
class ShareIntentHandlerTest {
    private val context: Context = ApplicationProvider.getApplicationContext()
    private val validPng = byteArrayOf(
        0x89.toByte(), 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A,
        0x00, 0x00, 0x00, 0x0D, 0x49, 0x48, 0x44, 0x52,
    )
    private val foreignUri: Uri = Uri.parse("content://com.android.providers.downloads.documents/document/42")

    private fun grantedPolicy() = ContentUriPolicy(
        context = context,
        ownAuthorities = { setOf("${context.packageName}.documents", "${context.packageName}.files") },
        holdsGrant = { _, _ -> true },
    )

    private fun deniedPolicy() = ContentUriPolicy(
        context = context,
        ownAuthorities = { setOf("${context.packageName}.documents", "${context.packageName}.files") },
        holdsGrant = { _, _ -> false },
    )

    @Test
    fun rejectsNonShareIntentsAndDisallowedMimeTypes() {
        val viewIntent = Intent(Intent.ACTION_VIEW).setType("text/plain").putExtra(Intent.EXTRA_TEXT, "hello")
        assertNull(ShareIntentHandler.extract(context, viewIntent, grantedPolicy()))

        val wildcard = Intent(Intent.ACTION_SEND).setType("*/*").putExtra(Intent.EXTRA_TEXT, "hello")
        assertNull(ShareIntentHandler.extract(context, wildcard, grantedPolicy()))

        val jpeg = Intent(Intent.ACTION_SEND)
            .setType("image/jpeg")
            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            .putExtra(Intent.EXTRA_STREAM, foreignUri)
        assertNull(ShareIntentHandler.extract(context, jpeg, grantedPolicy(), { ByteArrayInputStream(validPng) }))
    }

    @Test
    fun validatesTextShareBoundsAndTrimming() {
        val valid = Intent(Intent.ACTION_SEND)
            .setType("text/plain; charset=utf-8")
            .putExtra(Intent.EXTRA_TEXT, "  Hello SillyBunny!  ")
        assertEquals(PendingSharePayload.Text("Hello SillyBunny!"), ShareIntentHandler.extract(context, valid))

        val blank = Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, "   \n\t ")
        assertNull(ShareIntentHandler.extract(context, blank))

        val huge = Intent(Intent.ACTION_SEND)
            .setType("text/plain")
            .putExtra(Intent.EXTRA_TEXT, "a".repeat(ShareIntentHandler.MAX_TEXT_BYTES + 1))
        assertNull(ShareIntentHandler.extract(context, huge))
    }

    @Test
    fun rejectsFileUrisOwnProviderUrisAndUngrantedForeignUris() {
        var opened = false
        val fileIntent = Intent(Intent.ACTION_SEND)
            .setType("image/png")
            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            .putExtra(Intent.EXTRA_STREAM, Uri.parse("file:///data/data/${context.packageName}/files/secret.png"))
        assertNull(ShareIntentHandler.extract(context, fileIntent, grantedPolicy(), { opened = true; ByteArrayInputStream(validPng) }))
        assertTrue("file:// URI must be rejected before opening stream", !opened)

        val ownDocs = Intent(Intent.ACTION_SEND)
            .setType("application/json")
            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            .putExtra(Intent.EXTRA_STREAM, Uri.parse("content://${context.packageName}.documents/document/secrets.json"))
        assertNull(ShareIntentHandler.extract(context, ownDocs, grantedPolicy(), { opened = true; ByteArrayInputStream("{}".toByteArray()) }))
        assertTrue("own DocumentsProvider URI must be rejected before opening stream", !opened)

        val ownFiles = Intent(Intent.ACTION_SEND)
            .setType("application/json")
            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            .putExtra(Intent.EXTRA_STREAM, Uri.parse("content://${context.packageName}.files/shared/logs.json"))
        assertNull(ShareIntentHandler.extract(context, ownFiles, grantedPolicy(), { opened = true; ByteArrayInputStream("{}".toByteArray()) }))
        assertTrue("own FileProvider URI must be rejected before opening stream", !opened)

        val missingFlag = Intent(Intent.ACTION_SEND)
            .setType("image/png")
            .putExtra(Intent.EXTRA_STREAM, foreignUri)
        assertNull(ShareIntentHandler.extract(context, missingFlag, grantedPolicy(), { opened = true; ByteArrayInputStream(validPng) }))
        assertTrue("missing FLAG_GRANT_READ_URI_PERMISSION must be rejected", !opened)

        val noSystemGrant = Intent(Intent.ACTION_SEND)
            .setType("image/png")
            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            .putExtra(Intent.EXTRA_STREAM, foreignUri)
        assertNull(ShareIntentHandler.extract(context, noSystemGrant, deniedPolicy(), { opened = true; ByteArrayInputStream(validPng) }))
        assertTrue("unheld URI permission must be rejected", !opened)
    }

    @Test
    fun rejectsBadMagicBytesInvalidJsonAndOversizedStreams() {
        val fakePng = Intent(Intent.ACTION_SEND)
            .setType("image/png")
            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            .putExtra(Intent.EXTRA_STREAM, foreignUri)
        assertNull(ShareIntentHandler.extract(context, fakePng, grantedPolicy(), { ByteArrayInputStream("not a png".toByteArray()) }))

        val badJson = Intent(Intent.ACTION_SEND)
            .setType("application/json")
            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            .putExtra(Intent.EXTRA_STREAM, foreignUri)
        assertNull(ShareIntentHandler.extract(context, badJson, grantedPolicy(), { ByteArrayInputStream("{broken".toByteArray()) }))
        assertNull(ShareIntentHandler.extract(context, badJson, grantedPolicy(), { ByteArrayInputStream("{\"ok\":true} trailing".toByteArray()) }))
        assertNull(ShareIntentHandler.extract(context, badJson, grantedPolicy(), { ByteArrayInputStream("\"primitive\"".toByteArray()) }))
        assertNull(ShareIntentHandler.extract(context, badJson, grantedPolicy(), { ByteArrayInputStream(byteArrayOf(0xFF.toByte(), 0xFE.toByte())) }))

        val oversized = ByteArray(ShareIntentHandler.MAX_FILE_BYTES + 1)
        validPng.copyInto(oversized)
        assertNull(ShareIntentHandler.extract(context, fakePng, grantedPolicy(), { ByteArrayInputStream(oversized) }))
    }

    @Test
    fun extractsValidPngAndJsonWithSanitizedFileNamesAndClipDataFallback() {
        val pngIntent = Intent(Intent.ACTION_SEND)
            .setType("image/png")
            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            .putExtra(Intent.EXTRA_STREAM, foreignUri)
        val pngPayload = ShareIntentHandler.extract(
            context = context,
            intent = pngIntent,
            uriPolicy = grantedPolicy(),
            openStream = { ByteArrayInputStream(validPng) },
            queryDisplayName = { "../../evil<card>.exe" },
        ) as PendingSharePayload.File
        assertEquals("evil_card_.png", pngPayload.fileName)
        assertEquals("image/png", pngPayload.mimeType)
        assertArrayEquals(validPng, Base64.decode(pngPayload.base64, Base64.DEFAULT))

        val jsonBytes = "\uFEFF{\"spec\":\"chara_card_v2\",\"data\":{\"name\":\"Alice\"}}".toByteArray(Charsets.UTF_8)
        val clipIntent = Intent(Intent.ACTION_SEND)
            .setType("application/json")
            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        clipIntent.clipData = ClipData.newRawUri("card", foreignUri)
        val jsonPayload = ShareIntentHandler.extract(
            context = context,
            intent = clipIntent,
            uriPolicy = grantedPolicy(),
            openStream = { ByteArrayInputStream(jsonBytes) },
            queryDisplayName = { "Alice Card.JSON" },
        ) as PendingSharePayload.File
        assertEquals("Alice Card.json", jsonPayload.fileName)
        assertEquals("application/json", jsonPayload.mimeType)
        assertArrayEquals(jsonBytes, Base64.decode(jsonPayload.base64, Base64.DEFAULT))
    }
}
