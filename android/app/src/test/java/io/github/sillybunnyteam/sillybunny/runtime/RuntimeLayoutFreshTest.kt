package io.github.sillybunnyteam.sillybunny.runtime

import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import java.io.File
import java.io.InputStream
import java.nio.file.Files
import java.util.concurrent.atomic.AtomicInteger

/**
 * First run and Repair ask for a fresh generation, a normal launch reuses the matching one. [RuntimeLayout]
 * memoizes per process, so these tests check that the memo never answers a fresh request.
 */
@RunWith(RobolectricTestRunner::class)
class RuntimeLayoutFreshTest {
    @get:Rule
    val temporary = TemporaryFolder()

    private lateinit var payload: RuntimeTestPayload
    private val manifestOpens = AtomicInteger()

    private val counting = object : RuntimeSource {
        override val versionCode: Long get() = payload.source.versionCode
        override val lastUpdateTime: Long get() = payload.source.lastUpdateTime

        override fun open(path: String): InputStream {
            if (path == RuntimeManifest.ASSET) manifestOpens.incrementAndGet()
            return payload.source.open(path)
        }
    }

    @Before
    fun setUp() {
        RuntimeLayout.invalidateCache()
        payload = RuntimeTestPayload(temporary.newFolder("app"))
        payload.assets[InstallScriptLayout.ASSET] = "#!/usr/bin/env bash\n".toByteArray()
        payload.writeManifest()
    }

    @After
    fun tearDown() {
        RuntimeLayout.invalidateCache()
    }

    private fun generation(): String = Files.readSymbolicLink(payload.paths.runtimeDir.toPath()).toString()

    private fun ensure(fresh: Boolean) =
        RuntimeLayout.ensureWithSource(payload.paths, counting, verifyInstallScript = fresh, fresh = fresh) as RuntimeLayoutResult.Ready

    @Test
    fun aNormalLaunchReusesTheGenerationWithoutRebuilding() {
        ensure(fresh = false)
        val first = generation()
        val opensAfterBuild = manifestOpens.get()

        val second = ensure(fresh = false)

        assertFalse(second.refreshed)
        assertEquals(first, generation())
        assertEquals(opensAfterBuild, manifestOpens.get())
    }

    @Test
    fun aFreshRequestRebuildsEvenWhenTheMemoAndTheRecordStillMatch() {
        ensure(fresh = false)
        val first = generation()

        val fresh = ensure(fresh = true)

        assertEquals(setOf(RefreshReason.FRESH_REQUESTED), fresh.refreshReasons)
        assertNotEquals(first, generation())
        assertFalse(File(payload.filesDir, first).exists())
        assertTrue(Files.isRegularFile(payload.paths.installScript.toPath()))
    }

    @Test
    fun aFileDroppedBeforeAFreshRequestIsGoneAfterIt() {
        ensure(fresh = false)
        val hook = File(payload.paths.gitTemplateDir, "hooks/post-checkout").apply {
            parentFile!!.mkdirs()
            writeText("#!/bin/sh\n")
        }
        assertTrue(hook.isFile)

        ensure(fresh = true)

        assertFalse(File(payload.paths.gitTemplateDir, "hooks/post-checkout").exists())
    }

    @Test
    fun theLaunchAfterAFreshRequestReusesTheFreshGeneration() {
        ensure(fresh = false)
        ensure(fresh = true)
        val fresh = generation()
        val opens = manifestOpens.get()

        val next = ensure(fresh = false)

        assertFalse(next.refreshed)
        assertEquals(fresh, generation())
        assertEquals(opens, manifestOpens.get())
    }
}
