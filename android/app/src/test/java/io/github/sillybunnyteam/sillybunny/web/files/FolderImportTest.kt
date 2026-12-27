package io.github.sillybunnyteam.sillybunny.web.files

import android.content.Context
import android.database.MatrixCursor
import android.net.Uri
import android.os.Bundle
import android.provider.DocumentsContract
import android.provider.DocumentsContract.Document
import android.system.ErrnoException
import android.system.OsConstants
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebView
import androidx.test.core.app.ApplicationProvider
import io.github.sillybunnyteam.sillybunny.web.WebFileChooser
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import java.io.ByteArrayInputStream
import java.io.File
import java.io.IOException
import java.io.InputStream
import java.util.ArrayDeque
import java.util.concurrent.Executor

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [29, 37])
class FolderImportTest {
    @get:Rule
    val temporary = TemporaryFolder()

    private val context: Context = ApplicationProvider.getApplicationContext()
    private val states = mutableListOf<FolderState>()
    private val chooser = Chooser()
    private val steps = ArrayDeque<Runnable>()
    private val staging by lazy { File(temporary.root, "staging") }

    private class Chooser : WebFileChooser {
        val callbacks = mutableListOf<ValueCallback<Array<Uri>>>()

        override fun show(webView: WebView, callback: ValueCallback<Array<Uri>>, params: WebChromeClient.FileChooserParams) = false

        override fun pickFolder(callback: ValueCallback<Array<Uri>>) {
            callbacks += callback
        }

        override fun cancelPending() = Unit
    }

    /** A tree of paths; a path that ends in `/` is an empty folder. It records what was listed and read. */
    private class Tree(name: String, private val files: Map<String, String>, private val failOn: String? = null, private val failure: IOException? = null) : FolderSource {
        val listed = mutableListOf<String>()
        override val root = FolderEntry("", name, true, 0)

        override fun children(folder: FolderEntry): List<FolderEntry> {
            listed += folder.id
            return files.keys.filter { it.startsWith(folder.id) && it != folder.id }
                .map { it.removePrefix(folder.id) }
                .groupBy { it.substringBefore('/') }
                .map { (name, rest) ->
                    val isFolder = rest.any { '/' in it }
                    FolderEntry(folder.id + name + if (isFolder) "/" else "", name, isFolder, files[folder.id + name]?.length?.toLong() ?: 0)
                }
        }

        override fun open(file: FolderEntry): InputStream {
            if (file.name == failOn) throw checkNotNull(failure)
            return ByteArrayInputStream(files.getValue(file.id).toByteArray())
        }
    }

    private val install = mapOf(
        "package.json" to "{}",
        "node_modules/big/index.js" to "code",
        "data/cookie-secret.txt" to "secret",
        "data/_storage/item" to "item",
        "data/default-user/settings.json" to "{}",
        "data/default-user/backup.zip" to "old-backup",
        "data/default-user/chats/Ada/first chat.jsonl" to "hello",
        "data/default-user/worlds/" to "",
        "data/default-user/extensions/tool/manifest.json" to "{}",
        "data/default-user/extensions/tool/.git/HEAD" to "ref",
        "data/other/characters/Bob.png" to "card",
    )

    private fun import(tree: FolderSource, worker: Executor = Executor(Runnable::run), process: String = "this") =
        FolderImport(context, report = states::add, openTree = { tree }, staging = staging, process = process, worker = worker, main = Executor(Runnable::run))

    private val copy get() = File((states.last() as FolderState.Copied).path)
    private val copies get() = staging.list().orEmpty().toList()

    private fun FolderImport.pickAndAnswer() {
        pick(chooser)
        chooser.callbacks.last().onReceiveValue(arrayOf(Uri.parse("content://files/tree/picked")))
    }

    private fun filesIn(folder: File) = folder.walk().filter { it.isFile }.map { it.relativeTo(folder).invariantSeparatorsPath }.toSet()

