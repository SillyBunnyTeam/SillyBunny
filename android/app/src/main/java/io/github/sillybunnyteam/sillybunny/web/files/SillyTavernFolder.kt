package io.github.sillybunnyteam.sillybunny.web.files

import android.content.ContentResolver
import android.net.Uri
import android.provider.DocumentsContract
import android.provider.DocumentsContract.Document
import java.io.FileNotFoundException
import java.io.IOException
import java.io.InputStream

/** One child of a folder. [name] comes from another app and is untrusted. */
internal class FolderEntry(val id: String, val name: String, val isFolder: Boolean, val size: Long)

/** A folder tree that only an open stream can read, because Android gives no path to a picked folder. */
internal interface FolderSource {
    val root: FolderEntry

    /** Blocking. */
    fun children(folder: FolderEntry): List<FolderEntry>

    /** Blocking. */
    fun open(file: FolderEntry): InputStream
}

internal class DocumentTree(private val resolver: ContentResolver, private val tree: Uri) : FolderSource {
    override val root: FolderEntry by lazy(LazyThreadSafetyMode.NONE) {
        val id = DocumentsContract.getTreeDocumentId(tree)
        query(DocumentsContract.buildDocumentUriUsingTree(tree, id)).firstOrNull() ?: throw FileNotFoundException("The picked folder is gone")
    }

    override fun children(folder: FolderEntry): List<FolderEntry> =
        query(DocumentsContract.buildChildDocumentsUriUsingTree(tree, folder.id))

    override fun open(file: FolderEntry): InputStream = ask {
        resolver.openInputStream(DocumentsContract.buildDocumentUriUsingTree(tree, file.id))
    }

    private fun query(uri: Uri): List<FolderEntry> = ask {
        resolver.query(uri, COLUMNS, null, null, null)?.use { cursor ->
            val extras = cursor.extras
            // A cloud provider can answer with the part of a folder that it already knows.
            if (extras?.getBoolean(DocumentsContract.EXTRA_LOADING) == true || extras?.getString(DocumentsContract.EXTRA_ERROR) != null) {
                throw IOException("The folder is not complete on this device")
            }
            // Providers may ignore the requested projection and return columns in their default order.
            val idIndex = cursor.getColumnIndex(Document.COLUMN_DOCUMENT_ID)
            if (idIndex < 0) throw IOException("The folder's app returned no document id")
            val nameIndex = cursor.getColumnIndex(Document.COLUMN_DISPLAY_NAME)
            val mimeIndex = cursor.getColumnIndex(Document.COLUMN_MIME_TYPE)
            val sizeIndex = cursor.getColumnIndex(Document.COLUMN_SIZE)
            buildList {
                while (cursor.moveToNext()) {
                    val id = if (cursor.isNull(idIndex)) null else cursor.getString(idIndex)
                    if (id.isNullOrEmpty()) continue
                    val name = if (nameIndex >= 0 && !cursor.isNull(nameIndex)) cursor.getString(nameIndex).orEmpty() else ""
                    val isFolder = mimeIndex >= 0 && !cursor.isNull(mimeIndex) && cursor.getString(mimeIndex) == Document.MIME_TYPE_DIR
                    val size = if (sizeIndex >= 0 && !cursor.isNull(sizeIndex)) cursor.getLong(sizeIndex).coerceAtLeast(0L) else 0L
                    add(FolderEntry(id = id, name = name, isFolder = isFolder, size = size))
                }
            }
        }
    }

    /** A provider runs in another app, so any exception of it means that the folder cannot be read. */
    private fun <T : Any> ask(request: () -> T?): T = try {
        request()
    } catch (failure: RuntimeException) {
        throw IOException("The folder's app failed", failure)
    } ?: throw IOException("The folder's app gave no answer")

    private companion object {
        val COLUMNS = arrayOf(Document.COLUMN_DOCUMENT_ID, Document.COLUMN_DISPLAY_NAME, Document.COLUMN_MIME_TYPE, Document.COLUMN_SIZE)
    }
}

/**
 * Finds the account folder in a picked SillyTavern folder, by the rules of `resolveSillyTavernFolderImportRoot()` in
 * `src/endpoints/users-private.js`. The app looks for it before the copy, because an install folder also holds
 * `node_modules`, which can be larger than the user's data.
 */
internal object SillyTavernFolder {
    /** Kept equal to `LIKELY_IMPORT_MARKERS` in `src/endpoints/users-private.js`; `android-folder-import.test.js` compares them. */
    val MARKERS = setOf(
        "settings.json",
        "characters",
        "chats",
        "group chats",
        "groups",
        "OpenAI Settings",
        "themes",
        "extensions",
    )

    /** Kept equal to `IMPORTABLE_RELATIVE_PATHS` in `src/endpoints/users-private.js`; `android-folder-import.test.js` compares them. */
    val IMPORTABLE_TOP_LEVEL = setOf(
        "settings.json",
        "secrets.json",
        "entity-date-added.json",
        "entity-last-chat.json",
        "thumbnails",
        "worlds",
        "user",
        "User Avatars",
        "groups",
        "group chats",
        "chats",
        "characters",
        "backgrounds",
        "NovelAI Settings",
        "KoboldAI Settings",
        "OpenAI Settings",
        "TextGen Settings",
        "themes",
        "movingUI",
        "extensions",
        "instruct",
        "context",
        "QuickReplies",
        "assets",
        "vectors",
        "backups",
        "sysprompt",
        "reasoning",
        "InChatAgents",
        "InChatAgentGroups",
        "conversations",
    )

    sealed interface Result {
        /** [path] names the account folder from the picked folder on, for the user. */
        class Found(val account: FolderEntry, val path: String) : Result
        data object NotFound : Result
        data object Several : Result
    }

    fun find(source: FolderSource): Result {
        val root = source.root
        val top = source.children(root)
        if (holdsAccount(top)) return Result.Found(root, root.name)

        val atData = root.name == DATA
        val data = if (atData) top else top.find { it.isFolder && it.name == DATA }?.let(source::children) ?: return Result.NotFound
        val path = if (atData) root.name else "${root.name}/$DATA"
        val accounts = data.filter { it.isFolder && holdsAccount(source.children(it)) }
        val account = accounts.singleOrNull() ?: accounts.find { it.name == DEFAULT_USER }
        return when {
            account != null -> Result.Found(account, "$path/${account.name}")
            accounts.isEmpty() -> Result.NotFound
            else -> Result.Several
        }
    }

    private fun holdsAccount(children: List<FolderEntry>) = children.any { it.name in MARKERS }

    private const val DATA = "data"
    private const val DEFAULT_USER = "default-user"
}
