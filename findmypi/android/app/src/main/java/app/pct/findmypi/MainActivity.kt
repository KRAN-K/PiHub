package app.pct.findmypi

import android.app.Activity
import android.app.AlertDialog
import android.content.Intent
import android.content.SharedPreferences
import android.graphics.Color
import android.net.Uri
import android.os.Bundle
import android.text.InputType
import android.util.TypedValue
import android.view.View
import android.view.ViewGroup
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import android.widget.Toast
import org.json.JSONObject
import java.io.BufferedReader
import java.io.IOException
import java.io.InputStreamReader
import java.io.OutputStreamWriter
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.Executors
import kotlin.math.roundToInt

/**
 * Find My Pi: locate and remotely lock a Raspberry Pi through the 2pctfindmypi
 * relay server. Single screen, plain Views (no AndroidX/Compose), no third-party
 * libraries -- HttpURLConnection + org.json only, same spirit as the agent and
 * relay being Python-stdlib-only.
 *
 * This build tracks a single device: the first one the relay reports. If you
 * run more than one Pi agent against the same relay, this app only shows/
 * controls whichever one it saw first on the last refresh.
 */
class MainActivity : Activity() {

    private lateinit var prefs: SharedPreferences
    private val io = Executors.newSingleThreadExecutor()

    private lateinit var serverInput: EditText
    private lateinit var tokenInput: EditText
    private lateinit var statusText: TextView
    private lateinit var openMapsBtn: Button
    private lateinit var lockBtn: Button
    private lateinit var lockdownBtn: Button
    private lateinit var unlockBtn: Button
    private lateinit var locateBtn: Button

    private var deviceId: String? = null
    private var lastLat: Double? = null
    private var lastLon: Double? = null

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        prefs = getSharedPreferences("findmypi", MODE_PRIVATE)
        deviceId = prefs.getString("device_id", null)

