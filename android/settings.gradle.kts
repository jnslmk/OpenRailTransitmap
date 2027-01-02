pluginManagement {
    repositories {
        google()
        mavenCentral()
        gradlePluginPortal()
    }
}
dependencyResolutionManagement {
    repositoriesMode.set(RepositoriesMode.FAIL_ON_PROJECT_REPOS)
    repositories {
        google()
        mavenCentral()
        // Scoped exclusively to upstream MIT BRouter (not published on Maven Central).
        maven("https://jitpack.io") {
            content {
                includeGroup("com.github.abrensch.brouter")
            }
        }
    }
}
rootProject.name = "EverylineOffline"
include(":app")