    @Test
    fun anInstallFolderGivesTheDataOfTheDefaultUserAndNothingElse() {
        val tree = Tree("SillyTavern", install)
        val import = import(tree)
        import.pickAndAnswer()
        assertEquals(FolderState.Picked("SillyTavern/data/default-user"), states.single())
        assertFalse("nothing is copied before the user confirms", staging.exists())

        import.copy(FolderPart.ACCOUNT)
        assertEquals(setOf("settings.json", "chats/Ada/first chat.jsonl", "extensions/tool/manifest.json"), filesIn(copy))
        assertEquals("hello", File(copy, "chats/Ada/first chat.jsonl").readText())
        assertTrue(File(copy, "worlds").isDirectory)
        assertTrue("the import reports that git's files were left out", File(copy, "extensions/tool/.git").isDirectory)
        assertTrue(tree.listed.none { it.startsWith("node_modules") })
    }

    @Test
    fun anExtensionSyncCopiesOnlyTheExtensions() {
        val import = import(Tree("SillyTavern", install))
        import.pickAndAnswer()
        import.copy(FolderPart.EXTENSIONS)
        assertEquals(setOf("extensions/tool/manifest.json"), filesIn(copy))
    }

    @Test
    fun anExtensionSyncWithoutAnExtensionsFolderFailsWithNoExtensions() {
        val import = import(Tree("ada", mapOf("settings.json" to "{}")))
        import.pickAndAnswer()
        import.copy(FolderPart.EXTENSIONS)
        assertEquals(FolderState.Failed(FolderFailure.NO_EXTENSIONS), states.last())
        assertEquals(emptyList<String>(), copies)
    }

    @Test
    fun theDataFolderAndOneAccountFolderCanBePicked() {
        fun find(name: String, vararg files: String) = SillyTavernFolder.find(Tree(name, files.associateWith { "" }))
        assertEquals("data/default-user", (find("data", "default-user/settings.json", "other/chats/") as SillyTavernFolder.Result.Found).path)
        assertEquals("data/only", (find("data", "only/chats/", "_storage/x") as SillyTavernFolder.Result.Found).path)
        assertEquals("ada", (find("ada", "characters/Ada.png") as SillyTavernFolder.Result.Found).path)
        assertEquals(SillyTavernFolder.Result.Several, find("SillyTavern", "data/ada/chats/", "data/bob/chats/"))
        assertEquals(SillyTavernFolder.Result.NotFound, find("SillyTavern", "data/readme.txt"))
        assertEquals(SillyTavernFolder.Result.NotFound, find("Pictures", "cat.png"))
    }

    @Test
    fun aFolderWithoutAnAccountIsReportedAndForgotten() {
        val import = import(Tree("Pictures", mapOf("cat.png" to "")))
        import.pickAndAnswer()
        import.copy(FolderPart.ACCOUNT)
        assertEquals(listOf(FolderState.Failed(FolderFailure.NOT_FOUND), FolderState.Cancelled), states)
    }

    @Test
    fun aDismissedPickerIsCancelled() {
        val import = import(Tree("SillyTavern", install))
        import.pick(chooser)
        chooser.callbacks.single().onReceiveValue(null)
        assertEquals(listOf<FolderState>(FolderState.Cancelled), states)
    }

    @Test
    fun releaseDeletesTheCopy() {
        val import = import(Tree("SillyTavern", install))
        import.pickAndAnswer()
        import.copy(FolderPart.ACCOUNT)
        assertTrue(copy.exists())
        import.release()
        assertFalse(copy.exists())
    }

    @Test
    fun aFinishedCopyOutlivesItsPageBecauseTheServerStillReadsIt() {
        val import = import(Tree("SillyTavern", install))
        import.pickAndAnswer()
        import.copy(FolderPart.ACCOUNT)
        val first = copy
        import.abandon()
        assertTrue(File(first, "settings.json").exists())

        import.pickAndAnswer()
        import.copy(FolderPart.EXTENSIONS)
        assertEquals("a second import gets a folder of its own", setOf("extensions/tool/manifest.json"), filesIn(copy))
        import.release()
        assertTrue(File(first, "settings.json").exists())

        import(Tree("SillyTavern", install), process = "this")
        assertTrue("the server of this process may still read it", first.exists())
        import(Tree("SillyTavern", install), process = "next")
        assertFalse(first.exists())
    }

