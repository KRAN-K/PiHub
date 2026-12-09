package app.pct.pihub

import android.annotation.SuppressLint
import android.app.AlertDialog
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.text.InputType
import android.webkit.JavascriptInterface
import android.view.ViewGroup
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.EditText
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
            }, "PiHubNative")
            webViewClient = object : WebViewClient() {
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
}
