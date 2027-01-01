package maps.everyline.offline

import android.app.Activity
import android.net.Uri
import android.os.Bundle
import android.util.Log
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Button
import androidx.webkit.WebViewAssetLoader
import java.io.ByteArrayInputStream
import java.io.IOException
import java.nio.ByteBuffer

class MainActivity : Activity() {
    private var webView: WebView? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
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
                    !request.url.isBundled() || request.url.path != "/assets/index.html"

                override fun shouldInterceptRequest(
                    view: WebView,
                    request: WebResourceRequest
                ): WebResourceResponse {
                    val url = request.url
                    if (!url.isBundled() || request.method != "GET") {
                        Log.w("EverylineOffline", "Blocked a non-bundled request")
                        return emptyResponse(403, "Forbidden")
                    }
                    when (url.path) {
                        "/assets/tiles/rail.pmtiles" -> return readArchiveRange(url, "tiles/rail.pmtiles")
                        "/assets/tiles/basemap.pmtiles" -> return readArchiveRange(url, "tiles/basemap.pmtiles")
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

    private fun Uri.isBundled() = scheme == "https" &&
        authority == WebViewAssetLoader.DEFAULT_DOMAIN && path?.startsWith("/assets/") == true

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

    private fun emptyResponse(status: Int, reason: String) = WebResourceResponse(
        "text/plain", "UTF-8", status, reason, emptyMap(), ByteArrayInputStream(ByteArray(0))
    )

    override fun onDestroy() {
        webView?.let { view ->
            (view.parent as? android.view.ViewGroup)?.removeView(view)
            view.destroy()
        }
        webView = null
        super.onDestroy()
    }

    private companion object {
        const val MAX_RANGE_BYTES = 8 * 1024 * 1024
    }
}
