import java.nio.file.Files
import java.nio.file.StandardOpenOption
import java.nio.file.attribute.PosixFilePermissions
import java.util.Base64
import java.util.Properties
import org.jetbrains.kotlin.gradle.dsl.JvmTarget

plugins {
    alias(libs.plugins.android.application)
    alias(libs.plugins.kotlin.compose)
    id("sillybunny.notices")
    id("sillybunny.runtime-packaging")
}

val appVersion = Properties().apply {
    providers.fileContents(rootProject.layout.projectDirectory.file("app-version.properties"))
        .asText.get().reader().use { load(it) }
}
val appVersionCode = appVersion.getProperty("versionCode")?.toIntOrNull()
    ?.takeIf { it in 1..2_100_000_000 }
    ?: error("app-version.properties must contain a valid positive versionCode.")
val appVersionName = appVersion.getProperty("versionName")?.takeIf { it.isNotBlank() }
    ?: error("app-version.properties must contain versionName.")
val defaultRef = providers.gradleProperty("defaultRef").getOrElse("staging").also {
    require(it == "staging" || it == "release") { "defaultRef must be staging or release." }
}

/**
 * Whether `git check-ref-format --branch` accepts [name] outside a repository, where `@{-N}` does not expand: the
 * name does not start with "-" and is not "HEAD", and refs/heads/[name] passes the rules of git-check-ref-format(1).
 */
fun isGitBranchName(name: String): Boolean =
    name.isNotEmpty() && !name.startsWith("-") && name != "HEAD" && !name.endsWith(".") &&
        name.split('/').all { component ->
            component.isNotEmpty() && !component.startsWith(".") && !component.endsWith(".lock") &&
                ".." !in component && "@{" !in component &&
                component.none { it.code < 0x20 || it.code == 0x7f || it in " ~^:?*[\\" }
        }

// Debug builds may default to any branch, for example a feature branch under test. Only the debug build type reads
// this value, so a release build always keeps defaultRef.
val debugDefaultRef = providers.gradleProperty("debugDefaultRef").orNull?.also {
    require(isGitBranchName(it)) { "debugDefaultRef must be a valid git branch name." }
}
val officialRepoUrl = "https://github.com/SillyBunnyTeam/SillyBunny.git"
val officialUpdateManifestUrl =
    "https://github.com/SillyBunnyTeam/SillyBunny/releases/latest/download/android-update.json"
// SillyBunny's prerelease updater uses the official API outside debug fixtures.
val officialReleasesApiUrl = "https://api.github.com/repos/SillyBunnyTeam/SillyBunny/releases?per_page=20"

fun buildConfigString(value: String): String = "\"" + buildString {
    value.forEach { character ->
        when (character) {
            '\\' -> append("\\\\")
            '"' -> append("\\\"")
            '\n' -> append("\\n")
            '\r' -> append("\\r")
            '\t' -> append("\\t")
            else -> if (character.code < 0x20 || character.code > 0x7e) {
                append("\\u" + character.code.toString(16).padStart(4, '0'))
            } else {
                append(character)
            }
        }
    }
} + "\""

val releaseSigningVariables = listOf(
    "ANDROID_KEYSTORE_B64",
    "ANDROID_KEYSTORE_PASSWORD",
    "ANDROID_KEY_ALIAS",
    "ANDROID_KEY_PASSWORD",
)
val releaseSigningValues = releaseSigningVariables.associateWith {
    providers.environmentVariable(it).orNull
}
val hasReleaseSigning = releaseSigningValues.values.any { !it.isNullOrBlank() }
val releaseKeystoreFile = rootProject.file(".gradle/signing/release.keystore")
val cleanupReleaseSigning = tasks.register("cleanupReleaseSigning") {
    val signingEnabled = hasReleaseSigning
    val keystoreFile = releaseKeystoreFile
    notCompatibleWithConfigurationCache("Release signing deletes an ephemeral secret keystore.")
    onlyIf { signingEnabled }
    doLast {
        Files.deleteIfExists(keystoreFile.toPath())
    }
}
val prepareReleaseSigning = tasks.register("prepareReleaseSigning") {
    val signingEnabled = hasReleaseSigning
    val keystoreFile = releaseKeystoreFile
    val signingVarNames = releaseSigningVariables
    val signingVarProviders = releaseSigningVariables.associateWith { providers.environmentVariable(it) }
    notCompatibleWithConfigurationCache("Release signing handles ephemeral keystore secrets that must not be stored in the configuration cache.")
    onlyIf { signingEnabled }
    finalizedBy(cleanupReleaseSigning)
    doLast {
        val values = signingVarNames.associateWith { signingVarProviders.getValue(it).orNull }
        val missing = signingVarNames.filter { values[it].isNullOrBlank() }
        require(missing.isEmpty()) {
            "Release signing requires all of: ${signingVarNames.joinToString()}."
        }
        val keystoreBytes = try {
            Base64.getDecoder().decode(
                values.getValue("ANDROID_KEYSTORE_B64")!!.filterNot { it.isWhitespace() },
            )
        } catch (_: IllegalArgumentException) {
            error("ANDROID_KEYSTORE_B64 must be a Base64-encoded keystore.")
        }
        // Keep the ignored key outside build/ so `clean assembleRelease` cannot remove it mid-build.
        val keystorePath = keystoreFile.toPath()
        val parentPath = keystoreFile.parentFile.toPath()
        keystoreFile.deleteOnExit()
        try {
            try {
                val dirPermissions = PosixFilePermissions.fromString("rwx------")
                val filePermissions = PosixFilePermissions.fromString("rw-------")
                Files.createDirectories(parentPath, PosixFilePermissions.asFileAttribute(dirPermissions))
                Files.setPosixFilePermissions(parentPath, dirPermissions)
                Files.deleteIfExists(keystorePath)
                Files.createFile(keystorePath, PosixFilePermissions.asFileAttribute(filePermissions))
                Files.setPosixFilePermissions(keystorePath, filePermissions)
            } catch (_: UnsupportedOperationException) {
                // Non-POSIX filesystems reject POSIX attributes, so fall back to owner-only flags.
                Files.createDirectories(parentPath)
                Files.deleteIfExists(keystorePath)
                Files.createFile(keystorePath)
                keystoreFile.setReadable(false, false)
                keystoreFile.setWritable(false, false)
                keystoreFile.setExecutable(false, false)
                keystoreFile.setReadable(true, true)
                keystoreFile.setWritable(true, true)
            }
            Files.write(keystorePath, keystoreBytes, StandardOpenOption.WRITE, StandardOpenOption.TRUNCATE_EXISTING)
        } catch (error: Throwable) {
            runCatching { Files.deleteIfExists(keystorePath) }
            throw error
        }
    }
}

