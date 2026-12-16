plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

// Same one version as the main Pi Hub app (../VERSION), so the two always ship together.
val projectVersion = rootProject.file("../VERSION").readText().trim()
val (vMajor, vMinor) = projectVersion.split(".").map { it.toInt() }

android {
    namespace = "app.pct.pihubfix"
    compileSdk = 34
    defaultConfig {
        applicationId = "app.pct.pihubfix"
        minSdk = 26
        targetSdk = 34
        versionCode = vMajor * 10000 + vMinor * 100
        versionName = projectVersion
    }

    // Reuses the same fixed signing key as the main app (from repository secrets) so this one
    // also installs-over-update cleanly between versions. Without it, a throwaway debug key.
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
