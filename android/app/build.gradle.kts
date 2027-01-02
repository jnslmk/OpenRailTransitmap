import org.jetbrains.kotlin.gradle.dsl.JvmTarget

plugins {
    id("com.android.application") version "8.7.3"
    id("org.jetbrains.kotlin.android") version "2.0.21"
}

val bundledAssets = providers.gradleProperty("everylineAssets")
    .map { file(it) }
    .orElse(rootProject.layout.projectDirectory.dir("../.codex-tmp/android-assets").asFile)

android {
    namespace = "maps.everyline.offline"
    compileSdk = 35

    defaultConfig {
        applicationId = "maps.everyline.offline"
        minSdk = 26
        targetSdk = 34
        versionCode = 1
        versionName = "0.1-offline"
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    androidResources.noCompress += "pmtiles"
    sourceSets["main"].assets.srcDir(bundledAssets)
}

kotlin {
    compilerOptions {
        jvmTarget.set(JvmTarget.JVM_17)
    }
}

dependencies {
    implementation("androidx.webkit:webkit:1.12.1")
    // Pinned upstream MIT abrensch/brouter v1.7.10 (commit 4d2639af77ea5ed9c30d3e400764eb6f9e8522da)
    implementation("com.github.abrensch.brouter:brouter-core:1.7.10")

    testImplementation("junit:junit:4.13.2")
    testImplementation("org.json:json:20240303")
}

tasks.named("preBuild") {
    doFirst {
        val assets = bundledAssets.get()
        for (path in listOf(
            "index.html", "tiles/rail.pmtiles", "stations-search.json", "stations-details.json",
            "lines.json", "places.geojson", "overview/land.geojson", "overview/lakes.geojson",
            "overview/rivers.geojson", "fonts/IBM Plex Sans Regular/0-255.pbf",
            "brouter/lookups.dat", "brouter/bike-profiles.json",
            "brouter/everyline-commute.brf", "brouter/everyline-shortest.brf",
            "brouter/everyline-road.brf", "brouter/everyline-gravel.brf"
        )) {
            check(assets.resolve(path).isFile) {
                "Missing bundled asset $path. Run android/prepare-assets.sh first."
            }
        }
    }
}
