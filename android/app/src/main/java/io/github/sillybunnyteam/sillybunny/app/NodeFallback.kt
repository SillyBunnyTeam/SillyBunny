package io.github.sillybunnyteam.sillybunny.app

import io.github.sillybunnyteam.sillybunny.server.ServerRuntime
import io.github.sillybunnyteam.sillybunny.server.ServerState

/**
 * When the error screen offers "Use Node.js". It is a pure function of the server state, so the screen and the tap
 * ask the same question.
 *
 * The state is [ServerState.Failed] only after a start failed or the restart policy gave up. A user stop and the
 * stop before an APK install end as [ServerState.Stopped], so neither is offered. [ServerState.Failed.startedWith]
 * is the runtime that the failed start ran with: a device that cannot run the bundled Bun starts Node.js whatever
 * the saved choice is, and a saved choice that changed while the error screen was open changes nothing here.
 *
 * Node.js is always there: the runtime layout, which every route to the error screen has passed, refuses an APK
 * without `libnode.so`.
 */
internal object NodeFallback {
    fun isOffered(server: ServerState): Boolean =
        server is ServerState.Failed && server.canRestart && server.startedWith == ServerRuntime.BUN
}