if (hasReleaseSigning) {
    val releaseSigningConsumers = setOf(
        "validateSigningRelease",
        "packageRelease",
        "packageReleaseUniversalApk",
        "makeApkFromBundleForRelease",
        "signReleaseBundle",
        "assembleRelease",
        "bundleRelease",
    )
    tasks.matching { it.name == "validateSigningRelease" }.configureEach {
        dependsOn(prepareReleaseSigning)
    }
    cleanupReleaseSigning.configure {
        mustRunAfter(tasks.matching { it.name in releaseSigningConsumers })
    }
}

// Robolectric downloads its Android framework jars with its own HTTP client when a test starts, outside Gradle's
// repositories, cache and retries, so a flaky connection to Maven Central fails whole test classes. Gradle resolves
// the jars here instead, and the unit tests run with Robolectric's documented offline directory
// (LegacyDependencyResolver, robolectric.dependency.dir), which expects plain "<artifact>-<version>.jar" names.
// Each jar has its own configuration: the jars share one module, and Gradle keeps only the highest version of a
// module within a single configuration.
val robolectricAndroidAll = libs.bundles.robolectric.android.all.get().map { jar ->
    configurations.create("robolectricAndroidAll${jar.versionConstraint.requiredVersion}") {
        isCanBeConsumed = false
        isCanBeResolved = true
        dependencies.add(project.dependencies.create(jar))
    }
}
val robolectricAndroidAllDirectory = layout.buildDirectory.dir("robolectric-android-all")
val stageRobolectricAndroidAll by tasks.registering(Sync::class) {
    from(robolectricAndroidAll)
    into(robolectricAndroidAllDirectory)
}

// A path in a plain systemProperty is an input of the Test task, so it would give each checkout folder its own
// build cache key. The path of a provider that is marked @Internal stays out of the key.
class RobolectricJarDirectory(@get:Internal val directory: Provider<Directory>) : CommandLineArgumentProvider {
    override fun asArguments() = listOf("-Drobolectric.dependency.dir=${directory.get().asFile.absolutePath}")
}

