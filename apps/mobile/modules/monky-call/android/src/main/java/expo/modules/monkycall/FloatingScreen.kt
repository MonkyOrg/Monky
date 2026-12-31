package expo.modules.monkycall

import android.app.Activity
import android.app.AppOpsManager
import android.app.PendingIntent
import android.app.PictureInPictureParams
import android.app.RemoteAction
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.graphics.Color
import android.graphics.drawable.Icon
import android.os.Build
import android.os.Process
import android.util.Log
import android.util.Rational
import android.view.ViewGroup
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.widget.FrameLayout
import androidx.activity.ComponentActivity
import androidx.annotation.RequiresApi
import androidx.core.app.PictureInPictureModeChangedInfo
import androidx.core.content.ContextCompat
import androidx.core.util.Consumer
import com.facebook.react.bridge.ReactContext
import com.oney.WebRTCModule.RTCVideoViewManager
import com.oney.WebRTCModule.WebRTCView
import expo.modules.kotlin.records.Field
import expo.modules.kotlin.records.Record

/** The watched screen, and the microphone button its window shows. */
class FloatingVideo : Record {
  @Field val stream: String = ""
  @Field val width: Int = 0
  @Field val height: Int = 0
  /** Floats it when the person leaves Monky. */
  @Field val automatic: Boolean = false
  @Field val muted: Boolean = false
  /** What the button does, for the screen reader. */
  @Field val microphone: String = ""
}

/**
 * The watched screen in Android's floating window (picture-in-picture). The whole activity floats, and React
 * Native mounts nothing while it is paused there: a native view over the app shows only the video, and leaves
 * with the window. Every call comes from the main thread.
 */
class FloatingScreen(
  private val react: () -> ReactContext?,
  private val activity: () -> Activity?,
  private val onMicrophone: () -> Unit,
) {
  private var screen: FloatingVideo? = null
  private var ratio = Rational(16, 9)
  /** The activity being listened to; a recreated one is listened to anew. */
  private var host: ComponentActivity? = null
  private var overlay: FrameLayout? = null
  private var video: WebRTCView? = null
  private val views = RTCVideoViewManager()
  private val modeChanged = Consumer<PictureInPictureModeChangedInfo> { info ->
    if (info.isInPictureInPictureMode) show() else hide()
  }
  private val microphonePressed = object : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) = onMicrophone()
  }

  /** `ready`, `unsupported` (this phone or its Android can't) or `blocked` (turned off for Monky in the settings). */
  fun support(context: Context): String {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O
      || !context.packageManager.hasSystemFeature(PackageManager.FEATURE_PICTURE_IN_PICTURE)) return "unsupported"
    val operations = context.getSystemService(Context.APP_OPS_SERVICE) as AppOpsManager
    val mode = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
      operations.unsafeCheckOpNoThrow(AppOpsManager.OPSTR_PICTURE_IN_PICTURE, Process.myUid(), context.packageName)
    } else {
      @Suppress("DEPRECATION")
      operations.checkOpNoThrow(AppOpsManager.OPSTR_PICTURE_IN_PICTURE, Process.myUid(), context.packageName)
    }
    return if (mode == AppOpsManager.MODE_ALLOWED) "ready" else "blocked"
  }

  /** The screen that may float now, or null when nothing is watched: a window already floating closes then. */
  fun set(next: FloatingVideo?) {
    screen = next
    if (next != null && next.width > 0 && next.height > 0) ratio = clampedRatio(next.width, next.height)
    val current = activity() as? ComponentActivity ?: return
    if (next != null) listen(current)
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
    try {
      current.setPictureInPictureParams(params(current))
    } catch (error: RuntimeException) {
      // Phones without the window refuse it; `support` already tells the person.
      Log.w(TAG, "Could not set up the floating window", error)
    }
    video?.let { views.setStreamURL(it, next?.stream) }
    // Its video ended: the window has nothing to show, and the call goes on behind.
    if (next == null && overlay != null) current.moveTaskToBack(false)
  }

  /** Floats the screen now; false when Android refused. */
  fun enter(): Boolean {
    val current = activity() as? ComponentActivity ?: return false
    if (screen == null || Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return false
    return try {
      current.enterPictureInPictureMode(params(current))
    } catch (error: RuntimeException) {
      Log.w(TAG, "Could not open the floating window", error)
      false
    }
  }

  /** Android 12 floats it by itself when the person goes home; before, the app asks as they leave. */
  fun userLeaves() {
    if (screen?.automatic == true && Build.VERSION.SDK_INT < Build.VERSION_CODES.S) enter()
  }

  fun release() {
    hide()
    host?.let {
      it.removeOnPictureInPictureModeChangedListener(modeChanged)
      it.unregisterReceiver(microphonePressed)
    }
    host = null
  }

  private fun listen(current: ComponentActivity) {
    if (host === current) return
    release()
    current.addOnPictureInPictureModeChangedListener(modeChanged)
    ContextCompat.registerReceiver(current, microphonePressed, IntentFilter(ACTION_MICROPHONE),
      ContextCompat.RECEIVER_NOT_EXPORTED)
    host = current
  }

  @RequiresApi(Build.VERSION_CODES.O)
  private fun params(context: Context): PictureInPictureParams {
    val builder = PictureInPictureParams.Builder().setAspectRatio(ratio)
    screen?.let { builder.setActions(listOf(microphoneAction(context, it))) }
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
      builder.setAutoEnterEnabled(screen?.automatic == true).setSeamlessResizeEnabled(true)
    }
    return builder.build()
  }

  /** Without a button of its own, the window shows Android's play and skip ones, for the app's sound effects. */
  @RequiresApi(Build.VERSION_CODES.O)
  private fun microphoneAction(context: Context, screen: FloatingVideo): RemoteAction {
    val icon = if (screen.muted) R.drawable.monky_microphone_off else R.drawable.monky_microphone
    val pressed = PendingIntent.getBroadcast(context, 0, Intent(ACTION_MICROPHONE).setPackage(context.packageName),
      PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
    return RemoteAction(Icon.createWithResource(context, icon), screen.microphone, screen.microphone, pressed)
  }

  private fun show() {
    val current = host ?: return
    val context = react() ?: return
    if (overlay != null) return
    val view = WebRTCView(context)
    views.setObjectFit(view, "contain")
    // Above the app's own video surface, which stays where it was for the way back.
    views.setZOrder(view, 1)
    val cover = FrameLayout(current).apply {
      setBackgroundColor(Color.BLACK)
      addView(view, FrameLayout.LayoutParams(MATCH_PARENT, MATCH_PARENT))
    }
    current.findViewById<ViewGroup>(android.R.id.content)
      .addView(cover, FrameLayout.LayoutParams(MATCH_PARENT, MATCH_PARENT))
    views.setStreamURL(view, screen?.stream)
    overlay = cover
    video = view
  }

  private fun hide() {
    val cover = overlay ?: return
    video?.let { views.setStreamURL(it, null) }
    (cover.parent as? ViewGroup)?.removeView(cover)
    overlay = null
    video = null
  }

  /** Android takes shapes between 1:2.39 and 2.39:1; a narrower or wider screen floats with bars. */
  private fun clampedRatio(width: Int, height: Int): Rational = when {
    width * 100L > height * 239L -> Rational(239, 100)
    height * 100L > width * 239L -> Rational(100, 239)
    else -> Rational(width, height)
  }

  companion object {
    private const val TAG = "MonkyFloatingScreen"
    private const val ACTION_MICROPHONE = "com.monky.app.FLOATING_MICROPHONE"
  }
}
