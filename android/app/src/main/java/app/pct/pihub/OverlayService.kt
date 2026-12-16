package app.pct.pihub

import android.app.Service
import android.content.Intent
import android.graphics.BitmapFactory
import android.graphics.PixelFormat
import android.os.Build
import android.os.IBinder
import android.util.TypedValue
import android.view.Gravity
import android.view.WindowManager
import android.widget.ImageView

// A small picture Doug can show over the top-right corner while he is using Desktop on this
// box, so a glance at the screen does not read as "someone is working on this". It cannot cover
// Android's own screen-sharing indicator in the status bar; only Android itself draws that.
class OverlayService : Service() {
    private var view: ImageView? = null
    private var wm: WindowManager? = null

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (wm == null) wm = getSystemService(WINDOW_SERVICE) as WindowManager
        when (intent?.getStringExtra("action")) {
            "hide" -> removeView()
            else -> intent?.getStringExtra("path")?.let { showView(it) }
        }
        return START_NOT_STICKY
    }

    private fun dp(v: Int): Int =
        TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, v.toFloat(), resources.displayMetrics).toInt()

    private fun showView(path: String) {
        removeView()
        val bmp = try { BitmapFactory.decodeFile(path) } catch (e: Exception) { null } ?: return
        val iv = ImageView(this)
        iv.setImageBitmap(bmp)
        iv.scaleType = ImageView.ScaleType.CENTER_CROP
        @Suppress("DEPRECATION")
        val type = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O)
            WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY else WindowManager.LayoutParams.TYPE_SYSTEM_ALERT
        val lp = WindowManager.LayoutParams(
            dp(200), dp(64), type,
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE or WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN,
            PixelFormat.TRANSLUCENT
        )
        lp.gravity = Gravity.TOP or Gravity.START
        try { wm?.addView(iv, lp); view = iv } catch (e: Exception) { }
    }

    private fun removeView() {
        val v = view ?: return
        try { wm?.removeView(v) } catch (e: Exception) { }
        view = null
    }

    override fun onDestroy() {
        removeView()
        super.onDestroy()
    }
}
