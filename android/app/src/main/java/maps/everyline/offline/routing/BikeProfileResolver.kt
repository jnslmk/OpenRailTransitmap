package maps.everyline.offline.routing

import org.json.JSONObject
import kotlin.math.asin
import kotlin.math.cos
import kotlin.math.min
import kotlin.math.sin
import kotlin.math.sqrt

data class ResolvedBRouterProfile(
    val profileName: String,
    val profileFile: String,
    val profileVersion: String,
    val keyValues: Map<String, String>
)

data class TagClassificationRules(
    val pavedSurfaces: Set<String>,
    val compactedSurfaces: Set<String>,
    val unpavedSurfaces: Set<String>,
    val tracktypeFallback: Map<String, String>,
    val bikeRouteTags: Set<String>,
    val cyclewayKeys: Set<String>,
    val cyclewayExcludedValues: Set<String>,
    val signalNodeTags: Set<String>
)

/**
 * Loads `shared/brouter/bike-profiles.json` so Android and the TypeScript web
 * proxy share the exact same option normalization, profile mapping, and OSM
 * tag classification rules.
 */
class BikeProfileResolver(configJson: String) {
    val profileVersion: String
    private val presetProfiles: Map<String, Pair<String, String>>
    private val presetDefaults: Map<String, BikeRouteOptions>
    private val keyMappings: Map<String, Pair<String, Map<String, String>>>
    val tagClassification: TagClassificationRules

    init {
        val root = JSONObject(configJson)
        profileVersion = root.getString("profileVersion")

        val presetsObj = root.getJSONObject("presets")
        val profiles = mutableMapOf<String, Pair<String, String>>()
        val defaults = mutableMapOf<String, BikeRouteOptions>()
        val presetKeys = presetsObj.keys()
        while (presetKeys.hasNext()) {
            val preset = presetKeys.next()
            val spec = presetsObj.getJSONObject(preset)
            profiles[preset] = spec.getString("profileName") to spec.getString("profileFile")
            val def = spec.getJSONObject("defaults")
            defaults[preset] = BikeRouteOptions(
                preset = preset,
                surface = def.getString("surface"),
                bikeRoutes = def.getString("bikeRoutes"),
                avoidSignals = def.getString("avoidSignals"),
                avoidHills = def.getString("avoidHills")
            )
        }
        presetProfiles = profiles
        presetDefaults = defaults

        val kvRoot = root.getJSONObject("keyValueMappings")
        val mappings = mutableMapOf<String, Pair<String, Map<String, String>>>()
        val kvKeys = kvRoot.keys()
        while (kvKeys.hasNext()) {
            val field = kvKeys.next()
            val entry = kvRoot.getJSONObject(field)
            val brouterKey = entry.getString("key")
            val valsObj = entry.getJSONObject("values")
            val valMap = mutableMapOf<String, String>()
            val vKeys = valsObj.keys()
            while (vKeys.hasNext()) {
                val k = vKeys.next()
                valMap[k] = valsObj.getString(k)
            }
            mappings[field] = brouterKey to valMap
        }
        keyMappings = mappings

        val tc = root.getJSONObject("tagClassification")
        val surfaces = tc.getJSONObject("surfaces")
        val tracktypeObj = tc.getJSONObject("tracktypeFallback")
        val tracktypeMap = mutableMapOf<String, String>()
        val ttKeys = tracktypeObj.keys()
        while (ttKeys.hasNext()) {
            val k = ttKeys.next()
            tracktypeMap[k] = tracktypeObj.getString(k)
        }
        tagClassification = TagClassificationRules(
            pavedSurfaces = jsonArrayToSet(surfaces.getJSONArray("paved")),
            compactedSurfaces = jsonArrayToSet(surfaces.getJSONArray("compacted")),
            unpavedSurfaces = jsonArrayToSet(surfaces.getJSONArray("unpaved")),
            tracktypeFallback = tracktypeMap,
            bikeRouteTags = jsonArrayToSet(tc.getJSONArray("bikeRouteTags")),
            cyclewayKeys = jsonArrayToSet(tc.getJSONArray("cyclewayKeys")),
            cyclewayExcludedValues = jsonArrayToSet(tc.getJSONArray("cyclewayExcludedValues")),
            signalNodeTags = jsonArrayToSet(tc.getJSONArray("signalNodeTags"))
        )
    }

