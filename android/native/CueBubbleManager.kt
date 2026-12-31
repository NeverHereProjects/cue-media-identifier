package app.cue.mediadetective

import android.content.Context
import android.content.Intent
import android.graphics.Color
import android.graphics.PixelFormat
import android.graphics.drawable.GradientDrawable
import android.os.Build
import android.provider.Settings
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.WindowManager
import android.widget.TextView

/**
 * The little floating circle that sits over other apps (e.g. TikTok).
 * Drag it anywhere; tap it after a result to open the full CUE app.
 * States are driven by CueListenService via showListening/showResult/setIdle.
 */
object CueBubbleManager {

    private var view: TextView? = null
    private var params: WindowManager.LayoutParams? = null
    private var showingResult = false

    fun showListening(context: Context) {
        showingResult = false
        val v = ensureView(context) ?: return
        v.text = "♪\nListening…"
        bringToFront(context)
    }

    fun showResult(context: Context, title: String, creator: String, lyric: String) {
        showingResult = true
        val v = ensureView(context) ?: return
        v.text = "♪\n$title" + (if (creator.isNotBlank()) "\n$creator" else "") +
            (if (lyric.isNotBlank()) "\n“$lyric”" else "")
        bringToFront(context)
    }

    fun setIdle(context: Context) {
        showingResult = false
        val v = view ?: return
        v.text = "♪ CUE"
    }

    fun hide(context: Context) {
        val v = view ?: return
        try { (context.getSystemService(Context.WINDOW_SERVICE) as WindowManager).removeView(v) } catch (_: Exception) {}
        view = null
        params = null
    }

    private fun bringToFront(context: Context) {
        val v = view ?: return
        try {
            val wm = context.getSystemService(Context.WINDOW_SERVICE) as WindowManager
            wm.updateViewLayout(v, params)
        } catch (_: Exception) {}
    }

    private fun ensureView(context: Context): TextView? {
        view?.let { return it }
        if (Build.VERSION.SDK_INT >= 23 && !Settings.canDrawOverlays(context)) return null
        val ctx = context.applicationContext
        val dp = ctx.resources.displayMetrics.density
        val size = (132 * dp).toInt()
        val tv = TextView(ctx)
        tv.gravity = Gravity.CENTER
        tv.setTextColor(Color.parseColor("#F2ECE2"))
        tv.textSize = 13f
        tv.setPadding((10 * dp).toInt(), (10 * dp).toInt(), (10 * dp).toInt(), (10 * dp).toInt())
        tv.background = GradientDrawable().apply {
            shape = GradientDrawable.OVAL
            setColor(Color.parseColor("#1B1712"))
            setStroke((2 * dp).toInt(), Color.parseColor("#D8C39A"))
        }
        tv.elevation = 12f

        val type = if (Build.VERSION.SDK_INT >= 26)
            WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY
        else
            @Suppress("DEPRECATION") WindowManager.LayoutParams.TYPE_PHONE
        val lp = WindowManager.LayoutParams(
            size, size, type,
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS,
            PixelFormat.TRANSLUCENT
        )
        lp.gravity = Gravity.TOP or Gravity.LEFT
        val wm = ctx.getSystemService(Context.WINDOW_SERVICE) as WindowManager
        val metrics = ctx.resources.displayMetrics
        lp.x = (metrics.widthPixels - size - (16 * dp).toInt()).coerceAtLeast(0)
        lp.y = (metrics.heightPixels / 2)

        var downX = 0f; var downY = 0f; var startX = 0; var startY = 0; var moved = false
        tv.setOnTouchListener { _, ev ->
            when (ev.action) {
                MotionEvent.ACTION_DOWN -> {
                    downX = ev.rawX; downY = ev.rawY; startX = lp.x; startY = lp.y; moved = false
                    true
                }
                MotionEvent.ACTION_MOVE -> {
                    val dx = ev.rawX - downX; val dy = ev.rawY - downY
                    if (kotlin.math.abs(dx) > 8 || kotlin.math.abs(dy) > 8) moved = true
                    lp.x = startX + dx.toInt(); lp.y = startY + dy.toInt()
                    try { wm.updateViewLayout(tv, lp) } catch (_: Exception) {}
                    true
                }
                MotionEvent.ACTION_UP -> {
                    if (!moved) {
                        if (showingResult) {
                            val launch = ctx.packageManager.getLaunchIntentForPackage(ctx.packageName)
                            if (launch != null) {
                                launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                                ctx.startActivity(launch)
                            }
                        } else {
                            val intent = Intent(ctx, CueListenService::class.java)
                            if (Build.VERSION.SDK_INT >= 26) ctx.startForegroundService(intent) else ctx.startService(intent)
                        }
                    }
                    true
                }
                else -> false
            }
        }
        try { wm.addView(tv, lp) } catch (_: Exception) { return null }
        view = tv
        params = lp
        return tv
    }
}
