import org.gradle.api.tasks.testing.logging.TestExceptionFormat
import java.awt.AlphaComposite
import java.awt.Color
import java.awt.Font
import java.awt.Image
import java.awt.RenderingHints
import java.awt.font.TextLayout
import java.awt.geom.AffineTransform
import java.awt.geom.RoundRectangle2D
import java.awt.image.BufferedImage
import javax.imageio.ImageIO

plugins {
    alias(libs.plugins.android.application)
    alias(libs.plugins.compose.compiler)
    alias(libs.plugins.kotlin.serialization)
    alias(libs.plugins.ksp)
    alias(libs.plugins.hilt)
    alias(libs.plugins.ktlint)
    alias(libs.plugins.roborazzi)
}

// Debug builds install as "Kondis Dev" (org.kondis.app.dev), next to the release app.
// CI passes -Pkondis.pr=<number> on pull requests, so that PR's debug APK installs next to both.
val pullRequest =
    providers
        .gradleProperty("kondis.pr")
        .orNull
        ?.takeIf { it.isNotBlank() }
        ?.also { require(it.all(Char::isDigit)) { "kondis.pr must be a pull request number, got '$it'" } }

// CI passes -Pkondis.commit=<short sha> so the version name says which commit a build came from.
val commit =
    providers
        .gradleProperty("kondis.commit")
        .orNull
        ?.takeIf { it.isNotBlank() }
        ?.also { require(it.matches(Regex("[0-9a-f]{7,40}"))) { "kondis.commit must be a commit hash, got '$it'" } }

// Kondis Dev and pull request builds get their own launcher icon, so they are easy to tell from Kondis:
// the face, smaller, on amber (Dev) or purple (a pull request), over a pill saying DEV or the PR number.
// It is drawn at build time because the PR number is only known then. The release icon is left alone.
@CacheableTask
abstract class DebugLauncherIcon : DefaultTask() {
    @get:InputFile
    @get:PathSensitive(PathSensitivity.NONE)
    abstract val emoji: RegularFileProperty

    @get:Input
    abstract val label: Property<String>

    // #RRGGBB
    @get:Input
    abstract val background: Property<String>

    @get:OutputDirectory
    abstract val outputDirectory: DirectoryProperty

    @TaskAction
    fun generate() {
        System.setProperty("java.awt.headless", "true")
        val res = outputDirectory.get().asFile
        res.deleteRecursively()
        val face = ImageIO.read(emoji.get().asFile)
        val color = Color.decode(background.get())

        res.resolve("values").apply { mkdirs() }.resolve("ic_launcher_debug.xml").writeText(
            """
            |<?xml version="1.0" encoding="utf-8"?>
            |<resources>
            |    <color name="ic_launcher_debug_background">${background.get()}</color>
            |</resources>
            |
            """.trimMargin(),
        )
        res.resolve("mipmap-anydpi-v26").apply { mkdirs() }.resolve("ic_launcher_debug.xml").writeText(
            """
            |<?xml version="1.0" encoding="utf-8"?>
            |<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">
            |    <background android:drawable="@color/ic_launcher_debug_background" />
            |    <foreground android:drawable="@drawable/ic_launcher_debug_foreground" />
            |    <monochrome android:drawable="@drawable/ic_launcher_debug_monochrome" />
            |</adaptive-icon>
            |
            """.trimMargin(),
        )
        val drawables = res.resolve("drawable-nodpi").apply { mkdirs() }
        ImageIO.write(
            layer(face, color, monochrome = false),
            "png",
            drawables.resolve("ic_launcher_debug_foreground.png"),
        )
        ImageIO.write(
            layer(face, color, monochrome = true),
            "png",
            drawables.resolve("ic_launcher_debug_monochrome.png"),
        )
    }

