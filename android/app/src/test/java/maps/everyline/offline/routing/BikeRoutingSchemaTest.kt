package maps.everyline.offline.routing

import org.json.JSONArray
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/**
 * Cross-platform parity test asserting Kotlin's `BikeProfileResolver` matches
 * every fixture case in `shared/brouter/fixtures/option-cases.json` identically
 * to `shared/bike-routing.ts`.
 */
class BikeRoutingSchemaTest {
    private fun sharedBrouterDir(): File {
        val candidates = listOf(
            File("../../shared/brouter"),
            File("../shared/brouter"),
            File("shared/brouter")
        )
        return candidates.firstOrNull { it.isDirectory }
            ?: error("Could not locate shared/brouter from ${File(".").absolutePath}")
    }

    @Test
    fun matchesSharedOptionCasesFixtures() {
        val dir = sharedBrouterDir()
        val resolver = BikeProfileResolver(File(dir, "bike-profiles.json").readText())
        val cases = JSONArray(File(dir, "fixtures/option-cases.json").readText())
        assertTrue("Expected at least 25 option parity cases", cases.length() >= 25)

        for (i in 0 until cases.length()) {
            val tc = cases.getJSONObject(i)
            val name = tc.getString("name")
            val input = tc.getJSONObject("input")
            val expectedObj = tc.getJSONObject("expected")
            val expected = BikeRouteOptions(
                preset = expectedObj.getString("preset"),
                surface = expectedObj.getString("surface"),
                bikeRoutes = expectedObj.getString("bikeRoutes"),
                avoidSignals = expectedObj.getString("avoidSignals"),
                avoidHills = expectedObj.getString("avoidHills")
            )

            val preset = input.optString("preset").takeIf { input.has("preset") }
            val surface = input.optString("surface").takeIf { input.has("surface") }
            val bikeRoutes = input.optString("bikeRoutes").takeIf { input.has("bikeRoutes") }
            val avoidSignals = input.optString("avoidSignals").takeIf { input.has("avoidSignals") }
            val avoidHills = input.optString("avoidHills").takeIf { input.has("avoidHills") }

            val normalized = resolver.normalize(preset, surface, bikeRoutes, avoidSignals, avoidHills)
            assertEquals("normalize mismatch for '$name'", expected, normalized)

            val resolved = resolver.resolve(normalized)
            assertEquals("profileName mismatch for '$name'", tc.getString("profileName"), resolved.profileName)

            val expectedKv = tc.getJSONObject("keyValues")
            val kvKeys = expectedKv.keys()
            while (kvKeys.hasNext()) {
                val key = kvKeys.next()
                assertEquals(
                    "keyValue '$key' mismatch for '$name'",
                    expectedKv.getString(key),
                    resolved.keyValues[key]
                )
            }

            val strict = resolver.parseStrictApiOptions(preset, surface, bikeRoutes, avoidSignals, avoidHills)
            if (tc.optBoolean("strictInvalid", false)) {
                assertNull("expected strict rejection for '$name'", strict)
            } else {
                assertEquals("strict parse mismatch for '$name'", expected, strict)
            }
        }
    }

    @Test
    fun derivesExpectedRd5TileNamesAndBounds() {
        assertEquals("E5_N50", Rd5PackStore.tileNameFor(LatLon(52.3767, 9.7410)))
        assertEquals("E10_N50", Rd5PackStore.tileNameFor(LatLon(53.5529, 10.0067)))
        assertEquals("E5_N45", Rd5PackStore.tileNameFor(LatLon(48.7758, 9.1829)))
        assertEquals("E10_N45", Rd5PackStore.tileNameFor(LatLon(48.1351, 11.5820)))

        val bounds = Rd5PackStore.parseTileBounds("E5_N50.rd5")!!
        assertEquals(5.0, bounds[0], 0.001)
        assertEquals(50.0, bounds[1], 0.001)
        assertEquals(10.0, bounds[2], 0.001)
        assertEquals(55.0, bounds[3], 0.001)
    }
}
