package app.pct.pihubfix

import android.app.Activity
import android.graphics.Color
import android.os.Bundle
import android.view.Gravity
import android.view.ViewGroup
import android.widget.Button
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import java.io.BufferedReader
import java.io.InputStreamReader

// A standalone one-button app for the Android boxes Pi Hub manages. Pi Hub itself can only reach
// a device over SSH -- so when SSH itself stops answering, Pi Hub has no way in. This app has no
// such problem: it runs directly on the device, with root, so it can restart SSH (and reinstall
// the boot script that is supposed to keep it running) without needing a network path at all.
// Meant to be used standing at the device, the same moments the Termux:Widget "Fix SSH" shortcut
// (installed by the Termux setup script) is meant for -- this is the same fix, as its own app,
// for a box where that shortcut was never set up, or Termux itself needs a jump start too.
class MainActivity : Activity() {
    private lateinit var status: TextView

    // Restarts Termux's sshd and rewrites its Termux:Boot autostart script, all via root -- so it
    // works even if Termux's own UI cannot be reached, as long as the device is rooted and Termux
    // with openssh is already installed (this app does not install Termux; see the status text
    // for what to do when it is missing).
    private val fixScript = """
        PREFIX=/data/data/com.termux/files/usr
        HOME=/data/data/com.termux/files/home
        if [ ! -x "${'$'}PREFIX/bin/sshd" ]; then echo PIHUB_FIX_NO_SSHD; exit 0; fi
        pkill sshd 2>/dev/null
        "${'$'}PREFIX/bin/sshd"
        sleep 1
        mkdir -p "${'$'}HOME/.termux/boot"
        printf '#!/data/data/com.termux/files/usr/bin/sh\ntermux-wake-lock\nsshd\n' > "${'$'}HOME/.termux/boot/pihub-sshd"
        chmod +x "${'$'}HOME/.termux/boot/pihub-sshd"
        if pgrep -x sshd >/dev/null 2>&1; then echo PIHUB_FIX_OK; else echo PIHUB_FIX_FAILED; fi
    """.trimIndent()

    private val checkScript = """
        PREFIX=/data/data/com.termux/files/usr
        if [ ! -x "${'$'}PREFIX/bin/sshd" ]; then echo PIHUB_FIX_NO_SSHD; exit 0; fi
        if pgrep -x sshd >/dev/null 2>&1; then echo PIHUB_FIX_OK; else echo PIHUB_FIX_FAILED; fi
    """.trimIndent()

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val pad = (20 * resources.displayMetrics.density).toInt()
        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(pad, pad * 2, pad, pad)
            layoutParams = ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT)
        }
        fun space(h: Int) = android.view.View(this).apply { layoutParams = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, (h * resources.displayMetrics.density).toInt()) }

        root.addView(TextView(this).apply {
            text = "🔧 Fix SSH"
            textSize = 26f
            setTextColor(Color.WHITE)
            setTypeface(typeface, android.graphics.Typeface.BOLD)
        })
        root.addView(TextView(this).apply {
            text = "For the Pi Hub boxes where SSH has stopped answering. Restarts SSH right now, and puts the autostart script back so it survives the next reboot too. Needs root."
            textSize = 14f
            setTextColor(Color.parseColor("#9aa3af"))
        })
        root.addView(space(24))

        val fixBtn = Button(this).apply {
            text = "🔧 Fix SSH Now"
            textSize = 18f
            setPadding(pad, pad, pad, pad)
        }
        root.addView(fixBtn, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))
        root.addView(space(10))

        val checkBtn = Button(this).apply { text = "Just check — don't restart anything" }
        root.addView(checkBtn, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))
        root.addView(space(20))

        status = TextView(this).apply {
            text = "Tap a button above."
            textSize = 15f
            setTextColor(Color.parseColor("#d9d9d9"))
            gravity = Gravity.START
        }
        root.addView(status)

        setContentView(ScrollView(this).apply { addView(root) })

        fixBtn.setOnClickListener { run(fixScript, restarted = true) }
        checkBtn.setOnClickListener { run(checkScript, restarted = false) }
    }

    private fun run(script: String, restarted: Boolean) {
        status.setTextColor(Color.parseColor("#d9d9d9"))
        status.text = if (restarted) "Working — this needs a root prompt, approve it if Android asks…" else "Checking…"
        Thread {
            val out = StringBuilder()
            var ioError: String? = null
            try {
                val proc = Runtime.getRuntime().exec(arrayOf("su", "-c", script))
                BufferedReader(InputStreamReader(proc.inputStream)).forEachLine { out.appendLine(it) }
                BufferedReader(InputStreamReader(proc.errorStream)).forEachLine { out.appendLine(it) }
                proc.waitFor()
            } catch (e: Exception) {
                ioError = e.message ?: e.toString()
            }
            val result = out.toString()
            runOnUiThread {
                when {
                    ioError != null -> {
                        status.setTextColor(Color.parseColor("#e0546a"))
                        status.text = "Couldn't get root access ($ioError). This device may not be rooted, or root access was denied. Fall back to: open Termux and type \"sshd\" yourself."
                    }
                    "PIHUB_FIX_NO_SSHD" in result -> {
                        status.setTextColor(Color.parseColor("#e0546a"))
                        status.text = "Termux (or its SSH server) isn't installed here yet. Run the Pi Hub Android setup command in Termux first — this app only restarts SSH, it doesn't install it."
                    }
                    "PIHUB_FIX_OK" in result -> {
                        status.setTextColor(Color.parseColor("#2fbf71"))
                        status.text = (if (restarted) "✅ SSH is running. The autostart script is back in place too — it should survive the next reboot.\n\n" else "✅ SSH is running right now.\n\n") + "Give Pi Hub a minute, then check the card again."
                    }
                    "PIHUB_FIX_FAILED" in result -> {
                        status.setTextColor(Color.parseColor("#e0546a"))
                        status.text = "SSH still isn't running after trying to start it. Open Termux directly and see what it says when you type \"sshd\" — there may be a real error (wrong permissions, a corrupted install) that needs a closer look."
                    }
                    else -> {
                        status.setTextColor(Color.parseColor("#e0546a"))
                        status.text = "Unexpected result:\n$result"
                    }
                }
            }
        }.start()
    }
}
