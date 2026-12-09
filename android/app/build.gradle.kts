plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

// One version for the whole project: ../VERSION, written like 1.0, 1.2, 1.3 (bump with scripts/bump.mjs)
val projectVersion = rootProject.file("../VERSION").readText().trim()
val (vMajor, vMinor) = projectVersion.split(".").map { it.toInt() }
// Server address baked into the app so there is nothing to type. Override: gradle -PdefaultServer=https://...
val defaultServer = (project.findProperty("defaultServer") as String?) ?: "https://white.tail675a30.ts.net/"

android {
    namespace = "app.pct.pihub"
    compileSdk = 34
    defaultConfig {
        applicationId = "app.pct.pihub"
        minSdk = 26
        targetSdk = 34
        versionCode = vMajor * 10000 + vMinor * 100  // always above the old 0.2.0 build (200)
        versionName = projectVersion
        buildConfigField("String", "DEFAULT_SERVER", "\"$defaultServer\"")
    }
    buildFeatures { buildConfig = true }

    // A fixed signing key lets each new version install over the previous one.
    // CI provides it from repository secrets; without it Gradle falls back to a throwaway debug key.
    val ksPath = System.getenv("PIHUB_KEYSTORE")
    signingConfigs {
        if (ksPath != null && file(ksPath).exists()) {
            create("pihub") {
                storeFile = file(ksPath)
                storePassword = System.getenv("PIHUB_KEYSTORE_PASSWORD")
                keyAlias = "pihub"
                keyPassword = System.getenv("PIHUB_KEYSTORE_PASSWORD")
            }
        }
    }
    buildTypes {
        debug { signingConfigs.findByName("pihub")?.let { signingConfig = it } }
        release { isMinifyEnabled = false; signingConfigs.findByName("pihub")?.let { signingConfig = it } }
    }
    compileOptions { sourceCompatibility = JavaVersion.VERSION_17; targetCompatibility = JavaVersion.VERSION_17 }
    kotlinOptions { jvmTarget = "17" }
}

dependencies {
    implementation("androidx.activity:activity-ktx:1.9.2")
    implementation("androidx.core:core-ktx:1.13.1")
}