    @Test
    fun aCopyThatIsNotFinishedEndsWithItsPageAndTellsNothing() {
        for (end in listOf(FolderImport::release, FolderImport::abandon)) {
            states.clear()
            val import = import(Tree("SillyTavern", install), worker = Executor(steps::add))
            import.pickAndAnswer()
            while (steps.isNotEmpty()) steps.remove().run()
            assertEquals(listOf(FolderState.Picked("SillyTavern/data/default-user")), states)
            states.clear()
            import.copy(FolderPart.ACCOUNT)
            assertEquals(1, steps.size)
            end(import)
            while (steps.isNotEmpty()) steps.remove().run()
            assertTrue(states.isEmpty())
            assertEquals(emptyList<String>(), copies)
        }
    }

    @Test
    fun aPickerAnswerAfterThePageIsGoneIsIgnored() {
        val import = import(Tree("SillyTavern", install))
        import.pick(chooser)
        import.release()
        chooser.callbacks.single().onReceiveValue(arrayOf(Uri.parse("content://files/tree/picked")))
        assertTrue(states.isEmpty())
    }

    @Test
    fun aFullDeviceAndAnUnreadableFileAreToldApartAndKeepNothing() {
        val full = IOException("write failed", ErrnoException("write", OsConstants.ENOSPC))
        for ((failure, reason) in listOf(full to FolderFailure.STORAGE, IOException("gone") to FolderFailure.UNREADABLE)) {
            states.clear()
            val import = import(Tree("SillyTavern", install, failOn = "first chat.jsonl", failure = failure))
            import.pickAndAnswer()
            import.copy(FolderPart.ACCOUNT)
            assertEquals(FolderState.Failed(reason), states.last())
            assertEquals(emptyList<String>(), copies)
        }
    }

    private fun copyOf(tree: Tree, usableBytes: Long = Long.MAX_VALUE) =
        FolderCopy(tree, tree.root, staging, FolderPart.ACCOUNT, { usableBytes }, { false }, { _, _ -> })

    @Test
    fun theCopyAndTheImportAfterItMustBothFit() {
        val tree = Tree("ada", mapOf("settings.json" to "12345"))
        assertThrows(StorageFullException::class.java) { copyOf(tree, usableBytes = 9).run() }
        assertTrue("it stops before it writes", filesIn(staging).isEmpty())
        copyOf(tree, usableBytes = 10).run()
        assertEquals(setOf("settings.json"), filesIn(staging))
    }

    @Test
    fun hugeReportedSizesDoNotOverflowTheStorageCheck() {
        val source = object : FolderSource {
            override val root = FolderEntry("root", "ada", true, 0)
            override fun children(folder: FolderEntry) = listOf(
                FolderEntry("1", "settings.json", false, Long.MAX_VALUE / 2 + 1),
            )
            override fun open(file: FolderEntry): InputStream = ByteArrayInputStream(ByteArray(1))
        }
        assertThrows(StorageFullException::class.java) {
            FolderCopy(source, source.root, staging, FolderPart.ACCOUNT, { 1_000_000L }, { false }, { _, _ -> }).run()
        }
    }

    @Test
    fun aNameThatLeavesTheFolderIsRefused() {
        for (name in listOf("..", ".", "", "a/b", "a\u0000b")) {
            val source = object : FolderSource {
                override val root = FolderEntry("root", "ada", true, 0)
                override fun children(folder: FolderEntry) = listOf(FolderEntry("child", name, false, 0))
                override fun open(file: FolderEntry): InputStream = ByteArrayInputStream(ByteArray(1))
            }
            assertThrows("\"$name\"", IOException::class.java) {
                FolderCopy(source, source.root, staging, FolderPart.ACCOUNT, { Long.MAX_VALUE }, { false }, { _, _ -> }).run()
            }
            assertTrue(filesIn(staging).isEmpty())
        }
    }

