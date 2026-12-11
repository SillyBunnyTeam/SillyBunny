package io.github.sillybunnyteam.sillybunny.runtime

import android.content.Context
import java.io.File

/**
 * Every on-device path that the app and its process environment use. All paths derive from the Context, never from a
 * hardcoded `/data/data`, so work profiles, secondary users and Private Space keep working.
 * `nativeLibraryDir` changes on every reinstall, so build a fresh instance per launch.
 *
 * [pageSize] reads the kernel's page size for [canRunBun]; tests replace it.
 */
class RuntimePaths(
    val filesDir: File,
    val cacheDir: File,
    val nativeLibraryDir: File,
    private val pageSize: () -> Long = BunSupport::devicePageSize,
) {
    constructor(context: Context) : this(
        context.filesDir,
        context.cacheDir,
        File(context.applicationInfo.nativeLibraryDir),
    )

    val runtimeDir = File(filesDir, "runtime")
    val binDir = File(runtimeDir, "bin")
    val gitExecPath = File(runtimeDir, "libexec/git-core")
    val npmPackageDir = File(runtimeDir, "lib/node_modules/npm")
    val npmCli = File(npmPackageDir, "bin/npm-cli.js")
    val npxCli = File(npmPackageDir, "bin/npx-cli.js")
    val gitTemplateDir = File(runtimeDir, "share/git-core/templates")
    val caBundle = File(runtimeDir, "etc/certs/cert.pem")
    val opensslModulesDir = File(runtimeDir, "openssl-modules")
    val installedRuntime = File(runtimeDir, "installed-runtime.json")

    /** The APK's `install.sh` for first run and Repair; read-only and not executable, because bash runs it. */
    val installScript = File(runtimeDir, "share/sillybunny/install.sh")

    val homeDir = File(filesDir, "home")
    val statusDir = File(filesDir, "status")
    val logsDir = File(filesDir, "logs")
    val checkoutDir = checkoutIn(filesDir)
    val tmpDir = File(cacheDir, "tmp")

    // Executables run straight from nativeLibraryDir; writable filesDir only ever holds links to them.
    val bash = File(nativeLibraryDir, "libbash.so")
    val node = File(nativeLibraryDir, "libnode.so")
    val bun = File(nativeLibraryDir, "libbun.so")
    val git = File(nativeLibraryDir, "libgit.so")
    val npm = File(nativeLibraryDir, "libnpm.so")
    val npx = File(nativeLibraryDir, "libnpx.so")

    /** True when this APK bundles the Android Bun runtime (`libbun.so`), whether or not this device can run it. */
    val hasBun: Boolean
        get() = bun.isFile

    /**
     * True when Bun is bundled and this device can run it (see [BunSupport]). First run, the server environment,
     * Repair and Settings offer and start Bun only through this, never through [hasBun].
     */
    val canRunBun: Boolean
        get() = hasBun && BunSupport.canRun(BunSupport.abiOf(bun), pageSize())

    /** A checkout that Repair moved aside; deleted only by explicit user action. */
    fun brokenCheckout(timestamp: String): File = File(filesDir, "SillyBunny.broken-$timestamp")

    companion object {
        /**
         * The checkout path from [filesDir] alone. The update store, which the package-replaced receiver also
         * runs, needs only this path and must not depend on `nativeLibraryDir`.
         */
        fun checkoutIn(filesDir: File): File = File(filesDir, "SillyBunny")
    }
}