        val pad = dp(16)
        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(pad, pad, pad, pad)
        }

        root.addView(title("Find My Pi"))
        root.addView(spacer())

        root.addView(label("Relay server URL"))
        serverInput = editText("https://findmypi.example.com", prefs.getString("server", "") ?: "")
        root.addView(serverInput)
        root.addView(spacer(8))

        root.addView(label("Token"))
        tokenInput = editText("Relay token", prefs.getString("token", "") ?: "", password = true)
        root.addView(tokenInput)
        root.addView(spacer(8))

        root.addView(button("Save and refresh") { saveAndRefresh() })
        root.addView(spacer())

        statusText = TextView(this).apply {
            text = "Not checked yet -- enter your server and token above, then tap \"Save and refresh\"."
            setPadding(0, dp(8), 0, dp(8))
        }
        root.addView(statusText)
        root.addView(spacer())

        locateBtn = button("\uD83D\uDCCD Locate now") { sendCommand("locate", "Asked the Pi to report its location.") }
        openMapsBtn = button("\uD83D\uDDFA Open in Maps") { openInMaps() }
        lockBtn = button("\uD83D\uDD12 Lock") { sendCommand("lock", "Locked.") }
        lockdownBtn = button("\u26D4 Lockdown") { confirmLockdown() }
        unlockBtn = button("\uD83D\uDD13 Unlock") { sendCommand("unlock", "Unlocked.") }

        for (b in listOf(locateBtn, openMapsBtn, lockBtn, lockdownBtn, unlockBtn)) {
            root.addView(b)
            root.addView(spacer(8))
        }
        setActionButtonsEnabled(deviceId != null)

        setContentView(ScrollView(this).apply { addView(root) })

        if (!prefs.getString("server", "").isNullOrBlank() && !prefs.getString("token", "").isNullOrBlank()) {
            refreshStatus()
        }
    }

    // ---- UI helpers ----

    private fun dp(v: Int) = TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, v.toFloat(), resources.displayMetrics).roundToInt()

    private fun title(text: String) = TextView(this).apply {
        this.text = text
        textSize = 22f
        setTypeface(typeface, android.graphics.Typeface.BOLD)
    }

    private fun label(text: String) = TextView(this).apply {
        this.text = text
        textSize = 13f
        setTextColor(Color.DKGRAY)
    }

    private fun spacer(height: Int = 16) = View(this).apply {
        layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(height))
    }

    private fun editText(hint: String, initial: String, password: Boolean = false) = EditText(this).apply {
        this.hint = hint
        setText(initial)
        if (password) inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_PASSWORD
    }

    private fun button(text: String, onClick: () -> Unit) = Button(this).apply {
        this.text = text
        layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT)
        setOnClickListener { onClick() }
    }

    private fun setActionButtonsEnabled(enabled: Boolean) {
        for (b in listOf(locateBtn, openMapsBtn, lockBtn, lockdownBtn, unlockBtn)) b.isEnabled = enabled
    }

    private fun toast(msg: String) = Toast.makeText(this, msg, Toast.LENGTH_SHORT).show()

    // ---- actions ----

    private fun saveAndRefresh() {
        val server = serverInput.text.toString().trim().trimEnd('/')
        val token = tokenInput.text.toString().trim()
        if (server.isBlank() || token.isBlank()) {
            toast("Enter both the server URL and the token first.")
            return
        }
        prefs.edit().putString("server", server).putString("token", token).apply()
        refreshStatus()
    }

    private fun refreshStatus() {
        statusText.text = "Checking…"
        api("GET", "/api/devices", null) { ok, result ->
            runOnUiThread {
                if (!ok || result == null) {
                    statusText.text = "Could not reach the relay. Check the server URL and token."
                    return@runOnUiThread
                }
                val arr = result.optJSONArray("__array__")
                if (arr == null || arr.length() == 0) {
                    statusText.text = "Connected, but no Pi has checked in yet."
                    deviceId = null
                    prefs.edit().remove("device_id").apply()
                    setActionButtonsEnabled(false)
                    return@runOnUiThread
                }
                val dev = arr.getJSONObject(0)
                deviceId = dev.optString("id", null)
                prefs.edit().putString("device_id", deviceId).apply()
                setActionButtonsEnabled(deviceId != null)
                renderDevice(dev)
            }
        }
    }

    private fun renderDevice(dev: JSONObject) {
        val name = dev.optString("name", dev.optString("id", "?"))
        val lockState = dev.optString("lock_state", "unknown")
        val lastSeen = dev.optDouble("last_seen", 0.0)
        val ageSeen = ageString(lastSeen)

        val info = dev.optJSONObject("info")
        val infoAt = dev.optDouble("info_at", 0.0)
        lastLat = info?.let { if (it.has("lat")) it.optDouble("lat") else null }
        lastLon = info?.let { if (it.has("lon")) it.optDouble("lon") else null }

        val sb = StringBuilder()
        sb.append(name).append('\n')
        sb.append("Lock state: ").append(lockStateLabel(lockState)).append('\n')
        sb.append("Last check-in: ").append(ageSeen).append('\n')
        if (info != null) {
            val place = listOfNotNull(info.optStringOrNull("city"), info.optStringOrNull("region"), info.optStringOrNull("country"))
                .joinToString(", ")
            if (place.isNotBlank()) sb.append("Approx. location: ").append(place).append('\n')
            info.optStringOrNull("connection")?.let { conn ->
                val ssid = info.optStringOrNull("ssid")
                sb.append("Network: ").append(conn).append(if (ssid != null) " ($ssid)" else "").append('\n')
            }
            info.optStringOrNull("local_ip")?.let { sb.append("Local IP: ").append(it).append('\n') }
            if (infoAt > 0) sb.append("Location as of: ").append(ageString(infoAt)).append('\n')
        } else {
            sb.append("No location info reported yet.\n")
        }
        statusText.text = sb.toString().trim()
    }

    private fun lockStateLabel(s: String) = when (s) {
        "unlocked" -> "Unlocked"
        "locked" -> "\uD83D\uDD12 Locked"
        "lockdown" -> "\u26D4 LOCKDOWN"
        else -> s
    }

    private fun ageString(epochSeconds: Double): String {
        if (epochSeconds <= 0) return "never"
        val diff = (System.currentTimeMillis() / 1000.0) - epochSeconds
        return when {
            diff < 90 -> "just now"
            diff < 3600 -> "${(diff / 60).roundToInt()} min ago"
            diff < 86400 -> "${(diff / 3600).roundToInt()} h ago"
            else -> "${(diff / 86400).roundToInt()} d ago"
        }
    }

    private fun sendCommand(cmd: String, confirmedMsg: String) {
        val id = deviceId ?: run { toast("No device yet -- tap \"Save and refresh\" first."); return }
        api("POST", "/api/device/$id/command", JSONObject().put("cmd", cmd)) { ok, _ ->
            runOnUiThread {
                toast(if (ok) confirmedMsg else "Could not reach the relay.")
                if (ok) statusText.postDelayed({ refreshStatus() }, 1200)
            }
        }
    }

    private fun confirmLockdown() {
        AlertDialog.Builder(this)
            .setTitle("Lock down this Pi?")
            .setMessage("This blocks every login on the Pi (console, SSH, desktop) until you send \"Unlock\". A thief with physical access could still remove the SD card -- this is a deterrent, not full-disk security. Continue?")
            .setPositiveButton("Lock it down") { _, _ -> sendCommand("lockdown", "Lockdown sent.") }
            .setNegativeButton("Cancel", null)
            .show()
    }

    private fun openInMaps() {
        val lat = lastLat
        val lon = lastLon
        if (lat == null || lon == null) {
            toast("No location reported yet -- try \"Locate now\" first.")
            return
        }
        val uri = Uri.parse("geo:$lat,$lon?q=$lat,$lon")
        try {
            startActivity(Intent(Intent.ACTION_VIEW, uri))
        } catch (e: Exception) {
            toast("No maps app available to open this.")
        }
    }

    // ---- networking ----

    private fun api(method: String, path: String, body: JSONObject?, callback: (Boolean, JSONObject?) -> Unit) {
        val server = prefs.getString("server", null)
        val token = prefs.getString("token", null)
        if (server.isNullOrBlank() || token.isNullOrBlank()) {
            callback(false, null)
            return
        }
        io.execute {
            var conn: HttpURLConnection? = null
            try {
                val url = URL(server + path)
                conn = (url.openConnection() as HttpURLConnection).apply {
                    requestMethod = method
                    connectTimeout = 10000
                    readTimeout = 10000
                    setRequestProperty("Authorization", "Bearer $token")
                    setRequestProperty("Accept", "application/json")
                    if (body != null) {
                        doOutput = true
                        setRequestProperty("Content-Type", "application/json")
                    }
                }
                if (body != null) {
                    OutputStreamWriter(conn.outputStream, Charsets.UTF_8).use { it.write(body.toString()) }
                }
                val code = conn.responseCode
                val stream = if (code in 200..299) conn.inputStream else conn.errorStream
                val text = stream?.let { BufferedReader(InputStreamReader(it, Charsets.UTF_8)).readText() } ?: ""
                if (code !in 200..299) {
                    callback(false, null)
                    return@execute
                }
                val trimmed = text.trim()
                val result = if (trimmed.startsWith("[")) {
                    JSONObject().put("__array__", org.json.JSONArray(trimmed))
                } else if (trimmed.isEmpty()) {
                    JSONObject()
                } else {
                    JSONObject(trimmed)
                }
                callback(true, result)
            } catch (e: IOException) {
                callback(false, null)
            } catch (e: Exception) {
                callback(false, null)
            } finally {
                conn?.disconnect()
            }
        }
    }
}

private fun JSONObject.optStringOrNull(key: String): String? =
    if (has(key) && !isNull(key)) optString(key, null) else null
