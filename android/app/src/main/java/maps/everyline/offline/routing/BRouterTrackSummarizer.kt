package maps.everyline.offline.routing

import btools.router.OsmTrack
import org.json.JSONArray
import org.json.JSONObject
import java.math.BigDecimal
import java.math.RoundingMode
import kotlin.math.floor
import kotlin.math.max
import kotlin.math.roundToInt

/**
 * Computes `BikeRouteSummary` and compact JSON payloads from BRouter `OsmTrack`
 * or raw message rows using the exact same OSM tag classification and filtered
 * descent algorithm as `shared/bike-routing.ts`.
 */
object BRouterTrackSummarizer {
    private const val DIST_COL = 3
    private const val WAY_TAGS_COL = 9
    private const val NODE_TAGS_COL = 10

    enum class SurfaceBucket { PAVED, COMPACTED, UNPAVED, UNKNOWN }

    data class WayClassification(val surface: SurfaceBucket, val bikeRoute: Boolean)

    fun classifyWayTags(wayTags: String, rules: TagClassificationRules): WayClassification {
        var surfaceTag: String? = null
        var tracktypeTag: String? = null
        var bikeRoute = false

        for (token in wayTags.trim().split(Regex("\\s+"))) {
            if (token.isEmpty()) continue
            if (token in rules.bikeRouteTags) bikeRoute = true
            val eq = token.indexOf('=')
            if (eq <= 0) continue
            val key = token.substring(0, eq)
            val value = token.substring(eq + 1)
            when {
                key == "surface" && surfaceTag == null -> surfaceTag = value
                key == "tracktype" && tracktypeTag == null -> tracktypeTag = value
                key in rules.cyclewayKeys && value.isNotEmpty() && value !in rules.cyclewayExcludedValues -> {
                    bikeRoute = true
                }
            }
        }

        val surface = when {
            surfaceTag != null && surfaceTag in rules.pavedSurfaces -> SurfaceBucket.PAVED
            surfaceTag != null && surfaceTag in rules.compactedSurfaces -> SurfaceBucket.COMPACTED
            surfaceTag != null && surfaceTag in rules.unpavedSurfaces -> SurfaceBucket.UNPAVED
            surfaceTag == null && tracktypeTag != null -> when (rules.tracktypeFallback[tracktypeTag]) {
                "paved" -> SurfaceBucket.PAVED
                "compacted" -> SurfaceBucket.COMPACTED
                "unpaved" -> SurfaceBucket.UNPAVED
                else -> SurfaceBucket.UNKNOWN
            }
            else -> SurfaceBucket.UNKNOWN
        }
        return WayClassification(surface, bikeRoute)
    }

    fun isSignalNodeTags(nodeTags: String, rules: TagClassificationRules): Boolean {
        if (nodeTags.isBlank()) return false
        for (token in nodeTags.trim().split(Regex("\\s+"))) {
            if (token in rules.signalNodeTags) return true
        }
        return false
    }

    /** Symmetric 10 m hysteresis descent filter matching `computeFilteredDescentM` in TS. */
    fun computeFilteredDescentM(elevations: List<Double>, thresholdM: Double = 10.0): Int {
        var high: Double? = null
        var low: Double? = null
        var descending = false
        var descent = 0.0

        for (elev in elevations) {
            if (!elev.isFinite()) continue
            if (high == null || low == null) {
                high = elev
                low = elev
                continue
            }
            if (!descending) {
                if (elev > high) {
                    high = elev
                } else if (high - elev >= thresholdM) {
                    descending = true
                    low = elev
                }
            } else {
                if (elev < low) {
                    low = elev
                } else if (elev - low >= thresholdM) {
                    descent += high - low
                    descending = false
                    high = elev
                    low = elev
                }
            }
        }
        if (descending && high != null && low != null) {
            descent += high - low
        }
        return descent.roundToInt()
    }

    fun summarizeMessages(
        messages: List<String>,
        rules: TagClassificationRules
    ): Triple<BikeSurfaceBreakdown, Int, Int> {
        var pavedM = 0.0
        var compactedM = 0.0
        var unpavedM = 0.0
        var unknownM = 0.0
        var bikeRouteM = 0.0
        var totalM = 0.0
        var signalCount = 0

        for (line in messages) {
            val cols = line.split('\t')
            val dist = cols.getOrNull(DIST_COL)?.toDoubleOrNull()?.coerceAtLeast(0.0) ?: 0.0
            val wayTags = cols.getOrNull(WAY_TAGS_COL).orEmpty()
            val nodeTags = cols.getOrNull(NODE_TAGS_COL).orEmpty()

            if (dist > 0.0) {
                totalM += dist
                val classified = classifyWayTags(wayTags, rules)
                when (classified.surface) {
                    SurfaceBucket.PAVED -> pavedM += dist
                    SurfaceBucket.COMPACTED -> compactedM += dist
                    SurfaceBucket.UNPAVED -> unpavedM += dist
                    SurfaceBucket.UNKNOWN -> unknownM += dist
                }
                if (classified.bikeRoute) bikeRouteM += dist
            }
            if (isSignalNodeTags(nodeTags, rules)) {
                signalCount++
            }
        }

        val pcts = toRoundedPercentages(doubleArrayOf(pavedM, compactedM, unpavedM, unknownM))
        val bikeRoutePct = if (totalM > 0.0) ((bikeRouteM / totalM) * 100.0).roundToInt() else 0
        return Triple(
            BikeSurfaceBreakdown(pcts[0], pcts[1], pcts[2], pcts[3]),
            bikeRoutePct,
            signalCount
        )
    }

