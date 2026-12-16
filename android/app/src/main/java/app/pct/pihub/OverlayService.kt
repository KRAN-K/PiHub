package app.pct.pihub

import android.app.Service
import android.content.Intent
import android.graphics.BitmapFactory
import android.graphics.PixelFormat
import android.os.Build
import android.os.IBinder
import android.util.TypedValue
import android.view.Gravity
import android.view.View
import android.view.WindowManager
import android.widget.ImageView

// Two things share this overlay: a small corner picture while using Desktop (so a glance at the
// screen doesn't read as "someone is working on this"), and a full-screen, touch-blocking picture
// used by the Lock feature on boxes with no desktop screen-locker of their own (Android has none;
// swaylock/i3lock are Linux-desktop programs). Neither can cover Android's own screen-sharing chip
// in the status bar, or stop the status bar's pull-down shade from opening; only Android itself
// draws those.
class OverlayService : Service() {
    private var view: ImageView? = null
    private var wm: WindowManager? = null

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (wm == null) wm = getSystemService(WINDOW_SERVICE) as WindowManager
        when (intent?.getStringExtra("action")) {
            "hide" -> removeView()
            else -> intent?.getStringExtra("path")?.let {
                showView(it, intent.getBooleanExtra("fullscreen", false), intent.getBooleanExtra("block", false))
            }
        }
        return START_NOT_STICKY
    }

    private fun dp(v: Int): Int =
        TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, v.toFloat(), resources.displayMetrics).toInt()

    private fun showView(path: String, fullscreen: Boolean, block: Boolean) {
        removeView()
        val bmp = try { BitmapFactory.decodeFile(path) } catch (e: Exception) { null } ?: return
        val iv = ImageView(this)
        iv.setImageBitmap(bmp)
        iv.scaleType = ImageView.ScaleType.CENTER_CROP
        @Suppress("DEPRECATION")
        val type = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O)
            WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY else WindowManager.LayoutParams.TYPE_SYSTEM_ALERT
        var lpFlags = WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN
        if (fullscreen) lpFlags = lpFlags or WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS
        // Leaving these two flags off is what makes a "lock" overlay actually block taps instead
        // of letting them pass through to whatever is underneath, which is all the small corner
        // badge is meant to do.
        if (!block) lpFlags = lpFlags or WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE
        val w = if (fullscreen) WindowManager.LayoutParams.MATCH_PARENT else dp(200)
        val h = if (fullscreen) WindowManager.LayoutParams.MATCH_PARENT else dp(64)
        val lp = WindowManager.LayoutParams(w, h, type, lpFlags, PixelFormat.TRANSLUCENT)
        lp.gravity = Gravity.TOP or Gravity.START
        if (fullscreen) {
            @Suppress("DEPRECATION")
            iv.systemUiVisibility = (View.SYSTEM_UI_FLAG_FULLSCREEN
                or View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                or View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
                or View.SYSTEM_UI_FLAG_LAYOUT_STABLE
                or View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION
                or View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN)
            iv.isClickable = true
        }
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