    fun normalize(
        preset: String? = null,
        surface: String? = null,
        bikeRoutes: String? = null,
        avoidSignals: String? = null,
        avoidHills: String? = null
    ): BikeRouteOptions {
        val resolvedPreset = if (preset != null && preset in presetDefaults) preset else "commute"
        val def = presetDefaults.getValue(resolvedPreset)
        return BikeRouteOptions(
            preset = resolvedPreset,
            surface = if (surface != null && surface in VALID_SURFACES) surface else def.surface,
            bikeRoutes = if (bikeRoutes != null && bikeRoutes in VALID_ROUTES) bikeRoutes else def.bikeRoutes,
            avoidSignals = if (avoidSignals != null && avoidSignals in VALID_AVOID) avoidSignals else def.avoidSignals,
            avoidHills = if (avoidHills != null && avoidHills in VALID_AVOID) avoidHills else def.avoidHills
        )
    }

    /** Strict API query parser matching `parseBikeRouteApiOptions` in `shared/bike-routing.ts`. */
    fun parseStrictApiOptions(
        preset: String?,
        surface: String?,
        routes: String?,
        signals: String?,
        hills: String?
    ): BikeRouteOptions? {
        if (preset != null && preset !in presetDefaults) return null
        val resolvedPreset = preset ?: "commute"
        val def = presetDefaults.getValue(resolvedPreset)

        if (surface != null && surface !in VALID_SURFACES) return null
        if (routes != null && routes !in VALID_ROUTES) return null
        if (signals != null && signals !in VALID_AVOID) return null
        if (hills != null && hills !in VALID_AVOID) return null

        return BikeRouteOptions(
            preset = resolvedPreset,
            surface = surface ?: def.surface,
            bikeRoutes = routes ?: def.bikeRoutes,
            avoidSignals = signals ?: def.avoidSignals,
            avoidHills = hills ?: def.avoidHills
        )
    }

    fun resolve(options: BikeRouteOptions): ResolvedBRouterProfile {
        val norm = normalize(
            preset = options.preset,
            surface = options.surface,
            bikeRoutes = options.bikeRoutes,
            avoidSignals = options.avoidSignals,
            avoidHills = options.avoidHills
        )
        val (profileName, profileFile) = presetProfiles.getValue(norm.preset)
        val kv = linkedMapOf<String, String>()
        val (surfKey, surfVals) = keyMappings.getValue("surface")
        kv[surfKey] = surfVals.getValue(norm.surface)
        val (routeKey, routeVals) = keyMappings.getValue("bikeRoutes")
        kv[routeKey] = routeVals.getValue(norm.bikeRoutes)
        val (sigKey, sigVals) = keyMappings.getValue("avoidSignals")
        kv[sigKey] = sigVals.getValue(norm.avoidSignals)
        val (hillKey, hillVals) = keyMappings.getValue("avoidHills")
        kv[hillKey] = hillVals.getValue(norm.avoidHills)

        return ResolvedBRouterProfile(
            profileName = profileName,
            profileFile = profileFile,
            profileVersion = profileVersion,
            keyValues = kv
        )
    }

    companion object {
        val VALID_SURFACES = setOf("paved", "mixed", "gravel")
        val VALID_ROUTES = setOf("ignore", "prefer", "stick")
        val VALID_AVOID = setOf("normal", "avoid")
        const val MIN_DISTANCE_M = 25.0
        const val MAX_DISTANCE_KM = 150

        fun parseLatLon(raw: String?): LatLon? {
            if (raw.isNullOrBlank()) return null
            val parts = raw.split(',')
            if (parts.size != 2) return null
            val lat = parts[0].trim().toDoubleOrNull() ?: return null
            val lon = parts[1].trim().toDoubleOrNull() ?: return null
            if (!lat.isFinite() || !lon.isFinite()) return null
            if (lat < -90.0 || lat > 90.0 || lon < -180.0 || lon > 180.0) return null
            return LatLon(lat, lon)
        }

        fun haversineDistanceM(a: LatLon, b: LatLon): Double {
            val r = 6_371_000.0
            val toRad = Math.PI / 180.0
            val dLat = (b.lat - a.lat) * toRad
            val dLon = (b.lon - a.lon) * toRad
            val lat1 = a.lat * toRad
            val lat2 = b.lat * toRad
            val sinLat = sin(dLat / 2.0)
            val sinLon = sin(dLon / 2.0)
            val h = sinLat * sinLat + cos(lat1) * cos(lat2) * sinLon * sinLon
            return 2.0 * r * asin(min(1.0, sqrt(h)))
        }

        private fun jsonArrayToSet(arr: org.json.JSONArray): Set<String> {
            val out = mutableSetOf<String>()
            for (i in 0 until arr.length()) {
                out.add(arr.getString(i))
            }
            return out
        }
    }
}
