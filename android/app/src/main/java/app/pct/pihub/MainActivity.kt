package app.pct.pihub

import android.annotation.SuppressLint
import android.app.DownloadManager
import android.content.BroadcastReceiver
import android.content.Context
import android.content.IntentFilter
import androidx.core.content.ContextCompat
import android.app.AlertDialog
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.text.InputType
import android.webkit.JavascriptInterface
import android.view.ViewGroup
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.provider.Settings
import android.widget.EditText
import android.widget.Toast
import androidx.core.content.FileProvider
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import kotlin.concurrent.thread
import android.widget.FrameLayout
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback

/** Thin shell: loads the Pi Hub gateway (your 2pct.app address) in a WebView. */
class MainActivity : ComponentActivity() {
    private lateinit var web: WebView
    private val prefs by lazy { getSharedPreferences("pihub", MODE_PRIVATE) }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        web = WebView(this).apply {
            layoutParams = FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT)
            settings.javaScriptEnabled = true
            settings.domStorageEnabled = true            // keeps the login token between launches
            settings.mediaPlaybackRequiresUserGesture = false
            settings.mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
            clearCache(true)                             // always start from the gateway's latest page
            settings.cacheMode = WebSettings.LOAD_NO_CACHE
            webChromeClient = WebChromeClient()
            addJavascriptInterface(object {
                @JavascriptInterface fun changeServer() { runOnUiThread { askServer() } }
                @JavascriptInterface fun version(): String = BuildConfig.VERSION_NAME
                @JavascriptInterface fun installUpdate(url: String) { runOnUiThread { startUpdate(url) } }
                @JavascriptInterface fun retry() { runOnUiThread { web.loadUrl(server()) } }
                @JavascriptInterface fun openTailscale() { runOnUiThread { launchTailscale() } }
            }, "PiHubNative")
            webViewClient = object : WebViewClient() {
                override fun onReceivedError(v: WebView, r: WebResourceRequest, e: WebResourceError) {
                    if (r.isForMainFrame) showOffline(e.description?.toString() ?: "")
                }
                override fun shouldOverrideUrlLoading(v: WebView, r: WebResourceRequest): Boolean {
                    val base = Uri.parse(server()).host
                    if (r.url.host == base) return false
                    startActivity(Intent(Intent.ACTION_VIEW, r.url)) // other sites (service links) open outside
                    return true
                }
            }
        }
        setContentView(web)
        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            // Let the page handle Back first (closes a dialog / returns from a tab to Home); on Home, leave the app.
            override fun handleOnBackPressed() {
                web.evaluateJavascript("(window.piHubBack ? window.piHubBack() : false)") { handled ->
                    if (handled != "true") finish()
                }
            }
        })
        if (savedInstanceState != null) web.restoreState(savedInstanceState)
        else web.loadUrl(server())
    }

    /** Phone cannot reach the Pi (usually Tailscale is off). Show a friendly page that reconnects by itself. */
    private fun showOffline(reason: String) {
        val safe = reason.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")
        val html = "<!doctype html><html><head><meta name='viewport' content='width=device-width,initial-scale=1'>" +
            "<style>body{margin:0;padding:28px 22px;background:#0e1014;color:#e8eaee;font:17px/1.45 system-ui,sans-serif}" +
            "h1{font-size:26px;margin:18px 0 8px}p{color:#aab0bc;margin:8px 0}small{color:#778}" +
            "button{display:block;width:100%;margin:12px 0 0;padding:15px;border-radius:12px;border:1px solid #2a2f3a;background:#1a1d24;color:#e8eaee;font:600 17px system-ui}" +
            "button.p{background:#e23048;border-color:#e23048;color:#fff}.dot{display:inline-block;width:10px;height:10px;border-radius:50%;background:#ffb347;margin-right:8px}</style></head><body>" +
            "<div style='font-size:54px'>📡</div><h1>Can't reach your Pi</h1>" +
            "<p>Pi Hub finds your Pi through <b>Tailscale</b>. Turn Tailscale on, and this page reconnects by itself.</p>" +
            "<button class='p' onclick='PiHubNative.openTailscale()'>🔑 Open Tailscale</button>" +
            "<button onclick='PiHubNative.retry()'>🔄 Try again</button>" +
            "<button onclick='PiHubNative.changeServer()'>⚙️ Change server address</button>" +
            "<p style='margin-top:22px'><span class='dot'></span><span id='st'>Waiting for your Pi…</span></p>" +
            "<p><small>Tip: in Tailscale settings, turn on Always-on VPN so it stays connected and Pi Hub works from anywhere.</small></p>" +
            "<p><small>$safe</small></p>" +
            "<script>setInterval(function(){fetch('/api/version',{cache:'no-store'}).then(function(r){if(r.ok){document.getElementById('st').textContent='Connected, opening…';PiHubNative.retry();}}).catch(function(){});},4000);</script>" +
            "</body></html>"
        web.loadDataWithBaseURL(server(), html, "text/html", "utf-8", null)
    }

    private fun launchTailscale() {
        val i = packageManager.getLaunchIntentForPackage("com.tailscale.ipn")
        try {
            if (i != null) startActivity(i)
            else startActivity(Intent(Intent.ACTION_VIEW, Uri.parse("https://play.google.com/store/apps/details?id=com.tailscale.ipn")))
        } catch (_: Exception) {
            Toast.makeText(this, "Open the Tailscale app and turn it on", Toast.LENGTH_LONG).show()
        }
    }

    override fun onSaveInstanceState(out: Bundle) { super.onSaveInstanceState(out); web.saveState(out) }

    /** Address you typed under "Server", otherwise the one built into the app. */
    private fun server(): String = prefs.getString("server", null) ?: BuildConfig.DEFAULT_SERVER

    private fun askServer(first: Boolean = false) {
        val input = EditText(this).apply {
            hint = "https://pi.2pct.app"
            inputType = InputType.TYPE_TEXT_VARIATION_URI
            setText(server())
        }
        AlertDialog.Builder(this)
            .setTitle("Pi Hub server address")
            .setView(input)
            .setCancelable(!first)
            .setPositiveButton("Connect") { _, _ ->
                var v = input.text.toString().trim()
                if (v.isNotEmpty()) {
                    if (!v.startsWith("http")) v = "https://$v"
                    prefs.edit().putString("server", v).apply()
                    web.loadUrl(v)
                }
            }
            .apply { if (!first) setNegativeButton("Cancel", null) }
            .show()
    }

    /** Downloads a newer APK from this project's GitHub releases and hands it to Android's installer.
     *  Same signing key as the installed app, so it installs over it and keeps your settings. */
    private fun startUpdate(url: String) {
        if (!url.startsWith("https://github.com/KRAN-K/PiHub/releases/download/")) {
            Toast.makeText(this, "Refusing to download from an unexpected address", Toast.LENGTH_LONG).show(); return
        }
        if (!packageManager.canRequestPackageInstalls()) {
            Toast.makeText(this, "Allow Pi Hub to install apps, then tap Update again", Toast.LENGTH_LONG).show()
            startActivity(Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:$packageName")))
            return
        }
        Toast.makeText(this, "Downloading update… watch the notification", Toast.LENGTH_LONG).show()
        // The system download manager does the download: it survives this screen closing and uses the
        // phone's own network settings (VPN, private DNS). If it cannot run, the phone's browser takes over.
        try {
            val dm = getSystemService(DOWNLOAD_SERVICE) as DownloadManager
            val dest = File(getExternalFilesDir(null), "PiHub-update.apk")
            if (dest.exists()) dest.delete()
            val id = dm.enqueue(
                DownloadManager.Request(Uri.parse(url))
                    .setTitle("Pi Hub update")
                    .setDescription("Downloading the new version")
                    .setMimeType("application/vnd.android.package-archive")
                    .setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED)
                    .setDestinationUri(Uri.fromFile(dest))
            )
            val receiver = object : BroadcastReceiver() {
                override fun onReceive(c: Context, i: Intent) {
                    if (i.getLongExtra(DownloadManager.EXTRA_DOWNLOAD_ID, -1L) != id) return
                    try { unregisterReceiver(this) } catch (_: Exception) {}
                    var ok = false
                    dm.query(DownloadManager.Query().setFilterById(id)).use { cur ->
                        if (cur.moveToFirst()) ok = cur.getInt(cur.getColumnIndexOrThrow(DownloadManager.COLUMN_STATUS)) == DownloadManager.STATUS_SUCCESSFUL
                    }
                    if (ok && dest.exists()) installApk(dest) else openInBrowser(url, "The download did not finish")
                }
            }
            ContextCompat.registerReceiver(this, receiver, IntentFilter(DownloadManager.ACTION_DOWNLOAD_COMPLETE), ContextCompat.RECEIVER_EXPORTED)
        } catch (e: Exception) {
            openInBrowser(url, "Could not start the download")
        }
    }

    private fun installApk(file: File) {
        val uri = FileProvider.getUriForFile(this, "$packageName.fileprovider", file)
        startActivity(Intent(Intent.ACTION_VIEW).apply {
            setDataAndType(uri, "application/vnd.android.package-archive")
            addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
        })
    }

    private fun openInBrowser(url: String, why: String) {
        Toast.makeText(this, "$why. Opening the download in your browser instead.", Toast.LENGTH_LONG).show()
        try { startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) } catch (_: Exception) {}
    }
}
