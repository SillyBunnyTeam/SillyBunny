package io.github.sillybunnyteam.sillybunny

import android.annotation.SuppressLint
import android.content.Intent
import android.content.MutableContextWrapper
import android.content.pm.PackageManager
import android.graphics.Color
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.view.KeyEvent
import android.view.KeyboardShortcutGroup
import android.view.Menu
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.SystemBarStyle
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.content.ContextCompat
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.lifecycleScope
import androidx.lifecycle.repeatOnLifecycle
import io.github.sillybunnyteam.sillybunny.app.AppActions
import io.github.sillybunnyteam.sillybunny.app.AppComponents
import io.github.sillybunnyteam.sillybunny.app.AppContent
import io.github.sillybunnyteam.sillybunny.app.AppTheme
import io.github.sillybunnyteam.sillybunny.app.LaunchCoordinator
import io.github.sillybunnyteam.sillybunny.app.LaunchPreferences
import io.github.sillybunnyteam.sillybunny.app.WebKeysHost
import io.github.sillybunnyteam.sillybunny.app.minimiseOnBackAtTopLevel
import io.github.sillybunnyteam.sillybunny.app.webKeyShortcuts
import io.github.sillybunnyteam.sillybunny.firstrun.AndroidNotificationPermission
import io.github.sillybunnyteam.sillybunny.server.LaunchSession
import io.github.sillybunnyteam.sillybunny.server.ServerManager
import io.github.sillybunnyteam.sillybunny.settings.LeftoverFolderCounter
import io.github.sillybunnyteam.sillybunny.settings.SettingsDependencies
import io.github.sillybunnyteam.sillybunny.update.AppUpdater
import io.github.sillybunnyteam.sillybunny.update.UpdateActivityHook
import io.github.sillybunnyteam.sillybunny.web.MemoryPressure
import io.github.sillybunnyteam.sillybunny.web.ShareIntentHandler
import io.github.sillybunnyteam.sillybunny.web.WebShell
import io.github.sillybunnyteam.sillybunny.web.openInBrowser
import kotlinx.coroutines.launch

/**
 * The only activity: the startup sequence runs in [LaunchCoordinator], and every server start
 * runs from here while this activity is started, because Android refuses foreground-service starts from the
 * background.
 */
class MainActivity : ComponentActivity(), WebKeysHost {
    override var webKeys: ((KeyEvent) -> Boolean)? = null
    private lateinit var components: AppComponents
    private lateinit var coordinator: LaunchCoordinator
    private lateinit var preferences: LaunchPreferences

