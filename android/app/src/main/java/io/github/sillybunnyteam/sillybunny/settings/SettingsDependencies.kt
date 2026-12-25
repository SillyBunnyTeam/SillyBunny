package io.github.sillybunnyteam.sillybunny.settings

import androidx.activity.ComponentActivity
import io.github.sillybunnyteam.sillybunny.DataDocumentsProvider
import io.github.sillybunnyteam.sillybunny.checkout.BrokenCheckouts
import io.github.sillybunnyteam.sillybunny.runtime.RuntimePaths
import io.github.sillybunnyteam.sillybunny.server.LaunchSession
import io.github.sillybunnyteam.sillybunny.server.ServerHost
import io.github.sillybunnyteam.sillybunny.update.AppUpdateChannel
import io.github.sillybunnyteam.sillybunny.update.AppUpdater
import io.github.sillybunnyteam.sillybunny.update.UpdateChannel
import io.github.sillybunnyteam.sillybunny.update.UpdateUiState
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.Dispatchers

/**
 * What Settings needs from the APK updater. Settings toggles the automatic check, chooses the
 * update channel and asks for a manual check; the updater's own dialog presents and installs anything it finds.
 * Implementations must back [state], [enabled] and [channel] with Compose snapshot state so the screen observes them.
 */
interface UpdateControls {
    val state: UpdateUiState

    /** The automatic check on launch, persisted by the updater. */
    var enabled: Boolean

    /** Which release stream the APK updater checks, persisted by the updater. */
    var channel: AppUpdateChannel

    fun checkNow()
}

/** [UpdateControls] over the activity-scoped [AppUpdater] that `UpdateActivityHook` also uses. */
class AppUpdaterControls(private val updater: AppUpdater) : UpdateControls {
    override val state: UpdateUiState
        get() = updater.state

    override var enabled: Boolean
        get() = updater.enabled
        set(value) {
            updater.enabled = value
        }

    override var channel: AppUpdateChannel
        get() = updater.channel
        set(value) {
            updater.channel = value
        }

    override fun checkNow() = updater.checkNow()
}

/** Counts the moved-aside `SillyBunny.broken-*` folders. Blocking; Settings calls it off the main thread. */
fun interface LeftoverFolderCounter {
    fun count(): Int
}

/** Whether `config.yaml` sends the server's data away from the `data` folder the Files app shows. Blocking. */
fun interface DataRootCheck {
    /** True when it does, false when it does not, null when that is unknown. */
    fun dataElsewhere(): Boolean?
}

/**
 * Entry points that other parts of the app own: Open in browser and the Repair and Leftover folders screens.
 * Settings only calls them. A null callback hides its entry.
 */
class SettingsCallbacks(
    /** Called with the running server's session, for example `{ openInBrowser(activity, it) }`. */
    val onOpenInBrowser: ((LaunchSession) -> Unit)? = null,
    val onRepair: (() -> Unit)? = null,
    val onLeftoverFolders: (() -> Unit)? = null,
)

/** Everything the Settings screens read or call, so each can be replaced in tests. */
class SettingsDependencies(
    val serverHost: ServerHost,
    val appSettings: AppSettings,
    val updates: UpdateControls,
    val battery: BatteryOptimizations,
    val leftoverFolders: LeftoverFolderCounter,
    val notices: NoticesSource,
    val runtimeVersions: RuntimeVersionsSource,
    /**
     * Whether this device can run the bundled Bun, which `RuntimePaths.canRunBun` decides. Blocking; Settings calls
     * it off the main thread. The versions list shows a bundled Bun either way; this only gates the runtime switch.
     */
    val bunUsable: () -> Boolean,
    /** Null hides the Local network row, as it is hidden below API 37. */
    val localNetwork: LocalNetworkAccess? = null,
    /** Null never shows the notice that the data lives outside the folder the Files app shows. */
    val dataRoot: DataRootCheck? = null,
    /** Remote branch tracked by the local checkout, or null when unreadable. Blocking; read off the main thread. */
    val checkoutBranch: () -> String? = { null },
    /** Where blocking work runs: server stop, log reads, snapshots, notices and counters. */
    val ioDispatcher: CoroutineDispatcher = Dispatchers.IO,
) {
    companion object {
        /**
         * The production wiring for [activity]. Pass `UpdateActivityHook.updater` so the dialog shares its
         * state. [leftoverFolders] defaults to counting `BrokenCheckouts.list`; a caller may pass its own.
         *
         * Create it once per host, for example `remember { SettingsDependencies.forActivity(...) }`: Settings
         * keys its loads on these objects, so a new instance on every recomposition re-reads the battery state,
         * the local-network status, the data folder check, the leftover count, the runtime versions and the notices.
         */
        fun forActivity(
            activity: ComponentActivity,
            serverHost: ServerHost,
            updater: AppUpdater = AppUpdater.forActivity(activity),
            leftoverFolders: LeftoverFolderCounter? = null,
        ): SettingsDependencies {
            val context = activity.applicationContext
            return SettingsDependencies(
                serverHost = serverHost,
                appSettings = AppSettings(context),
                updates = AppUpdaterControls(updater),
                battery = SystemBatteryOptimizations(context),
                leftoverFolders = leftoverFolders
                    ?: LeftoverFolderCounter { BrokenCheckouts.list(RuntimePaths(context)).size },
                notices = AssetNoticesSource(context.assets),
                runtimeVersions = AssetRuntimeVersions(context.assets),
                bunUsable = { RuntimePaths(context).canRunBun },
                localNetwork = AndroidLocalNetworkAccess(context),
                dataRoot = DataRootCheck { DataDocumentsProvider.dataRootElsewhere(context) },
                checkoutBranch = { UpdateChannel.trackedBranchOrNull(RuntimePaths(context).checkoutDir) },
            )
        }
    }
}
