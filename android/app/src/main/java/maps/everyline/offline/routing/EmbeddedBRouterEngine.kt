package maps.everyline.offline.routing

import android.content.Context
import btools.router.OsmNodeNamed
import btools.router.RoutingContext
import btools.router.RoutingEngine
import java.io.File
import java.util.concurrent.Callable
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicReference

/**
 * In-process offline BRouter engine backed by `brouter-core` (MIT).
 *
 * Key runtime guarantees for 4 GB Android devices:
 * - **Lazy init**: never loads `lookups.dat` or extracts `.brf` assets during
 *   Explore startup (zero cold-start penalty).
 * - **Single-flight serialized executor**: starting a new route immediately
 *   terminates any active `RoutingEngine` so at most one A* search allocates
 *   heap at a time.
 * - **Bounded memory & wall-clock**: caps `RoutingContext.memoryclass` to 32 MB
 *   and enforces a 10 s `maxRunningTime`.
 */
class EmbeddedBRouterEngine(
    private val context: Context,
    val packStore: Rd5PackStore = Rd5PackStore(File(context.filesDir, "brouter/segments4")),
    private val memoryClassMb: Int = 32,
    private val maxRunningTimeMs: Long = 10_000L
) : BikeRoutingEngine {

    private data class ActiveRun(val reqId: String?, val engine: RoutingEngine)

    private val executor = Executors.newSingleThreadExecutor { runnable ->
        Thread(runnable, "everyline-brouter").apply { isDaemon = true }
    }
    private val activeRun = AtomicReference<ActiveRun?>(null)
    private val cancelledReqIds = java.util.Collections.synchronizedSet(LinkedHashSet<String>())
    private val profilesDir = File(context.filesDir, "brouter/profiles")

    @Volatile
    private var initializedResolver: BikeProfileResolver? = null

    private fun ensureInitialized(): BikeProfileResolver {
        initializedResolver?.let { return it }
        synchronized(this) {
            initializedResolver?.let { return it }
            if (!profilesDir.exists()) profilesDir.mkdirs()
            val configText = context.assets.open("brouter/bike-profiles.json")
                .bufferedReader().use { it.readText() }
            val resolver = BikeProfileResolver(configText)

            // Sync curated MIT templates + lookups.dat from APK assets into filesDir/brouter/profiles/.
            // ProfileCache reads lookups.dat from the same directory as the .brf files.
            val stampFile = File(profilesDir, ".version")
            val currentStamp = if (stampFile.isFile) stampFile.readText().trim() else ""
            if (currentStamp != resolver.profileVersion || !File(profilesDir, "lookups.dat").isFile) {
                for (assetName in BUNDLED_BROUTER_ASSETS) {
                    context.assets.open("brouter/$assetName").use { input ->
                        File(profilesDir, assetName).outputStream().use { out ->
                            input.copyTo(out)
                        }
                    }
                }
                stampFile.writeText(resolver.profileVersion)
            }
            initializedResolver = resolver
            return resolver
        }
    }

    override fun installedCoverage(): BikeCoverage = packStore.installedCoverage()

    override fun cancel(reqId: String?) {
        if (reqId != null) {
            synchronized(cancelledReqIds) {
                if (cancelledReqIds.size >= 64) {
                    val it = cancelledReqIds.iterator()
                    if (it.hasNext()) {
                        it.next()
                        it.remove()
                    }
                }
                cancelledReqIds.add(reqId)
            }
        }
        val current = activeRun.get() ?: return
        if (reqId == null || current.reqId == reqId) {
            current.engine.terminate()
        }
    }

    override fun route(request: BikeRouteRequest): BikeRouteResult {
        val distanceM = BikeProfileResolver.haversineDistanceM(request.from, request.to)
        if (distanceM < BikeProfileResolver.MIN_DISTANCE_M) {
            return BikeRouteResult.Failure(
                status = 400,
                reason = "invalid",
                error = "Origin and destination are too close"
            )
        }
        if (distanceM > BikeProfileResolver.MAX_DISTANCE_KM * 1000.0) {
            return BikeRouteResult.Failure(
                status = 422,
                reason = "too-far",
                error = "Bike routes are limited to ${BikeProfileResolver.MAX_DISTANCE_KM} km",
                maxDistanceKm = BikeProfileResolver.MAX_DISTANCE_KM
            )
        }

        val missingTiles = packStore.missingTilesFor(request.from, request.to)
        if (missingTiles.isNotEmpty()) {
            return BikeRouteResult.Failure(
                status = 422,
                reason = "out-of-coverage",
                error = "Missing offline bike routing tiles: ${missingTiles.joinToString(", ")}",
                missingTiles = missingTiles
            )
        }

        // Terminate any prior in-flight calculation before queuing the new one.
        activeRun.get()?.engine?.terminate()

        return try {
            executor.submit(Callable { executeSingleFlight(request) }).get()
        } catch (err: Exception) {
            BikeRouteResult.Failure(
                status = 500,
                reason = "server",
                error = err.message ?: "Offline bike routing failed"
            )
        }
    }

    private fun executeSingleFlight(request: BikeRouteRequest): BikeRouteResult {
        if (request.reqId != null && cancelledReqIds.remove(request.reqId)) {
            return BikeRouteResult.Failure(
                status = 504,
                reason = "timeout",
                error = "Route calculation cancelled"
            )
        }
        val resolver = ensureInitialized()
        val resolved = resolver.resolve(request.options)

        val rc = RoutingContext().apply {
            localFunction = File(profilesDir, resolved.profileFile).absolutePath
            keyValues = HashMap(resolved.keyValues)
            memoryclass = memoryClassMb
        }

        val waypoints = listOf(
            toOsmNode("from", request.from),
            toOsmNode("to", request.to)
        )

        val engine = RoutingEngine(
            null,
            null,
            packStore.segmentsDir,
            waypoints,
            rc,
            RoutingEngine.BROUTER_ENGINEMODE_ROUTING
        )
        engine.quite = true
        val run = ActiveRun(request.reqId, engine)
        activeRun.set(run)

        return try {
            engine.doRun(maxRunningTimeMs)
            val errMsg = engine.errorMessage
            if (errMsg != null) {
                val reason = when {
                    errMsg.contains("datafile", ignoreCase = true) -> "out-of-coverage"
                    errMsg.contains("timeout", ignoreCase = true) ||
                        errMsg.contains("time-out", ignoreCase = true) -> "timeout"
                    else -> "server"
                }
                val status = when (reason) {
                    "out-of-coverage" -> 422
                    "timeout" -> 504
                    else -> 422
                }
                BikeRouteResult.Failure(status = status, reason = reason, error = errMsg)
            } else {
                val track = engine.foundTrack
                if (track == null || track.nodes.size < 2) {
                    BikeRouteResult.Failure(
                        status = 422,
                        reason = "invalid",
                        error = "No cycling route found between selected points"
                    )
                } else {
                    BRouterTrackSummarizer.fromOsmTrack(
                        track = track,
                        options = request.options,
                        profileVersion = resolved.profileVersion,
                        rules = resolver.tagClassification,
                        dataTimestamp = packStore.readUpdatedAt()
                    )
                }
            }
        } finally {
            activeRun.compareAndSet(run, null)
        }
    }

    override fun close() {
        activeRun.getAndSet(null)?.engine?.terminate()
        executor.shutdownNow()
    }

    companion object {
        private val BUNDLED_BROUTER_ASSETS = listOf(
            "lookups.dat",
            "everyline-commute.brf",
            "everyline-shortest.brf",
            "everyline-road.brf",
            "everyline-gravel.brf"
        )

        private fun toOsmNode(name: String, pt: LatLon): OsmNodeNamed = OsmNodeNamed().apply {
            this.name = name
            ilon = ((pt.lon + 180.0) * 1_000_000.0 + 0.5).toInt()
            ilat = ((pt.lat + 90.0) * 1_000_000.0 + 0.5).toInt()
        }
    }
}