    // A denial only hides the server notification, so nothing waits for the answer.
    private val notificationRequest = registerForActivityResult(ActivityResultContracts.RequestPermission()) {}

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        minimiseOnBackAtTopLevel()
        components = AppComponents.get(this)
        preferences = LaunchPreferences(this)
        if (savedInstanceState == null) {
            handleIncomingShareIntent(intent)
        }
        // Set before the launch check runs, so that an APK install can stop the server and restore it.
        AppUpdater.forActivity(this).serverController = components.serverController
        // Keep SillyBunny's asynchronous updater separate from server startup and later activity work.
        val updates = UpdateActivityHook(this).also { it.attach() }
        coordinator = LaunchCoordinator.forActivity(this, components)
        enableEdgeToEdge(
            statusBarStyle = SystemBarStyle.dark(Color.TRANSPARENT),
            navigationBarStyle = SystemBarStyle.dark(Color.TRANSPARENT),
        )
        lifecycleScope.launch {
            repeatOnLifecycle(Lifecycle.State.STARTED) {
                coordinator.startRequest.collect { requested ->
                    if (requested && coordinator.takeStartRequest()) startServer()
                }
            }
        }
        val actions = AppActions(
            settings = {
                SettingsDependencies.forActivity(
                    activity = this,
                    serverHost = components.server,
                    leftoverFolders = LeftoverFolderCounter(components.leftovers::count),
                )
            },
            openInBrowser = ::openSessionInBrowser,
            onFirstRunShown = ::onFirstRunShown,
            onFirstRunInstalled = coordinator::onFirstRunInstalled,
            onRepairShown = ::askForNotificationsOnce,
        )
        setContent {
            AppTheme {
                AppContent(coordinator, components, actions)
                // The updater owns its lifecycle, source-approval return, and transient dialog.
                updates.Dialog()
            }
        }
        // Pre-warm Chromium WebView once per fresh launch when no shell is already retained across rotation.
        if (savedInstanceState == null && WebShell.existing(this) == null) {
            Looper.myQueue().addIdleHandler {
                if (!isFinishing && !isDestroyed &&
                    lifecycle.currentState.isAtLeast(Lifecycle.State.STARTED) &&
                    WebShell.existing(this) == null
                ) {
                    WebShell.prewarm(MutableContextWrapper(applicationContext))
                }
                false
            }
        }
    }

    // Activity.dispatchKeyEvent is public API; only AndroidX's own override of it carries a library restriction.
    @SuppressLint("RestrictedApi")
    override fun dispatchKeyEvent(event: KeyEvent): Boolean = webKeys?.invoke(event) == true || super.dispatchKeyEvent(event)

    override fun onProvideKeyboardShortcuts(data: MutableList<KeyboardShortcutGroup>, menu: Menu?, deviceId: Int) {
        super.onProvideKeyboardShortcuts(data, menu, deviceId)
        if (webKeys != null) data += webKeyShortcuts(this)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        handleIncomingShareIntent(intent)
    }

    override fun onStart() {
        super.onStart()
        hiddenTrimHandler.removeCallbacks(trimServerWhileHidden)
        components.onActivityStarted(this)
        if (components.repairStartDeferred.getAndSet(false)) components.repair.startServer()
    }

    override fun onResume() {
        super.onResume()
        WebShell.existing(this)?.onResume()
    }

    override fun onPause() {
        WebShell.existing(this)?.onPause()
        super.onPause()
    }

    override fun onStop() {
        components.onActivityStopped()
        super.onStop()
    }

    override fun onDestroy() {
        hiddenTrimHandler.removeCallbacks(trimServerWhileHidden)
        if (isFinishing) {
            WebShell.discardPrewarmed()
        }
        super.onDestroy()
    }

    override fun onTrimMemory(level: Int) {
        super.onTrimMemory(level)
        WebShell.onTrimMemory(this, level)
        if (::components.isInitialized && MemoryPressure.shouldTrimServer(level)) {
            (components.server as? ServerManager)?.requestTrimMemory()
        }
        if (MemoryPressure.trimsServerAfterStayingHidden(level)) {
            hiddenTrimHandler.removeCallbacks(trimServerWhileHidden)
            hiddenTrimHandler.postDelayed(trimServerWhileHidden, MemoryPressure.HIDDEN_SERVER_TRIM_DELAY_MILLIS)
        }
    }

    private val hiddenTrimHandler = Handler(Looper.getMainLooper())
    private val trimServerWhileHidden = Runnable {
        if (::components.isInitialized) (components.server as? ServerManager)?.requestTrimMemory()
    }

    private fun handleIncomingShareIntent(incoming: Intent?) {
        if (!ShareIntentHandler.isShareIntent(incoming)) return
        lifecycleScope.launch(components.io) {
            val payload = ShareIntentHandler.extract(this@MainActivity, incoming)
            if (payload != null) {
                components.pendingShare.value = payload
            }
        }
    }

    private fun startServer() {
        askForNotificationsOnce()
        components.server.start(this)
    }

    /** Asks for notifications once per install, before the first server start or setup, on API 33+ only. */
    private fun askForNotificationsOnce() {
        val permission = AndroidNotificationPermission.requestPermission() ?: return
        if (preferences.notificationsAsked) return
        preferences.notificationsAsked = true
        if (ContextCompat.checkSelfPermission(this, permission) != PackageManager.PERMISSION_GRANTED) {
            notificationRequest.launch(permission)
        }
    }

    private fun onFirstRunShown() {
        // The first run's Welcome asks, so a Repair from the first run or the start after it must not ask again.
        preferences.notificationsAsked = true
    }

    private fun openSessionInBrowser(session: LaunchSession) {
        if (!openInBrowser(this, session)) Toast.makeText(this, R.string.web_no_browser, Toast.LENGTH_SHORT).show()
    }
}
