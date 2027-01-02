package maps.everyline.offline.routing

/**
 * Platform-neutral offline bike routing engine boundary.
 *
 * `EmbeddedBRouterEngine` implements this with in-process `brouter-core`; a
 * future `AidlBRouterEngine` can plug in behind the same interface without
 * modifying `MainActivity` or the WebView bridge.
 */
interface BikeRoutingEngine {
    fun installedCoverage(): BikeCoverage
    fun route(request: BikeRouteRequest): BikeRouteResult
    fun cancel(reqId: String?)
    fun close()
}

data class LatLon(val lat: Double, val lon: Double)

data class BikeRouteOptions(
    val preset: String,
    val surface: String,
    val bikeRoutes: String,
    val avoidSignals: String,
    val avoidHills: String
)

data class BikeRouteRequest(
    val from: LatLon,
    val to: LatLon,
    val options: BikeRouteOptions,
    val reqId: String? = null
)

data class BikeCoverage(
    val available: Boolean,
    val tiles: List<String>,
    /** Each entry is `[minLon, minLat, maxLon, maxLat]`. */
    val bounds: List<DoubleArray>,
    val updatedAt: String? = null
)

data class BikeSurfaceBreakdown(
    val pavedPct: Int,
    val compactedPct: Int,
    val unpavedPct: Int,
    val unknownPct: Int
)

data class BikeRouteSummary(
    val profileVersion: String,
    val options: BikeRouteOptions,
    val distanceM: Int,
    val durationS: Int,
    val ascentM: Int,
    val descentM: Int,
    val surface: BikeSurfaceBreakdown,
    val bikeRoutePct: Int,
    val signalCount: Int,
    val dataTimestamp: String? = null
)

sealed class BikeRouteResult {
    data class Success(
        val summary: BikeRouteSummary,
        val geometry: List<DoubleArray>
    ) : BikeRouteResult()

    data class Failure(
        val status: Int,
        val reason: String,
        val error: String,
        val missingTiles: List<String> = emptyList(),
        val maxDistanceKm: Int? = null
    ) : BikeRouteResult()
}
