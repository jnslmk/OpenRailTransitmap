package maps.everyline.offline

import android.app.Activity
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.provider.OpenableColumns
import android.util.Log
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Button
import androidx.webkit.WebViewAssetLoader
import maps.everyline.offline.routing.BRouterTrackSummarizer
import maps.everyline.offline.routing.BikeProfileResolver
import maps.everyline.offline.routing.BikeRouteRequest
import maps.everyline.offline.routing.BikeRouteResult
import maps.everyline.offline.routing.BikeRoutingEngine
import maps.everyline.offline.routing.EmbeddedBRouterEngine
import java.io.ByteArrayInputStream
import java.io.IOException
import java.nio.ByteBuffer
import java.util.concurrent.Executors
import org.json.JSONObject

class MainActivity : Activity() {
    private var webView: WebView? = null
    private lateinit var bikeEngine: EmbeddedBRouterEngine
    private val importExecutor = Executors.newSingleThreadExecutor { runnable ->
        Thread(runnable, "everyline-rd5-import").apply { isDaemon = true }
    }
    private val bikeResolver: BikeProfileResolver by lazy {
        val config = assets.open("brouter/bike-profiles.json").bufferedReader().use { it.readText() }
        BikeProfileResolver(config)
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        // Lazy: EmbeddedBRouterEngine does not read lookups.dat or .rd5 tiles until first bike query.
        bikeEngine = EmbeddedBRouterEngine(applicationContext)

        val loader = WebViewAssetLoader.Builder()
            .addPathHandler("/assets/", WebViewAssetLoader.AssetsPathHandler(this))
            .build()

        val view = WebView(this).apply {
            settings.javaScriptEnabled = true
            settings.domStorageEnabled = true
            settings.allowFileAccess = false
            settings.allowContentAccess = false
            settings.blockNetworkLoads = true
            if (applicationInfo.flags and android.content.pm.ApplicationInfo.FLAG_DEBUGGABLE != 0) {
                WebView.setWebContentsDebuggingEnabled(true)
            }
            webViewClient = object : WebViewClient() {
                override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest) =
                    !request.url.isBundledAsset() || request.url.path != "/assets/index.html"

                override fun shouldInterceptRequest(
                    view: WebView,
                    request: WebResourceRequest
                ): WebResourceResponse {
                    val url = request.url
                    if (!url.isTrustedOrigin() || request.method != "GET") {
                        Log.w("EverylineOffline", "Blocked a non-bundled request")
                        return emptyResponse(403, "Forbidden")
                    }
                    when (url.path) {
                        "/assets/tiles/rail.pmtiles" -> return readArchiveRange(url, "tiles/rail.pmtiles")
                        "/assets/tiles/basemap.pmtiles" -> return readArchiveRange(url, "tiles/basemap.pmtiles")
                        "/api/bike-coverage" -> return handleBikeCoverage()
                        "/api/bike-route" -> return handleBikeRoute(url)
                        "/api/bike-route/cancel" -> return handleBikeCancel(url)
                        "/api/bike-import" -> return handleBikeImportTrigger()
                    }
                    if (!url.isBundledAsset()) {
                        return emptyResponse(404, "Not Found")
                    }
                    return loader.shouldInterceptRequest(url) ?: emptyResponse(404, "Not Found")
                }

                override fun onRenderProcessGone(
                    view: WebView,
                    detail: RenderProcessGoneDetail
                ): Boolean {
                    Log.w("EverylineOffline", "WebView renderer exited (crashed=${detail.didCrash()})")
                    if (webView === view) {
                        webView = null
                        setContentView(Button(this@MainActivity).apply {
                            text = "Reload offline map"
                            setOnClickListener { recreate() }
                        })
                    }
                    view.destroy()
                    return true
                }
            }
        }
        webView = view
        setContentView(view)
        view.loadUrl("https://appassets.androidplatform.net/assets/index.html")
    }

    private fun Uri.isTrustedOrigin() =
        scheme == "https" && authority == WebViewAssetLoader.DEFAULT_DOMAIN

    private fun Uri.isBundledAsset() =
        isTrustedOrigin() && path?.startsWith("/assets/") == true

    private fun handleBikeCoverage(): WebResourceResponse {
        val coverage = bikeEngine.installedCoverage()
        return jsonResponse(200, "OK", BRouterTrackSummarizer.coverageToJsonString(coverage))
    }

    private fun handleBikeCancel(url: Uri): WebResourceResponse {
        bikeEngine.cancel(url.getQueryParameter("reqId"))
        return emptyResponse(204, "No Content")
    }

    private fun handleBikeImportTrigger(): WebResourceResponse {
        runOnUiThread {
            val intent = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
                addCategory(Intent.CATEGORY_OPENABLE)
                type = "*/*"
            }
            @Suppress("DEPRECATION")
            startActivityForResult(intent, REQUEST_IMPORT_RD5)
        }
        return jsonResponse(202, "Accepted", """{"started":true}""")
    }

    @Suppress("DEPRECATION")
    override fun onActivityResult(requestCode: Int, resultCode: Int, data: Intent?) {
        super.onActivityResult(requestCode, resultCode, data)
        if (requestCode != REQUEST_IMPORT_RD5 || resultCode != RESULT_OK) return
        val uri = data?.data ?: return
        val fileName = resolveDisplayName(uri) ?: return
        importExecutor.execute {
            val detail = try {
                val stream = contentResolver.openInputStream(uri)
                    ?: throw IOException("Could not open selected file")
                val tileName = stream.use { bikeEngine.packStore.importRd5Stream(fileName, it) }
                Log.i("EverylineOffline", "Imported offline bike tile $tileName")
                JSONObject().put("ok", true).put("tile", tileName)
            } catch (err: IOException) {
                Log.w("EverylineOffline", "Failed to import .rd5 tile: ${err.message}")
                JSONObject().put("ok", false).put("error", err.message ?: "Failed to import .rd5 tile")
            }
            val detailJson = detail.toString()
            webView?.post {
                webView?.evaluateJavascript(
                    "window.dispatchEvent(new CustomEvent('everyline:bike-coverage-changed',{detail:$detailJson}))",
                    null
                )
            }
        }
    }

    private fun resolveDisplayName(uri: Uri): String? {
        contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { cursor ->
            if (cursor.moveToFirst()) {
                val idx = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                if (idx >= 0) return cursor.getString(idx)
            }
        }
        return uri.lastPathSegment
    }

    private fun handleBikeRoute(url: Uri): WebResourceResponse {
        val from = BikeProfileResolver.parseLatLon(url.getQueryParameter("from"))
        val to = BikeProfileResolver.parseLatLon(url.getQueryParameter("to"))
        if (from == null || to == null) {
            return jsonResponse(
                400,
                "Bad Request",
                BRouterTrackSummarizer.failureToJsonString(
                    BikeRouteResult.Failure(400, "invalid", "Invalid or missing from/to coordinates")
                )
            )
        }
        val options = bikeResolver.parseStrictApiOptions(
            preset = url.getQueryParameter("preset"),
            surface = url.getQueryParameter("surface"),
            routes = url.getQueryParameter("routes"),
            signals = url.getQueryParameter("signals"),
            hills = url.getQueryParameter("hills")
        ) ?: return jsonResponse(
            400,
            "Bad Request",
            BRouterTrackSummarizer.failureToJsonString(
                BikeRouteResult.Failure(400, "invalid", "Invalid bike routing options")
            )
        )

        val engine: BikeRoutingEngine = bikeEngine
        return when (val result = engine.route(
            BikeRouteRequest(
                from = from,
                to = to,
                options = options,
                reqId = url.getQueryParameter("reqId")
            )
        )) {
            is BikeRouteResult.Success -> jsonResponse(
                200,
                "OK",
                BRouterTrackSummarizer.toJsonString(result)
            )
            is BikeRouteResult.Failure -> jsonResponse(
                result.status,
                reasonPhrase(result.status),
                BRouterTrackSummarizer.failureToJsonString(result)
            )
        }
    }

    private fun readArchiveRange(url: Uri, path: String): WebResourceResponse {
        val offset = url.getQueryParameter("offset")?.toLongOrNull()
        val length = url.getQueryParameter("length")?.toIntOrNull()
        if (offset == null || offset < 0 || length == null || length !in 1..MAX_RANGE_BYTES) {
            return emptyResponse(400, "Invalid archive range")
        }
        return try {
            // Uncompressed APK asset. Each request owns its file descriptor and bounded buffer.
            assets.openFd(path).use { asset ->
                if (offset > asset.length - length) {
                    return emptyResponse(416, "Range Not Satisfiable")
                }
                val bytes = ByteArray(length)
                asset.createInputStream().use { stream ->
                    val channel = stream.channel
                    val buffer = ByteBuffer.wrap(bytes)
                    while (buffer.hasRemaining()) {
                        val count = channel.read(buffer, asset.startOffset + offset + buffer.position())
                        if (count <= 0) throw IOException("Incomplete archive range")
                    }
                }
                WebResourceResponse(
                    "application/octet-stream", null, 200, "OK",
                    mapOf("Cache-Control" to "no-store"), ByteArrayInputStream(bytes)
                )
            }
        } catch (_: IOException) {
            emptyResponse(500, "Bundled map archive unavailable")
        }
    }

    private fun jsonResponse(status: Int, reason: String, json: String) = WebResourceResponse(
        "application/json",
        "UTF-8",
        status,
        reason,
        mapOf("Cache-Control" to "no-store"),
        ByteArrayInputStream(json.toByteArray(Charsets.UTF_8))
    )

    private fun emptyResponse(status: Int, reason: String) = WebResourceResponse(
        "text/plain", "UTF-8", status, reason, emptyMap(), ByteArrayInputStream(ByteArray(0))
    )

    private fun reasonPhrase(status: Int): String = when (status) {
        400 -> "Bad Request"
        422 -> "Unprocessable Entity"
        504 -> "Gateway Timeout"
        else -> "Internal Server Error"
    }

    override fun onDestroy() {
        importExecutor.shutdownNow()
        bikeEngine.close()
        webView?.let { view ->
            (view.parent as? android.view.ViewGroup)?.removeView(view)
            view.destroy()
        }
        webView = null
        super.onDestroy()
    }

    private companion object {
        const val MAX_RANGE_BYTES = 8 * 1024 * 1024
        const val REQUEST_IMPORT_RD5 = 4101
    }
}