    fun fromOsmTrack(
        track: OsmTrack,
        options: BikeRouteOptions,
        profileVersion: String,
        rules: TagClassificationRules,
        dataTimestamp: String?
    ): BikeRouteResult.Success {
        val geometry = ArrayList<DoubleArray>(track.nodes.size)
        val elevations = ArrayList<Double>(track.nodes.size)
        for (node in track.nodes) {
            val lon = roundCoordinate(node.iLon - 180_000_000)
            val lat = roundCoordinate(node.iLat - 90_000_000)
            geometry.add(doubleArrayOf(lon, lat))
            if (node.sElev != Short.MIN_VALUE) {
                elevations.add(node.elev)
            }
        }

        val ascentM = max(0, track.ascend)
        val descentM = if (elevations.size >= 2) {
            computeFilteredDescentM(elevations)
        } else {
            max(0, ascentM - track.plainAscend)
        }

        val (surface, bikeRoutePct, signalCount) = summarizeMessages(
            track.aggregateMessages(),
            rules
        )
        return BikeRouteResult.Success(
            summary = BikeRouteSummary(
                profileVersion = profileVersion,
                options = options,
                distanceM = max(0, track.distance),
                durationS = max(0, track.totalSeconds),
                ascentM = ascentM,
                descentM = descentM,
                surface = surface,
                bikeRoutePct = bikeRoutePct,
                signalCount = signalCount,
                dataTimestamp = dataTimestamp
            ),
            geometry = geometry
        )
    }

    fun toJsonString(result: BikeRouteResult.Success): String {
        val s = result.summary
        val root = JSONObject()
        val summaryObj = JSONObject().apply {
            put("engine", "brouter")
            put("profileVersion", s.profileVersion)
            put("options", JSONObject().apply {
                put("preset", s.options.preset)
                put("surface", s.options.surface)
                put("bikeRoutes", s.options.bikeRoutes)
                put("avoidSignals", s.options.avoidSignals)
                put("avoidHills", s.options.avoidHills)
            })
            put("distanceM", s.distanceM)
            put("durationS", s.durationS)
            put("ascentM", s.ascentM)
            put("descentM", s.descentM)
            put("surface", JSONObject().apply {
                put("pavedPct", s.surface.pavedPct)
                put("compactedPct", s.surface.compactedPct)
                put("unpavedPct", s.surface.unpavedPct)
                put("unknownPct", s.surface.unknownPct)
            })
            put("bikeRoutePct", s.bikeRoutePct)
            put("signalCount", s.signalCount)
            if (!s.dataTimestamp.isNullOrBlank()) {
                put("dataTimestamp", s.dataTimestamp)
            }
        }
        val geomArr = JSONArray()
        for (pt in result.geometry) {
            geomArr.put(JSONArray().put(pt[0]).put(pt[1]))
        }
        root.put("summary", summaryObj)
        root.put("geometry", geomArr)
        return root.toString()
    }

    fun failureToJsonString(failure: BikeRouteResult.Failure): String {
        val root = JSONObject().apply {
            put("error", failure.error)
            put("reason", failure.reason)
            if (failure.maxDistanceKm != null) put("maxDistanceKm", failure.maxDistanceKm)
            if (failure.missingTiles.isNotEmpty()) {
                val arr = JSONArray()
                for (tile in failure.missingTiles) arr.put(tile)
                put("missingTiles", arr)
            }
        }
        return root.toString()
    }

    fun coverageToJsonString(coverage: BikeCoverage): String {
        val root = JSONObject().apply {
            put("available", coverage.available)
            val tilesArr = JSONArray()
            for (t in coverage.tiles) tilesArr.put(t)
            put("tiles", tilesArr)
            val boundsArr = JSONArray()
            for (b in coverage.bounds) {
                boundsArr.put(JSONArray().put(b[0]).put(b[1]).put(b[2]).put(b[3]))
            }
            put("bounds", boundsArr)
            if (!coverage.updatedAt.isNullOrBlank()) put("updatedAt", coverage.updatedAt)
        }
        return root.toString()
    }

    // Match toFixed(5) on the proxy's parsed six-decimal BRouter coordinates.
    private fun roundCoordinate(microdegrees: Int): Double =
        BigDecimal(microdegrees / 1_000_000.0).setScale(5, RoundingMode.HALF_UP).toDouble()

    private fun toRoundedPercentages(values: DoubleArray): IntArray {
        val total = values.sum()
        if (total <= 0.0) return IntArray(4)
        val exact = DoubleArray(4) { (values[it] / total) * 100.0 }
        val floors = IntArray(4) { floor(exact[it]).toInt() }
        val remainder = 100 - floors.sum()
        val order = (0..3).sortedWith(
            compareByDescending<Int> { exact[it] - floors[it] }.thenBy { it }
        )
        for (k in 0 until remainder) {
            floors[order[k]]++
        }
        return floors
    }
}