    // One adaptive icon layer, 108dp at xxxhdpi. Sizes below are in dp of that 108dp square,
    // of which launchers show the middle 72dp.
    private fun layer(
        face: BufferedImage,
        color: Color,
        monochrome: Boolean,
    ): BufferedImage {
        val px = 4f
        val image = BufferedImage((108 * px).toInt(), (108 * px).toInt(), BufferedImage.TYPE_INT_ARGB)
        val g = image.createGraphics()
        g.setRenderingHint(RenderingHints.KEY_ANTIALIASING, RenderingHints.VALUE_ANTIALIAS_ON)
        g.setRenderingHint(RenderingHints.KEY_TEXT_ANTIALIASING, RenderingHints.VALUE_TEXT_ANTIALIAS_ON)
        g.setRenderingHint(RenderingHints.KEY_FRACTIONALMETRICS, RenderingHints.VALUE_FRACTIONALMETRICS_ON)
        g.setRenderingHint(RenderingHints.KEY_RENDERING, RenderingHints.VALUE_RENDER_QUALITY)

        // The face at 74% of the release icon's, raised to make room for the pill.
        val faceSize = (80 * px).toInt()
        val faceLeft = ((108 - 80) / 2 * px).toInt()
        g.drawImage(
            face.getScaledInstance(faceSize, faceSize, Image.SCALE_SMOOTH),
            faceLeft,
            faceLeft - (5 * px).toInt(),
            null,
        )

        // A pill wider than 50dp would poke out of round icon masks (a 72dp circle), so a long label,
        // such as a four or five digit PR number, gets a smaller font instead of a wider pill.
        val maxTextWidth = (50 - 12) * px
        g.font = Font(Font.SANS_SERIF, Font.BOLD, 1).deriveFont(12.5f * px)
        var text = TextLayout(label.get(), g.font, g.fontRenderContext)
        if (text.bounds.width > maxTextWidth) {
            g.font = g.font.deriveFont(g.font.size2D * maxTextWidth / text.bounds.width.toFloat())
            text = TextLayout(label.get(), g.font, g.fontRenderContext)
        }
        val bounds = text.bounds
        val pillWidth = maxOf(42 * px, bounds.width.toFloat() + 12 * px)
        val pillHeight = 17 * px
        val pillTop = 67 * px
        val pill =
            RoundRectangle2D.Float(
                54 * px - pillWidth / 2,
                pillTop,
                pillWidth,
                pillHeight,
                pillHeight,
                pillHeight,
            )

        if (monochrome) {
            // Launchers tint only the alpha here: cut a gap around the pill and the label out of it.
            val gap = 1.5f * px
            val arc = pill.height + 2 * gap
            g.composite = AlphaComposite.Clear
            g.fill(RoundRectangle2D.Float(pill.x - gap, pill.y - gap, pill.width + 2 * gap, arc, arc, arc))
            g.composite = AlphaComposite.SrcOver
        }
        g.color = Color.WHITE
        g.fill(pill)
        if (monochrome) g.composite = AlphaComposite.Clear else g.color = color
        // Filled as a shape: drawn text ignores the Clear composite.
        g.fill(
            text.getOutline(
                AffineTransform.getTranslateInstance(
                    54.0 * px - bounds.width / 2 - bounds.x,
                    pillTop + pillHeight / 2.0 - bounds.height / 2 - bounds.y,
                ),
            ),
        )
        g.dispose()
        return image
    }
}

class SigningKey(
    val keystore: String,
    val storePassword: String,
    val keyAlias: String,
    val keyPassword: String,
)

// Reads <prefix>_KEYSTORE, _STORE_PASSWORD, _KEY_ALIAS and _KEY_PASSWORD; null unless all are set.
fun signingKey(prefix: String): SigningKey? {
    val values =
        listOf("KEYSTORE", "STORE_PASSWORD", "KEY_ALIAS", "KEY_PASSWORD").map {
            providers.environmentVariable("${prefix}_$it").orNull?.takeIf(String::isNotEmpty)
        }
    if (values.any { it == null }) return null
    val (keystore, storePassword, keyAlias, keyPassword) = values.map { it!! }
    return SigningKey(keystore, storePassword, keyAlias, keyPassword)
}

// The release key signs only Kondis. Kondis Dev and pull request builds use a separate dev key,
// because CI builds pull request code with it; without one they fall back to the local debug key.
val releaseKey = signingKey("KONDIS_SIGNING")
val devKey = signingKey("KONDIS_DEV_SIGNING")

