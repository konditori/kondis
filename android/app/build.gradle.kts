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
        manifestPlaceholders["appLabel"] = "@string/app_name"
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

    lint {
        abortOnError = true
        checkReleaseBuilds = true
        warningsAsErrors = true
        disable += setOf("NewerVersionAvailable", "GradleDependency", "AndroidGradlePluginVersion", "ObsoleteSdkInt")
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
