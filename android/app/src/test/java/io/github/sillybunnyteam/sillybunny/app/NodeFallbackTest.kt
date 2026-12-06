package io.github.sillybunnyteam.sillybunny.app

import io.github.sillybunnyteam.sillybunny.server.LaunchSession
import io.github.sillybunnyteam.sillybunny.server.ServerRuntime
import io.github.sillybunnyteam.sillybunny.server.ServerState
import org.junit.Assert.assertEquals
import org.junit.Test

/** When the error screen offers "Use Node.js": every server state, every runtime a failed start can name. */
class NodeFallbackTest {
    private val session = LaunchSession(41_234, "ab".repeat(32))

    private fun failed(startedWith: ServerRuntime?, canRestart: Boolean = true) =
        ServerState.Failed(listOf("last line"), canRestart, startedWith)

    @Test
    fun aServerThatGaveUpOnBunOffersNode() {
        assertEquals(true, NodeFallback.isOffered(failed(ServerRuntime.BUN)))
    }

    @Test
    fun aServerThatGaveUpOnNodeOffersNothing() {
        assertEquals(false, NodeFallback.isOffered(failed(ServerRuntime.NODE)))
    }

    @Test
    fun aFailureThatNoStartOfARuntimeCausedOffersNothing() {
        assertEquals(false, NodeFallback.isOffered(failed(null)))
    }

    @Test
    fun aFailureThatCannotRestartOffersNothing() {
        assertEquals(false, NodeFallback.isOffered(failed(ServerRuntime.BUN, canRestart = false)))
    }

    @Test
    fun noOtherStateOffersNode() {
        val others = listOf(
            ServerState.Stopped(userStopped = true),
            ServerState.Stopped(userStopped = false),
            ServerState.Starting(attempt = 1),
            ServerState.Starting(attempt = 3),
            ServerState.Running(session, originChanged = false),
            ServerState.Stopping,
        )
        for (state in others) assertEquals("$state", false, NodeFallback.isOffered(state))
    }
}