    @Test
    fun twoFilesOfOneNameAreRefused() {
        val source = object : FolderSource {
            override val root = FolderEntry("root", "ada", true, 0)
            override fun children(folder: FolderEntry) = listOf(FolderEntry("1", "settings.json", false, 1), FolderEntry("2", "settings.json", false, 1))
            override fun open(file: FolderEntry): InputStream = ByteArrayInputStream(ByteArray(1))
        }
        assertThrows(IOException::class.java) {
            FolderCopy(source, source.root, staging, FolderPart.ACCOUNT, { Long.MAX_VALUE }, { false }, { _, _ -> }).run()
        }
    }

    @Test
    fun aLinkToAParentFolderEndsTheCopy() {
        val source = object : FolderSource {
            override val root = FolderEntry("root", "ada", true, 0)
            override fun children(folder: FolderEntry) = if (folder.id == "root") {
                listOf(FolderEntry("chats", "chats", true, 0))
            } else {
                listOf(FolderEntry("root", "again", true, 0))
            }
            override fun open(file: FolderEntry): InputStream = error("no files")
        }
        assertThrows(IOException::class.java) {
            FolderCopy(source, source.root, staging, FolderPart.ACCOUNT, { Long.MAX_VALUE }, { false }, { _, _ -> }).run()
        }
    }

    class Provider : android.content.ContentProvider() {
        override fun onCreate() = true

        override fun query(uri: Uri, projection: Array<String>?, selection: String?, args: Array<String>?, order: String?) = when (uri.lastPathSegment) {
            "children" -> MatrixCursor(arrayOf(Document.COLUMN_DOCUMENT_ID, Document.COLUMN_MIME_TYPE, Document.COLUMN_DISPLAY_NAME, Document.COLUMN_LAST_MODIFIED, Document.COLUMN_SIZE)).apply {
                addRow(arrayOf<Any?>("home/a.txt", "text/plain", "a.txt", 1_700_000_000_000L, null))
                addRow(arrayOf<Any?>("home/chats", Document.MIME_TYPE_DIR, "chats", 1_700_000_000_000L, 4096L))
            }
            "loading" -> MatrixCursor(checkNotNull(projection)).apply { extras = Bundle().apply { putBoolean(DocumentsContract.EXTRA_LOADING, true) } }
            "failed" -> MatrixCursor(checkNotNull(projection)).apply { extras = Bundle().apply { putString(DocumentsContract.EXTRA_ERROR, "offline") } }
            "home" -> MatrixCursor(arrayOf(Document.COLUMN_DOCUMENT_ID, Document.COLUMN_MIME_TYPE, Document.COLUMN_DISPLAY_NAME, Document.COLUMN_SIZE)).apply {
                addRow(arrayOf<Any?>("home", Document.MIME_TYPE_DIR, "Home", null))
            }
            else -> throw IllegalStateException("provider bug")
        }

        override fun query(uri: Uri, projection: Array<String>?, queryArgs: Bundle?, signal: android.os.CancellationSignal?) = query(uri, projection, null, null, null)

        override fun openFile(uri: Uri, mode: String): android.os.ParcelFileDescriptor = throw IllegalStateException("provider bug")

        override fun getType(uri: Uri): String? = null
        override fun insert(uri: Uri, values: android.content.ContentValues?): Uri? = null
        override fun delete(uri: Uri, selection: String?, args: Array<String>?) = 0
        override fun update(uri: Uri, values: android.content.ContentValues?, selection: String?, args: Array<String>?) = 0
    }

    @Test
    fun aPickedTreeIsReadThroughItsProvider() {
        Robolectric.buildContentProvider(Provider::class.java).create("other.documents")
        val tree = DocumentTree(context.contentResolver, DocumentsContract.buildTreeDocumentUri("other.documents", "home"))
        assertEquals("Home", tree.root.name)
        assertEquals(listOf("a.txt" to false, "chats" to true), tree.children(tree.root).map { it.name to it.isFolder })
        assertEquals("a size that the provider does not know counts as none", 0L, tree.children(tree.root).first().size)
        assertThrows("a crash of the other app is not one of this app", IOException::class.java) { tree.open(tree.children(tree.root).first()) }
        for (folder in listOf("broken", "loading", "failed")) {
            val broken = DocumentTree(context.contentResolver, DocumentsContract.buildTreeDocumentUri("other.documents", folder))
            assertThrows(folder, IOException::class.java) { broken.root }
        }
    }
}
