# Everyline Maps for Android

This feasibility build packages a Vite Explore entry point in a Kotlin WebView.
It reuses the web rail style, PMTiles archive, station indexes, service registry
and search normalization. Natural Earth land, borders, lakes and rivers and
the existing settlement labels provide a coarse offline basemap. The opening
view is Hannover. Station search uses the whole bundled index, and the last
selected station is restored after a process restart.

WebViewAssetLoader serves the bundle at its local HTTPS origin. PMTiles reads
only the requested byte range from the uncompressed APK asset. The app has no
Internet permission, blocks network loads and does not register a service worker.
The separate web entry keeps its existing web providers and build.

## Build a debug APK

Use Node 20+, Python 3, JDK 17, Gradle 8.9, and the Android SDK with platform 35,
build tools 34.0.0, and platform-tools. Set `JAVA_HOME` and `ANDROID_HOME`.

Run from the repository root. Supply the output directory from a single Everyline
data build with `tiles/rail.pmtiles`, `lines.json`, `stations-search.json`,
`stations-details.json`, and `places.geojson`. See [the data pipeline](../docs/pipeline.md).
Keep these files from the same build. The generated inputs and APK are local
artifacts.

```bash
npm ci
mkdir -p .codex-tmp/natural-earth
for layer in admin_0_countries lakes rivers_lake_centerlines; do
  curl -fLsS "https://raw.githubusercontent.com/nvkelso/natural-earth-vector/v5.1.2/geojson/ne_50m_${layer}.geojson" \
    -o ".codex-tmp/natural-earth/${layer}.geojson"
done
android/prepare-assets.sh public .codex-tmp/natural-earth
gradle -p android :app:assembleDebug :app:lintDebug
```

The dataset includes OpenStreetMap data under ODbL. The overview uses public-domain
Natural Earth 5.1.2 geography. Bundled IBM Plex Sans glyphs use the SIL Open Font
License. The build remains an internal prototype.

## Run the offline acceptance test

Start a dedicated x86-64 Android emulator with a current Android System WebView.
The bundle uses WebGL 2 and modern AbortSignal APIs.
Unlock it and wait for Android to finish booting. Run the test with the SDK's
`adb` on PATH and Node 20.19+ (or Node 22+). Substitute the emulator serial from
`adb devices`.

```bash
ANDROID_SERIAL=emulator-5554 node --experimental-websocket android/e2e/offline.mjs
```

Set `EVERYLINE_USE_INSTALLED=1` to rerun against the installed debug APK.
The test replaces the debug app's local data and leaves the emulator in airplane
mode with Wi-Fi and mobile data disabled. It installs the APK, checks that the
manifest omits Internet access, verifies visible rail features, junction connectors, and archive
reads, searches for Hamburg Hauptbahnhof via WebView touch and text input,
selects the result, and checks that selection returns after a force-stop.
Screenshots are saved to `.codex-tmp/android-e2e/`. A newer or differently scoped
data build may require updating the expected Hamburg result.

The slice covers the rail map and station lookup. The basemap has no street
detail. Detailed line inspection, punctuality, construction, departures and
routing are outside this first implementation. Phone performance, repeated renderer recovery and downloadable data packs remain
separate gates. The activity offers a reload after a WebView renderer exit.

## Initial emulator results

The 51 MiB debug APK installed on the Android 14 and Android 16 AOSP x86-64
emulators. Both runs confirmed airplane mode and no default network before
first launch. WebView 113 on Android 14 exited before map rendering, including
with the alternate software graphics backend. The app displayed its reload
action. WebView 133 on Android 16 trapped in native Chromium during startup.
Android 11 timed out during APK installation. The host account lacked KVM
access, so these runs used software CPU emulation.

Map rendering, search, selection, and restart remain unverified on Android.
A separate Chromium smoke check with simulated APK reads rendered the bundled
rail map and selected Hamburg Hauptbahnhof with its service list. Android
lint, TypeScript, ESLint, and targeted station index, style, and tile source
tests passed.
