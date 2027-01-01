package app.cue.mediadetective

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.Service
import android.content.Intent
import android.content.pm.ServiceInfo
import android.media.MediaRecorder
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.util.Base64
import org.json.JSONObject
import java.io.File
import java.net.HttpURLConnection
import java.net.URL

/**
 * Background listening service (foreground service, microphone type).
 *
 * Records 12 seconds of ambient audio (e.g. a TikTok playing through the
 * phone speaker), POSTs it to the CUE Cloud /api/listen endpoint, then shows
 * the result (title + matched lyric) in the floating bubble and stops.
 *
 * Android requires the persistent "CUE is listening" notification while the
 * mic is active — that is an OS rule, not optional.
 */
class CueListenService : Service() {

    private var recorder: MediaRecorder? = null
    private val mainHandler = Handler(Looper.getMainLooper())
    private var idleReset: Runnable? = null

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (isRunning) return START_STICKY
        isRunning = true
        startForegroundWithNotification()
        CueBubbleManager.showListening(this)
        Thread { listenOnce() }.start()
        return START_STICKY
    }

    override fun onDestroy() {
        isRunning = false
        try { recorder?.release() } catch (_: Exception) {}
        recorder = null
        super.onDestroy()
    }

    private fun startForegroundWithNotification() {
        val channelId = "cue_listen"
        if (Build.VERSION.SDK_INT >= 26) {
            val nm = getSystemService(NotificationManager::class.java)
            val channel = NotificationChannel(
                channelId, "CUE listening", NotificationManager.IMPORTANCE_LOW
            ).apply { description = "Shows while CUE identifies a song from your mic" }
            nm.createNotificationChannel(channel)
        }
        val builder = if (Build.VERSION.SDK_INT >= 26)
            Notification.Builder(this, channelId)
        else
            @Suppress("DEPRECATION") Notification.Builder(this)
        val notification = builder
            .setContentTitle("CUE is listening…")
            .setContentText("Identifying the song (12 seconds)")
            .setSmallIcon(android.R.drawable.ic_dialog_info)
            .setOngoing(true)
            .build()
        if (Build.VERSION.SDK_INT >= 30) {
            startForeground(NOTIF_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE)
        } else {
            startForeground(NOTIF_ID, notification)
        }
    }

    private fun listenOnce() {
        val result = try {
            val clip = recordClip()
            if (clip == null) null else identify(clip)
        } catch (e: Exception) {
            JSONObject().put("found", false).put("error", e.message ?: "failed")
        }
        val found = result?.optBoolean("found", false) ?: false
        val title = result?.optString("title", "") ?: ""
        val creator = result?.optString("creator", "") ?: ""
        val transcript = result?.optString("transcript", "") ?: ""
        val lyricLine = transcript.lines().firstOrNull()?.trim()?.take(70) ?: ""

        mainHandler.post {
            if (found) {
                CueBubbleManager.showResult(this, title, creator, lyricLine)
            } else {
                CueBubbleManager.setIdle(this)
            }
            idleReset?.let { mainHandler.removeCallbacks(it) }
            val reset = Runnable {
                CueBubbleManager.setIdle(this)
                stopSelf()
            }
            idleReset = reset
            mainHandler.postDelayed(reset, if (found) 20000 else 4000)
        }
    }

    private fun recordClip(): ByteArray? {
        val outFile = File(cacheDir, "cue-clip.m4a")
        val rec = if (Build.VERSION.SDK_INT >= 31) MediaRecorder(this) else @Suppress("DEPRECATION") MediaRecorder()
        recorder = rec
        rec.setAudioSource(MediaRecorder.AudioSource.MIC)
        rec.setOutputFormat(MediaRecorder.OutputFormat.MPEG_4)
        rec.setAudioEncoder(MediaRecorder.AudioEncoder.AAC)
        rec.setOutputFile(outFile.absolutePath)
        rec.prepare()
        rec.start()
        Thread.sleep(12000)
        try { rec.stop() } catch (_: Exception) {}
        try { rec.release() } catch (_: Exception) {}
        recorder = null
        return if (outFile.exists() && outFile.length() > 0) outFile.readBytes() else null
    }

    private fun identify(clip: ByteArray): JSONObject {
        val endpoint = "https://cue-media-identifier.onrender.com/api/listen"
        val body = JSONObject()
            .put("audioBase64", Base64.encodeToString(clip, Base64.NO_WRAP))
            .put("mimeType", "audio/mp4")
            .toString()
        val conn = (URL(endpoint).openConnection() as HttpURLConnection).apply {
            requestMethod = "POST"
            connectTimeout = 30000
            readTimeout = 120000
            doOutput = true
            setRequestProperty("Content-Type", "application/json")
        }
        conn.outputStream.use { it.write(body.toByteArray(Charsets.UTF_8)) }
        val stream = if (conn.responseCode in 200..299) conn.inputStream else conn.errorStream
        val text = stream?.readBytes()?.toString(Charsets.UTF_8) ?: ""
        return try {
            JSONObject(text)
        } catch (_: Exception) {
            JSONObject().put("found", false)
        }
    }

    companion object {
        private const val NOTIF_ID = 4211
        @Volatile var isRunning: Boolean = false
    }
}
