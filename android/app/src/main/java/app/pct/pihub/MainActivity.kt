package app.pct.pihub

import android.annotation.SuppressLint
import android.content.Context
import android.app.AlertDialog
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import java.net.InetSocketAddress
import java.net.NetworkInterface
import java.net.Socket
import android.os.Bundle
import android.text.InputType
import android.webkit.JavascriptInterface
import android.content.ClipData
import android.content.ClipboardManager
import org.json.JSONObject
import android.view.ViewGroup
import android.view.inputmethod.InputMethodManager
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
            settings.userAgentString = settings.userAgentString + " PiHubApp/" + BuildConfig.VERSION_NAME // lets the activity log tell the app apart from a plain browser
            clearCache(true)                             // always start from the gateway's latest page
            settings.cacheMode = WebSettings.LOAD_NO_CACHE
            webChromeClient = WebChromeClient()
            addJavascriptInterface(object {
                @JavascriptInterface fun changeServer() { runOnUiThread { askServer() } }
                @JavascriptInterface fun version(): String = BuildConfig.VERSION_NAME
                @JavascriptInterface fun installUpdate(url: String) { runOnUiThread { startUpdate(url) } }
                @JavascriptInterface fun retry() { runOnUiThread { web.loadUrl(server()) } }
                @JavascriptInterface fun openTailscale() { runOnUiThread { launchTailscale() } }
                @JavascriptInterface fun hasApp(pkg: String): Boolean = try { packageManager.getPackageInfo(pkg, 0); true } catch (_: Exception) { false }
                @JavascriptInterface fun diagnose(): String = runDiagnostics()
                @JavascriptInterface fun openApp(pkg: String) { runOnUiThread { launchApp(pkg) } }
                @JavascriptInterface fun installApp(which: String) { runOnUiThread { setupApp(which) } }
                @JavascriptInterface fun copyText(t: String) { runOnUiThread {
                    (getSystemService(CLIPBOARD_SERVICE) as ClipboardManager).setPrimaryClip(ClipData.newPlainText("Pi Hub", t))
                    Toast.makeText(this@MainActivity, "Copied", Toast.LENGTH_SHORT).show() } }
                // With a mouse attached (no touchscreen, no physical keyboard), Android does not
                // assume you want the on-screen keyboard just because a text box got focus, so the
                // Terminal's keybar has a button that asks for it directly instead.
                @JavascriptInterface fun showKeyboard() { runOnUiThread {
                    // requestFocus() when the WebView already has view focus makes it re-sync its
                    // focused DOM node, which blurs and instantly refocuses the input -- visible as
                    // a flicker -- and can swallow the showSoftInput call below. Only grab focus if
                    // the WebView doesn't already have it.
                    if (!web.hasFocus()) web.requestFocus()
                    val imm = getSystemService(Context.INPUT_METHOD_SERVICE) as InputMethodManager
                    imm.showSoftInput(web, InputMethodManager.SHOW_FORCED)
                } }
            }, "PiHubNative")
            webViewClient = object : WebViewClient() {
                override fun onReceivedError(v: WebView, r: WebResourceRequest, e: WebResourceError) {
                    if (r.isForMainFrame) showOffline(e.description?.toString() ?: "")
                }
                override fun shouldOverrideUrlLoading(v: WebView, r: WebResourceRequest): Boolean {
                    val base = Uri.parse(server()).host
                    // The page itself (Settings -> "Local network address") can redirect here to its
                    // own LAN address when that's reachable, which is a different host than the saved
                    // server() -- still our own Pi, just over Wi-Fi instead of Tailscale, so keep it
                    // in-app rather than kicking it out to a browser like a real "other site" link.
                    if (r.url.host == base || isPrivateHost(r.url.host)) return false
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
            "<button id='ts' class='p' onclick='PiHubNative.openTailscale()'>🔑 Open Tailscale</button>" +
            "<button onclick='PiHubNative.retry()'>🔄 Try again</button>" +
            "<button onclick='PiHubNative.changeServer()'>⚙️ Change server address</button>" +
            "<p style='margin-top:22px'><span class='dot'></span><span id='st'>Waiting for your Pi…</span></p>" +
            "<p><small>Tip: in Tailscale settings, turn on Always-on VPN so it stays connected and Pi Hub works from anywhere.</small></p>" +
            "<p><small>$safe</small></p>" +
            "<script>if(!PiHubNative.hasApp('com.tailscale.ipn')){document.getElementById('ts').textContent='⬇ Install Tailscale (one tap)';}setInterval(function(){fetch('/api/version',{cache:'no-store'}).then(function(r){if(r.ok){document.getElementById('st').textContent='Connected, opening…';PiHubNative.retry();}}).catch(function(){});},4000);</script>" +
            "</body></html>"
        web.loadDataWithBaseURL(server(), html, "text/html", "utf-8", null)
    }

    private fun launchTailscale() {
        if (packageManager.getLaunchIntentForPackage("com.tailscale.ipn") == null) { setupApp("tailscale"); return }
        launchApp("com.tailscale.ipn")
    }

    /** Facts about THIS device for the Pi Hub "Run checks" screen. Runs off the UI thread (JS bridge thread). */
    private fun runDiagnostics(): String {
        val o = JSONObject()
        fun has(p: String) = try { packageManager.getPackageInfo(p, 0); true } catch (_: Exception) { false }
        o.put("tailscale", has("com.tailscale.ipn")); o.put("termux", has("com.termux"))
        o.put("termuxBoot", has("com.termux.boot"))
        o.put("vncApp", has("net.christianbeier.droidvnc_ng"))
        var vnc = false
        try { Socket().use { it.connect(InetSocketAddress("127.0.0.1", 5900), 1500); vnc = true } } catch (_: Exception) {}
        o.put("vnc", vnc)
        o.put("canInstall", packageManager.canRequestPackageInstalls())
        o.put("appVersion", BuildConfig.VERSION_NAME)
        var vpn = false
        try {
            val cm = getSystemService(CONNECTIVITY_SERVICE) as ConnectivityManager
            vpn = cm.allNetworks.any { cm.getNetworkCapabilities(it)?.hasTransport(NetworkCapabilities.TRANSPORT_VPN) == true }
        } catch (_: Exception) {}
        o.put("vpn", vpn)
        var ip = ""
        try {
            for (ni in NetworkInterface.getNetworkInterfaces()) for (a in ni.inetAddresses) {
                val h = a.hostAddress ?: continue
                val p = h.split(".")
                if (p.size == 4 && p[0] == "100" && (p[1].toIntOrNull() ?: 0) in 64..127) ip = h
            }
        } catch (_: Exception) {}
        o.put("tailscaleIp", ip)
        var ssh = false
        try { Socket().use { it.connect(InetSocketAddress("127.0.0.1", 8022), 1500); ssh = true } } catch (_: Exception) {}
        o.put("ssh", ssh)
        return o.toString()
    }

    private fun launchApp(pkg: String) {
        val i = packageManager.getLaunchIntentForPackage(pkg)
        try {
            if (i != null) startActivity(i)
            else Toast.makeText(this, "That app is not installed yet", Toast.LENGTH_LONG).show()
        } catch (_: Exception) {
            Toast.makeText(this, "Could not open the app", Toast.LENGTH_LONG).show()
        }
    }

    private fun httpGet(u: String): String {
        val c = URL(u).openConnection() as HttpURLConnection
        c.connectTimeout = 15000; c.readTimeout = 20000
        c.setRequestProperty("User-Agent", "PiHub-Android")
        c.setRequestProperty("Accept", "application/vnd.github+json, text/html")
        try { return c.inputStream.bufferedReader().use { it.readText() } } finally { c.disconnect() }
    }

    /** Finds the newest official Tailscale or Termux APK and hands it to Android's installer (you tap Install). */
    private fun setupApp(which: String) {
        if (!packageManager.canRequestPackageInstalls()) {
            Toast.makeText(this, "Allow Pi Hub to install apps, then tap again", Toast.LENGTH_LONG).show()
            startActivity(Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:$packageName")))
            return
        }
        val nice = if (which == "termux") "Termux" else if (which == "droidvnc") "Screen sharing (droidVNC-NG)" else "Tailscale"
        Toast.makeText(this, "Finding the latest $nice…", Toast.LENGTH_LONG).show()
        Thread {
            try {
                val url: String
                if (which == "tailscale") {
                    val m = Regex("tailscale-android-universal-[0-9.]+\\.apk").find(httpGet("https://pkgs.tailscale.com/stable/"))
                        ?: throw Exception("no Tailscale APK found")
                    url = "https://pkgs.tailscale.com/stable/" + m.value
                } else if (which == "termux") {
                    val abi = Build.SUPPORTED_ABIS.firstOrNull() ?: ""
                    val want = if (abi.contains("arm64")) "arm64-v8a" else if (abi.contains("armeabi")) "armeabi-v7a" else if (abi.contains("x86_64")) "x86_64" else "universal"
                    val assets = JSONObject(httpGet("https://api.github.com/repos/termux/termux-app/releases/latest")).getJSONArray("assets")
                    var found: String? = null
                    for (k in 0 until assets.length()) {
                        val a = assets.getJSONObject(k)
                        if (a.getString("name").endsWith(".apk") && a.getString("name").contains(want)) { found = a.getString("browser_download_url"); break }
                    }
                    url = found ?: throw Exception("no Termux APK for $want")
                } else if (which == "droidvnc") {
                    val assets = JSONObject(httpGet("https://api.github.com/repos/bk138/droidVNC-NG/releases/latest")).getJSONArray("assets")
                    var found: String? = null
                    for (k in 0 until assets.length()) {
                        val a = assets.getJSONObject(k)
                        if (a.getString("name").endsWith(".apk")) { found = a.getString("browser_download_url"); break }
                    }
                    url = found ?: throw Exception("no droidVNC-NG APK found")
                } else throw Exception("unknown app")
                runOnUiThread { downloadApk(url, "$nice.apk", "$nice for your Pi Hub box") }
            } catch (e: Exception) {
                val page = if (which == "termux") "https://f-droid.org/packages/com.termux/" else if (which == "droidvnc") "https://f-droid.org/packages/net.christianbeier.droidvnc_ng/" else "https://pkgs.tailscale.com/stable/#android"
                runOnUiThread { openInBrowser(page, "Could not find the download automatically") }
            }
        }.start()
    }

    override fun onSaveInstanceState(out: Bundle) { super.onSaveInstanceState(out); web.saveState(out) }

    /** Address you typed under "Server", otherwise the one built into the app. */
    private fun server(): String = prefs.getString("server", null) ?: BuildConfig.DEFAULT_SERVER

    /** True for a private-network host (RFC1918 LAN address, loopback, or .local) -- i.e. almost
     * certainly still "our own Pi", just reached a different way, not an unrelated public site. */
    private fun isPrivateHost(host: String?): Boolean {
        if (host == null) return false
        if (host.endsWith(".local")) return true
        val m = Regex("""^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$""").matchEntire(host) ?: return false
        val (a, b) = m.groupValues[1].toInt() to m.groupValues[2].toInt()
        return a == 10 || a == 127 || (a == 172 && b in 16..31) || (a == 192 && b == 168)
    }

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
            reportDl("Android is blocking installs from Pi Hub. Turn on 'Allow from this source' on the screen that opens, press Back, then tap Update again.", true)
            try { startActivity(Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:$packageName"))) }
            catch (e: Exception) { reportDl("This box has no 'Install unknown apps' screen. Open Settings, Apps, Special app access, Install unknown apps, Pi Hub.", true) }
            return
        }
        downloadApk(url, "PiHub-update.apk", "Pi Hub update")
    }

    /** Tells the Pi Hub page what the download/install is doing (a banner at the bottom), so a failure is visible. */
    private fun reportDl(msg: String, bad: Boolean = false) {
        runOnUiThread {
            try { web.evaluateJavascript("window.piHubDl && window.piHubDl(" + JSONObject.quote(msg) + "," + bad + ")", null) } catch (_: Exception) {}
        }
    }

    /** Downloads the APK itself (no system download manager, which some Pi Android builds lack or break),
     *  shows progress on the page, then opens Android's installer. */
    private fun downloadApk(url: String, fileName: String, title: String) {
        reportDl("Downloading $title…")
        thread {
            try {
                val dir = File(cacheDir, "updates").apply { mkdirs() }
                val dest = File(dir, fileName.replace(Regex("[^A-Za-z0-9._-]"), "_"))
                if (dest.exists()) dest.delete()
                val c = URL(url).openConnection() as HttpURLConnection
                c.connectTimeout = 20000; c.readTimeout = 30000
                c.instanceFollowRedirects = true
                c.setRequestProperty("User-Agent", "PiHub-Android")
                if (c.responseCode !in 200..299) throw Exception("the server answered ${c.responseCode}")
                val total = c.contentLengthLong
                var done = 0L
                var lastStep = -1
                c.inputStream.use { input ->
                    dest.outputStream().use { out ->
                        val buf = ByteArray(64 * 1024)
                        while (true) {
                            val n = input.read(buf)
                            if (n < 0) break
                            out.write(buf, 0, n)
                            done += n
                            if (total > 0) {
                                val pct = (done * 100 / total).toInt()
                                if (pct / 10 != lastStep) { lastStep = pct / 10; reportDl("Downloading $title… $pct%") }
                            }
                        }
                    }
                }
                c.disconnect()
                if (dest.length() < 100_000) throw Exception("the file looks too small (${dest.length()} bytes)")
                reportDl("Downloaded. Android will now ask you to confirm the install.")
                runOnUiThread { installApk(dest) }
            } catch (e: Exception) {
                reportDl("Download failed: ${e.message}. Opening the browser instead.", true)
                runOnUiThread { openInBrowser(url, "The download did not finish") }
            }
        }
    }

    /** Rooted boxes (Magisk): install silently, no installer screen and no Play Protect prompt. Everything else: the normal installer screen. */
    private fun installApk(file: File) {
        thread {
            val rooted = try {
                val p = Runtime.getRuntime().exec(arrayOf("su", "-c", "id"))
                val out = p.inputStream.bufferedReader().readText()
                p.waitFor(30, java.util.concurrent.TimeUnit.SECONDS) && out.contains("uid=0")
            } catch (e: Exception) { false }
            if (rooted) { rootInstall(file); return@thread }
            runOnUiThread { openInstaller(file) }
        }
    }

    private fun openInstaller(file: File) {
        try {
            val uri = FileProvider.getUriForFile(this, "$packageName.fileprovider", file)
            startActivity(Intent(Intent.ACTION_VIEW).apply {
                setDataAndType(uri, "application/vnd.android.package-archive")
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_GRANT_READ_URI_PERMISSION)
            })
        } catch (e: Exception) {
            reportDl("This box has no installer screen and no root. Install the APK another way.", true)
        }
    }

    /** Runs detached, because installing replaces this app and ends this process. It reopens Pi Hub when done. */
    private fun rootInstall(file: File) {
        reportDl("Installing the update… Pi Hub will restart by itself.", false)
        try {
            val f = file.absolutePath
            val cmd = "nohup sh -c \"pm install -r '$f' && am start -n $packageName/.MainActivity\" >/dev/null 2>&1 &"
            Runtime.getRuntime().exec(arrayOf("su", "-c", cmd))
        } catch (e: Exception) {
            reportDl("Root install failed: ${e.message}. Opening the installer screen.", true)
            runOnUiThread { openInstaller(file) }
        }
    }

    private fun openInBrowser(url: String, why: String) {
        Toast.makeText(this, "$why. Opening the download in your browser instead.", Toast.LENGTH_LONG).show()
        try { startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) } catch (_: Exception) {}
    }
}
