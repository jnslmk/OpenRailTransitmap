package maps.everyline.offline.routing

import btools.router.OsmPathElement
import btools.router.OsmTrack
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

class BRouterTrackSummarizerTest {
    private fun loadRules(): TagClassificationRules {
        val candidates = listOf(
            File("../../shared/brouter/bike-profiles.json"),
            File("../shared/brouter/bike-profiles.json"),
            File("shared/brouter/bike-profiles.json")
        )
        val file = candidates.firstOrNull { it.isFile }
            ?: error("Could not locate shared/brouter/bike-profiles.json")
        return BikeProfileResolver(file.readText()).tagClassification
    }

    @Test
    fun summarizesMessagesIdenticallyToTypeScript() {
        val rules = loadRules()
        val messages = listOf(
            "9741000\t52376700\t55\t6000\t1000\t0\t0\t0\t0\thighway=cycleway surface=asphalt\thighway=traffic_signals\t1200\t0",
            "9760000\t52380000\t80\t2500\t1100\t0\t0\t0\t0\thighway=track surface=compacted route_bicycle_rcn=yes\t\t600\t0",
            "9780000\t52385000\t65\t1000\t1300\t0\t0\t0\t0\thighway=track surface=dirt\trailway=level_crossing\t420\t0",
            "9790000\t52390000\t70\t500\t1100\t0\t0\t0\t0\thighway=residential\thighway=stop\t300\t0"
        )
        val (surface, bikeRoutePct, signalCount) = BRouterTrackSummarizer.summarizeMessages(messages, rules)
        assertEquals(BikeSurfaceBreakdown(60, 25, 10, 5), surface)
        assertEquals(85, bikeRoutePct)
        assertEquals(3, signalCount)

        assertTrue(BRouterTrackSummarizer.isSignalNodeTags("crossing=traffic_signals", rules))
        assertFalse(BRouterTrackSummarizer.isSignalNodeTags("barrier=bollard", rules))
    }

    @Test
    fun filtersElevationJitterForDescent() {
        assertEquals(0, BRouterTrackSummarizer.computeFilteredDescentM(listOf(100.0, 96.0, 101.0, 97.0, 100.0)))
        assertEquals(40, BRouterTrackSummarizer.computeFilteredDescentM(listOf(100.0, 80.0, 85.0, 60.0)))
        assertEquals(50, BRouterTrackSummarizer.computeFilteredDescentM(listOf(55.0, 120.0, 70.0, 70.0)))
    }

    @Test
    fun roundsHalfwayCoordinatesLikeTheProxy() {
        val track = OsmTrack().apply {
            nodes.add(OsmPathElement.create(189_741_005, 142_376_705, Short.MIN_VALUE, null))
        }
        val options = BikeRouteOptions("commute", "mixed", "prefer", "normal", "normal")
        val result = BRouterTrackSummarizer.fromOsmTrack(track, options, "test", loadRules(), null)
        assertArrayEquals(doubleArrayOf(9.74100, 52.37671), result.geometry.single(), 0.0)
    }
}
