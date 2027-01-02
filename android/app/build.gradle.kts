import org.jetbrains.kotlin.gradle.dsl.JvmTarget

plugins {
    id("com.android.application") version "8.7.3"
    id("org.jetbrains.kotlin.android") version "2.0.21"
}

val bundledAssets = providers.gradleProperty("everylineAssets")
    .map { file(it) }
    .orElse(rootProject.layout.projectDirectory.dir("../.codex-tmp/android-assets").asFile)

val brouterVersion = "1.7.10"
val brouterRelease by configurations.creating {
    isCanBeConsumed = false
}
val brouterJarName = "brouter-$brouterVersion-ro.jar"
val brouterJarDir = layout.buildDirectory.dir("brouter")
val extractBRouter by tasks.registering(Sync::class) {
    from(brouterRelease.elements.map { zipTree(it.single().asFile) }) {
        include("brouter-$brouterVersion/$brouterJarName")
        eachFile { path = name }
        includeEmptyDirs = false
    }
    into(brouterJarDir)
}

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
    // Use BRouter's routing-only JAR from the same upstream release as the sidecar.
    brouterRelease("com.github.abrensch:brouter:$brouterVersion@zip")
    implementation(files(brouterJarDir.map { it.file(brouterJarName) }).builtBy(extractBRouter))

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
            "brouter/lookups.dat", "brouter/bike-profiles.json", "brouter/PROVENANCE.md",
            "brouter/everyline-commute.brf", "brouter/everyline-shortest.brf",
            "brouter/everyline-road.brf", "brouter/everyline-gravel.brf"
        )) {
            check(assets.resolve(path).isFile) {
                "Missing bundled asset $path. Run android/prepare-assets.sh first."
            }
        }
    }
}