android {
    namespace = "app.kondis"
    compileSdk {
        version =
            release(37) {
                minorApiLevel = 1
            }
    }

    defaultConfig {
        // Reverse of kondis.org, which the project owns. The Kotlin namespace stays app.kondis.
        applicationId = "org.kondis.app"
        minSdk = 26
        targetSdk = 37
        versionCode = 2
        versionName = "0.2.0"

        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
        vectorDrawables.useSupportLibrary = true
        manifestPlaceholders["appLabel"] = "@string/i18n_app_name"
    }

    signingConfigs {
        mapOf("release" to releaseKey, "dev" to devKey).forEach { (name, key) ->
            if (key != null) {
                create(name) {
                    storeFile = file(key.keystore)
                    storePassword = key.storePassword
                    keyAlias = key.keyAlias
                    keyPassword = key.keyPassword
                }
            }
        }
    }

    buildTypes {
        debug {
            if (pullRequest != null) {
                applicationIdSuffix = ".pr$pullRequest"
                versionNameSuffix = "-pr$pullRequest"
                manifestPlaceholders["appLabel"] = "Kondis PR $pullRequest"
            } else {
                applicationIdSuffix = ".dev"
                versionNameSuffix = "-dev"
                manifestPlaceholders["appLabel"] = "Kondis Dev"
            }
            // With the dev key, every published Kondis Dev and every build of a pull request installs over the last.
            signingConfigs.findByName("dev")?.let { signingConfig = it }
            if (commit != null) {
                versionNameSuffix = "$versionNameSuffix+$commit"
            }
        }
        release {
            if (commit != null) {
                versionNameSuffix = "+$commit"
            }
            // Phones and tablets are ARM. The map library alone adds 27 MB for the two x86 types, which only
            // emulators use; debug builds keep them.
            ndk.abiFilters += setOf("arm64-v8a", "armeabi-v7a")
            isMinifyEnabled = true
            isShrinkResources = true
            signingConfig = signingConfigs.findByName("release")
            proguardFiles(
                getDefaultProguardFile("proguard-android-optimize.txt"),
                "proguard-rules.pro",
            )
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
        isCoreLibraryDesugaringEnabled = true
    }

    buildFeatures {
        buildConfig = true
        compose = true
    }

    packaging.resources.excludes += "/META-INF/{AL2.0,LGPL2.1}"

    testOptions.unitTests.isIncludeAndroidResources = true
    // Failures are logged with android.util.Log, which plain JVM tests reach; let its stubs do nothing there.
    testOptions.unitTests.isReturnDefaultValues = true
    // A few classes wait in real time for most of the run, so more of them run at once than there are cores. Gradle
    // deals the classes out in turn, and with three processes the slowest four all went to the same one.
    testOptions.unitTests.all {
        it.maxParallelForks = 5
        // The log is all that CI keeps of a failure, so it has to say more than the line.
        it.testLogging.exceptionFormat = TestExceptionFormat.FULL
    }

    lint {
        abortOnError = true
        checkReleaseBuilds = true
        warningsAsErrors = true
        disable += setOf("NewerVersionAvailable", "GradleDependency", "AndroidGradlePluginVersion", "ObsoleteSdkInt")
        // MapLibre brings Timber, whose lint check would move all logging to it; the app logs with android.util.Log.
        disable += "LogNotTimber"
        // The release has no x86 code. A Chromebook with an Intel processor translates the ARM code.
        disable += "ChromeOsAbiSupport"
    }
}

// The debug manifest points the launcher at ic_launcher_debug, which this draws.
androidComponents {
    onVariants(selector().withBuildType("debug")) { variant ->
        val icon =
            tasks.register<DebugLauncherIcon>("generate${variant.name.replaceFirstChar(Char::uppercase)}LauncherIcon") {
                emoji.set(layout.projectDirectory.file("src/main/res/drawable-nodpi/ic_launcher_emoji.png"))
                label.set(pullRequest?.let { "#$it" } ?: "DEV")
                background.set(if (pullRequest != null) "#7C3AED" else "#D97706")
            }
        variant.sources.res?.addGeneratedSourceDirectory(icon, DebugLauncherIcon::outputDirectory)
    }
}

kotlin {
    compilerOptions {
        allWarningsAsErrors.set(true)
        progressiveMode.set(true)
    }
}

ktlint {
    android.set(true)
    ignoreFailures.set(false)
    outputToConsole.set(true)
    version.set("1.8.0")
}

ksp {
    arg("room.schemaLocation", "$projectDir/schemas")
    arg("room.generateKotlin", "true")
}

hilt {
    enableAggregatingTask = true
}

dependencies {
    coreLibraryDesugaring(libs.desugar.jdk.libs)

    implementation(libs.androidx.core.ktx)
    implementation(libs.androidx.activity.compose)
    implementation(libs.androidx.lifecycle.runtime)
    implementation(libs.androidx.lifecycle.process)
    implementation(libs.androidx.lifecycle.runtime.compose)
    implementation(libs.androidx.lifecycle.viewmodel.compose)
    implementation(libs.androidx.navigation3.runtime)
    implementation(libs.androidx.navigation3.ui)
    implementation(libs.androidx.hilt.navigation.compose)
    implementation(libs.androidx.room.runtime)
    implementation(libs.androidx.room.ktx)
    implementation(libs.androidx.work.runtime)
    implementation(libs.androidx.hilt.work)
    implementation(libs.androidx.datastore.preferences)
    implementation(libs.androidx.splashscreen)
    implementation(libs.androidx.security.crypto)
    implementation(libs.appauth)
    // Explicit, newer than AppAuth's own transitive 1.3.0: brings androidx.browser.auth.AuthTabIntent,
    // the purpose-built (ephemeral, non-Custom-Tab) browser surface for OAuth sign-in.
    implementation(libs.androidx.browser)
    implementation(libs.osmdroid)
    implementation(libs.maplibre)
    // Plays activity videos in the photo viewer, with the API's auth headers on its own OkHttp client.
    implementation(libs.media3.exoplayer)
    implementation(libs.media3.ui)
    implementation(libs.media3.datasource.okhttp)
    implementation(libs.hilt.android)
    implementation(libs.retrofit.core)
    implementation(libs.retrofit.serialization)
    implementation(libs.okhttp.logging)
    implementation(libs.kotlinx.serialization.json)
    implementation(libs.kotlinx.coroutines.android)
    ksp(libs.hilt.compiler)
    // Hilt bundles an older metadata reader than the Kotlin version in use.
    ksp(libs.kotlin.metadata.jvm)
    annotationProcessor(libs.kotlin.metadata.jvm)
    ksp(libs.androidx.hilt.compiler)
    ksp(libs.androidx.room.compiler)

    implementation(platform(libs.androidx.compose.bom))
    implementation(libs.androidx.compose.ui)
    implementation(libs.androidx.compose.ui.graphics)
    implementation(libs.androidx.compose.ui.tooling.preview)
    implementation(libs.androidx.compose.material3)
    implementation(libs.androidx.compose.material.icons)
    debugImplementation(libs.androidx.compose.ui.tooling)
    debugImplementation(libs.androidx.compose.ui.test.manifest)

    testImplementation(libs.junit)
    testImplementation(libs.kotlinx.coroutines.test)
    testImplementation(libs.turbine)
    testImplementation(libs.androidx.test.core)
    testImplementation(libs.okhttp.mockwebserver)
    testImplementation(libs.robolectric)
    testImplementation(libs.roborazzi)
    testImplementation(libs.roborazzi.compose)
    testImplementation(libs.roborazzi.junit.rule)
    testImplementation(platform(libs.androidx.compose.bom))
    testImplementation(libs.androidx.compose.ui.test.junit4)

    androidTestImplementation(platform(libs.androidx.compose.bom))
    androidTestImplementation(libs.androidx.compose.ui.test.junit4)
    androidTestImplementation(libs.androidx.test.runner)
    androidTestImplementation(libs.androidx.test.rules)
    androidTestImplementation(libs.androidx.test.junit)
    androidTestImplementation(libs.androidx.test.uiautomator)
    androidTestImplementation(libs.androidx.test.espresso)
    androidTestImplementation(libs.okhttp.mockwebserver)
}
