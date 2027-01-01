package expo.modules.monkycall

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.Manifest
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.util.Log
import android.os.Build
import android.os.IBinder
import androidx.annotation.RequiresApi
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat

/**
 * Runs while the person is in a call. Android stops a background app's
 * microphone, camera and network otherwise, the locked phone's included; the
 * ongoing notification says Monky is in a call and brings the app back when touched.
 */
class MonkyCallService : Service() {
  override fun onBind(intent: Intent?): IBinder? = null

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    val channel = intent?.getStringExtra(EXTRA_CHANNEL) ?: ""
    val title = intent?.getStringExtra(EXTRA_TITLE) ?: ""
    val text = intent?.getStringExtra(EXTRA_TEXT) ?: ""
    val camera = intent?.getBooleanExtra(EXTRA_CAMERA, false) ?: false
    val notification = notification(channel, title, text)
    try {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
        // Without the microphone the call only plays the others: it stays alive as playback.
        val base = if (granted(Manifest.permission.RECORD_AUDIO)) ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE
          else ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK
        if (!camera || !granted(Manifest.permission.CAMERA) || !startWithCamera(notification, base)) {
          startForeground(NOTIFICATION_ID, notification, base)
        }
      } else {
        startForeground(NOTIFICATION_ID, notification)
      }
    } catch (error: RuntimeException) {
      // Android refused to keep the call in the background; it still works while Monky is open.
      Log.w("MonkyCall", "Could not start the call service", error)
      stopSelf()
    }
    return START_NOT_STICKY
  }

  private fun granted(permission: String): Boolean =
    ContextCompat.checkSelfPermission(this, permission) == PackageManager.PERMISSION_GRANTED

  /** False when Android refuses the camera in the background: the call itself still has to stay alive. */
  @RequiresApi(Build.VERSION_CODES.R)
  private fun startWithCamera(notification: Notification, base: Int): Boolean = try {
    startForeground(NOTIFICATION_ID, notification, base or ServiceInfo.FOREGROUND_SERVICE_TYPE_CAMERA)
    true
  } catch (error: RuntimeException) {
    Log.w("MonkyCall", "Could not keep the camera in the background", error)
    false
  }

  override fun onTimeout(startId: Int, fgsType: Int) {
    stopSelf()
  }

  private fun notification(channel: String, title: String, text: String): Notification {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      val manager = getSystemService(NOTIFICATION_SERVICE) as NotificationManager
      // Creating it again only renames it, in the language the app is in now.
      manager.createNotificationChannel(
        NotificationChannel(CHANNEL_ID, channel, NotificationManager.IMPORTANCE_LOW).apply {
          setShowBadge(false)
        }
      )
    }
    val launch = packageManager.getLaunchIntentForPackage(packageName)
    val open = launch?.let {
      PendingIntent.getActivity(this, 0, it, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
    }
    return NotificationCompat.Builder(this, CHANNEL_ID)
      .setSmallIcon(R.drawable.monky_call_notification)
      .setContentTitle(title)
      .setContentText(text)
      .setContentIntent(open)
      .setOngoing(true)
      .setCategory(NotificationCompat.CATEGORY_CALL)
      .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
      .build()
  }

  companion object {
    const val EXTRA_CHANNEL = "channel"
    const val EXTRA_TITLE = "title"
    const val EXTRA_TEXT = "text"
    const val EXTRA_CAMERA = "camera"
    private const val CHANNEL_ID = "monky-call"
    private const val NOTIFICATION_ID = 4701
  }
}
