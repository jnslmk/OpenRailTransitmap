package maps.everyline.offline.routing

import org.json.JSONObject
import java.io.File
import java.io.IOException
import java.io.InputStream
import java.nio.file.AtomicMoveNotSupportedException
import java.nio.file.Files
import java.nio.file.StandardCopyOption
import kotlin.math.abs
import kotlin.math.floor

/**
 * Manages externally stored `.rd5` regional tiles under
 * `context.filesDir/brouter/segments4/` (kept outside the base APK so
 * `brouter-core` can open them via `RandomAccessFile` and the APK stays small).
 */
class Rd5PackStore(val segmentsDir: File) {
    fun installedCoverage(): BikeCoverage {
        if (!segmentsDir.isDirectory) {
            return BikeCoverage(available = false, tiles = emptyList(), bounds = emptyList())
        }
        val tileFiles = segmentsDir.listFiles { file ->
            file.isFile && file.length() > 0L && TILE_REGEX.matches(file.name)
        }?.sortedBy { it.name }.orEmpty()

        val tiles = mutableListOf<String>()
        val bounds = mutableListOf<DoubleArray>()
        for (file in tileFiles) {
            val parsed = parseTileBounds(file.name) ?: continue
            tiles.add(file.name.removeSuffix(".rd5"))
            bounds.add(parsed)
        }
        return BikeCoverage(
            available = tiles.isNotEmpty(),
            tiles = tiles,
            bounds = bounds,
            updatedAt = readUpdatedAt()
        )
    }

    /** Return missing 5°×5° tile names required to cover `from` and `to`. */
    fun missingTilesFor(from: LatLon, to: LatLon): List<String> {
        val required = linkedSetOf(tileNameFor(from), tileNameFor(to))
        return required.filter { name ->
            val file = File(segmentsDir, "$name.rd5")
            !file.isFile || file.length() <= 0L
        }
    }

    /**
     * Atomically imports a user-selected `.rd5` file (e.g. via SAF
     * `ACTION_OPEN_DOCUMENT`) without requiring any `INTERNET` permission.
     */
    @Throws(IOException::class)
    fun importRd5Stream(fileName: String, input: InputStream): String {
        val cleanName = File(fileName).name
        if (!TILE_REGEX.matches(cleanName)) {
            throw IOException("Unsupported filename: expected a BRouter .rd5 tile like E5_N50.rd5")
        }
        if (!segmentsDir.exists() && !segmentsDir.mkdirs()) {
            throw IOException("Could not create BRouter segments directory")
        }
        val staging = File(segmentsDir, ".$cleanName.tmp")
        val target = File(segmentsDir, cleanName)
        var totalBytes = 0L
        try {
            staging.outputStream().use { out ->
                val buf = ByteArray(64 * 1024)
                while (true) {
                    val read = input.read(buf)
                    if (read <= 0) break
                    out.write(buf, 0, read)
                    totalBytes += read
                }
            }
            if (totalBytes < MIN_RD5_BYTES) {
                throw IOException("Selected .rd5 file is unexpectedly small ($totalBytes bytes)")
            }
            try {
                Files.move(
                    staging.toPath(),
                    target.toPath(),
                    StandardCopyOption.REPLACE_EXISTING,
                    StandardCopyOption.ATOMIC_MOVE
                )
            } catch (_: AtomicMoveNotSupportedException) {
                Files.move(
                    staging.toPath(),
                    target.toPath(),
                    StandardCopyOption.REPLACE_EXISTING
                )
            }
            return cleanName.removeSuffix(".rd5")
        } catch (err: IOException) {
            staging.delete()
            throw err
        }
    }

    fun readUpdatedAt(): String? {
        val manifest = File(segmentsDir, "manifest.json")
        if (!manifest.isFile) return null
        return try {
            val raw = JSONObject(manifest.readText())
            raw.optString("updatedAt").takeIf { it.isNotBlank() }
        } catch (_: Exception) {
            null
        }
    }

    companion object {
        private val TILE_REGEX = Regex("^([EW])(\\d+)_([NS])(\\d+)\\.rd5$")
        private const val MIN_RD5_BYTES = 1024L

        fun tileNameFor(point: LatLon): String {
            val lonBase = (floor(point.lon / 5.0).toInt()) * 5
            val latBase = (floor(point.lat / 5.0).toInt()) * 5
            val lonPrefix = if (lonBase < 0) "W" else "E"
            val latPrefix = if (latBase < 0) "S" else "N"
            return "$lonPrefix${abs(lonBase)}_$latPrefix${abs(latBase)}"
        }

        fun parseTileBounds(fileName: String): DoubleArray? {
            val match = TILE_REGEX.matchEntire(fileName) ?: return null
            val lonDir = match.groupValues[1]
            val lonNum = match.groupValues[2].toIntOrNull() ?: return null
            val latDir = match.groupValues[3]
            val latNum = match.groupValues[4].toIntOrNull() ?: return null
            val minLon = (if (lonDir == "W") -lonNum else lonNum).toDouble()
            val minLat = (if (latDir == "S") -latNum else latNum).toDouble()
            return doubleArrayOf(minLon, minLat, minLon + 5.0, minLat + 5.0)
        }
    }
}