android {
    namespace = "io.github.sillybunnyteam.sillybunny"
    compileSdk {
        version = release(37)
    }
    buildToolsVersion = "37.0.0"
    ndkVersion = "30.0.16248370"

    defaultConfig {
        applicationId = "io.github.sillybunnyteam.sillybunny"
        minSdk = 29
        targetSdk = 37
        versionCode = appVersionCode
        versionName = appVersionName
        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"

        buildConfigField("String", "DEFAULT_REF", buildConfigString(defaultRef))
        buildConfigField("String", "REPO_URL", buildConfigString(officialRepoUrl))
        buildConfigField("String", "UPDATE_MANIFEST_URL", buildConfigString(officialUpdateManifestUrl))
        // Keep the prerelease endpoint pinned in production builds.
        buildConfigField("String", "RELEASES_API_URL", buildConfigString(officialReleasesApiUrl))
    }

    signingConfigs {
        if (hasReleaseSigning) {
            create("release") {
                storeFile = releaseKeystoreFile
                storePassword = releaseSigningValues.getValue("ANDROID_KEYSTORE_PASSWORD")
                keyAlias = releaseSigningValues.getValue("ANDROID_KEY_ALIAS")
                keyPassword = releaseSigningValues.getValue("ANDROID_KEY_PASSWORD")
                enableV2Signing = true
                enableV3Signing = true
                enableV4Signing = false
            }
        }
    }

    buildTypes {
        debug {
            applicationIdSuffix = ".debug"
            buildConfigField("String", "DEFAULT_REF", buildConfigString(debugDefaultRef ?: defaultRef))
            buildConfigField(
                "String",
                "REPO_URL",
                buildConfigString(providers.gradleProperty("debugRepoUrl").getOrElse(officialRepoUrl)),
            )
            buildConfigField(
                "String",
                "UPDATE_MANIFEST_URL",
                buildConfigString(
                    providers.gradleProperty("debugUpdateManifestUrl").getOrElse(officialUpdateManifestUrl),
                ),
            )
            // Permit loopback release fixtures without changing the production endpoint.
            buildConfigField(
                "String",
                "RELEASES_API_URL",
                buildConfigString(
                    providers.gradleProperty("debugReleasesApiUrl").getOrElse(officialReleasesApiUrl),
                ),
            )
        }
        release {
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro",
            )
            if (hasReleaseSigning) {
                signingConfig = signingConfigs.getByName("release")
            }
        }
    }

    splits {
        abi {
            isEnable = true
            reset()
            include("arm64-v8a")
            if (providers.gradleProperty("includeX86_64").isPresent) {
                include("x86_64")
            }
            isUniversalApk = false
        }
    }

    packaging {
        jniLibs.useLegacyPackaging = true
    }

    buildFeatures {
        compose = true
        buildConfig = true
    }

    testOptions {
        unitTests {
            isIncludeAndroidResources = true
            all { test ->
                test.inputs.files(stageRobolectricAndroidAll)
                    .withPropertyName("robolectricAndroidAll")
                    .withPathSensitivity(PathSensitivity.RELATIVE)
                test.jvmArgumentProviders.add(RobolectricJarDirectory(robolectricAndroidAllDirectory))
                // Robolectric needs these on JDK 17+; they apply to the unit-test JVM only.
                test.jvmArgs(
                    listOf(
                        "java.base/java.lang",
                        "java.base/java.util",
                        "java.base/java.io",
                        "java.base/java.net",
                        "java.base/java.security",
                        "java.base/java.text",
                        "java.base/jdk.internal.access",
                        "java.desktop/java.awt.font",
                        "jdk.compiler/com.sun.tools.javac.api",
                    ).map { "--add-opens=$it=ALL-UNNAMED" },
                )
            }
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}

kotlin {
    jvmToolchain(21)
    compilerOptions {
        jvmTarget = JvmTarget.JVM_17
    }
}

dependencies {
    implementation(platform(libs.compose.bom))
    implementation(libs.activity)
    implementation(libs.activity.compose)
    implementation(libs.androidx.annotation)
    implementation(libs.core)
    implementation(libs.core.ktx)
    implementation(libs.lifecycle.common)
    implementation(libs.lifecycle.runtime)
    implementation(libs.lifecycle.runtime.compose)
    implementation(libs.lifecycle.viewmodel)
    implementation(libs.lifecycle.viewmodel.compose)
    implementation(libs.lifecycle.viewmodel.savedstate)
    implementation(libs.kotlinx.coroutines.core)
    implementation(libs.compose.foundation)
    implementation(libs.compose.foundation.layout)
    implementation(libs.compose.material3)
    implementation(libs.compose.runtime)
    implementation(libs.compose.runtime.annotation)
    implementation(libs.compose.runtime.saveable)
    implementation(libs.compose.ui)
    implementation(libs.compose.ui.graphics)
    implementation(libs.compose.ui.text)
    implementation(libs.compose.ui.unit)
    implementation(libs.compose.ui.util)
    implementation(libs.androidx.webkit)
    // Required so sideloaded GitHub Release APKs install assets/dexopt/baseline.prof on ART.
    implementation(libs.androidx.profileinstaller)
    // Compose UI tests host composables in the library's debug-only ComponentActivity.
    debugImplementation(libs.compose.ui.test.manifest)

    testImplementation(libs.junit)
    testImplementation(libs.robolectric)
    testImplementation(libs.robolectric.annotations)
    testImplementation(libs.robolectric.shadowapi)
    testImplementation(libs.robolectric.shadows.framework)
    testImplementation(libs.androidx.test.core)
    testImplementation(libs.kotlinx.coroutines.test)
    // Compose UI tests also run on Robolectric, so screens are testable without an emulator.
    testImplementation(platform(libs.compose.bom))
    testImplementation(libs.compose.ui.test)
    testImplementation(libs.compose.ui.test.junit4)

    androidTestImplementation(platform(libs.compose.bom))
    androidTestImplementation(libs.compose.ui.test.junit4)
    androidTestImplementation(libs.junit)
    androidTestImplementation(libs.androidx.test.core)
    androidTestImplementation(libs.androidx.test.monitor)
    androidTestImplementation(libs.androidx.test.runner)
    androidTestImplementation(libs.androidx.test.rules)
    androidTestImplementation(libs.androidx.test.ext.junit)
    androidTestImplementation(libs.androidx.test.uiautomator)
}
