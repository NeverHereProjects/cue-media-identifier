package app.cue.mediadetective

import android.app.PendingIntent
import android.content.Intent
import android.os.Build
import android.provider.Settings
import android.service.quicksettings.Tile
import android.service.quicksettings.TileService

/**
 * Quick Settings tile ("CUE Listen").
 *
 * Flow: pull down the notification shade -> tap the CUE tile ->
 * CueListenService starts (foreground notification + mic), the floating
 * bubble appears over whatever app is open (TikTok etc.), and the result
 * (song title + matched lyric line) is shown inside the bubble.
 */
class CueTileService : TileService() {

    override fun onStartListening() {
        super.onStartListening()
        updateTile()
    }

    override fun onClick() {
        super.onClick()
        // Floating bubble needs "Display over other apps" permission.
        if (!Settings.canDrawOverlays(this)) {
            val intent = Intent(
                Settings.ACTION_MANAGE_OVERLAY_PERMISSION,
                android.net.Uri.parse("package:$packageName")
            )
            collapseStart(intent)
            return
        }
        val intent = Intent(this, CueListenService::class.java)
        if (Build.VERSION.SDK_INT >= 26) startForegroundService(intent) else startService(intent)
        updateTile()
    }

    private fun updateTile() {
        val tile = qsTile ?: return
        tile.label = "CUE Listen"
        tile.state = if (CueListenService.isRunning) Tile.STATE_ACTIVE else Tile.STATE_INACTIVE
        if (Build.VERSION.SDK_INT >= 29) {
            tile.subtitle = if (CueListenService.isRunning) "Listening…" else "Tap to identify song"
        }
        tile.updateTile()
    }

    private fun collapseStart(intent: Intent) {
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        if (Build.VERSION.SDK_INT >= 34) {
            val pi = PendingIntent.getActivity(
                this, 0, intent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
            )
            startActivityAndCollapse(pi)
        } else {
            @Suppress("DEPRECATION")
            startActivityAndCollapse(intent)
        }
    }
}
