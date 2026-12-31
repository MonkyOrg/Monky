package expo.modules.monkycall

import android.content.Context
import android.content.Intent
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.os.Build
import android.util.Log
import androidx.core.content.ContextCompat
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.ReactContext
import com.facebook.react.bridge.UiThreadUtil
import com.facebook.react.jstasks.HeadlessJsTaskConfig
import com.facebook.react.jstasks.HeadlessJsTaskContext
import com.oney.WebRTCModule.WebRTCModuleOptions
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/**
 * The phone's side of a call: audio in communication mode (echo cancellation,
 * the right volume stream), the device it sounds on (CallAudioRoute), and a
 * foreground service so Android keeps the microphone, the camera and the
 * connection alive while Monky is in the background or the phone is locked.
 */
class MonkyCallModule : Module() {
  /** Set while a call holds the audio focus: an AudioFocusRequest from Android 8, a listener before. */
  private var focus: Any? = null
  private var previousMode = AudioManager.MODE_NORMAL
  /** The headless task that keeps JavaScript timers running in the background during a call. */
  private var keepAliveTask: Int? = null
  private var callRoute: CallAudioRoute? = null
  private val floating = FloatingScreen(
    { appContext.reactContext as? ReactContext }, { appContext.currentActivity }, { sendEvent("onFloatingMicrophone") },
  )
  /** What the ongoing notification says, kept to show it again when the camera changes. */
  private var texts: Triple<String, String, String>? = null
  /** The call films: its service also holds the camera. */
  private var camera = false

  private val context: Context
    get() = appContext.reactContext ?: throw Exceptions.ReactContextLost()

  private val audio: AudioManager
    get() = context.getSystemService(Context.AUDIO_SERVICE) as AudioManager

  private fun route(): CallAudioRoute =
    callRoute ?: CallAudioRoute(context) { sendEvent("onRouteChange", route().snapshot()) }.also { callRoute = it }

  override fun definition() = ModuleDefinition {
    Name("MonkyCall")

    // Where the call sounds changes after the request (Android 12 switches the device asynchronously) and on
    // its own (a headset connected or gone): the app hears it here instead of guessing right after asking.
    Events("onRouteChange", "onFloatingMicrophone")

    // Android 14 lets a screen be captured only from a foreground service of the mediaProjection type,
    // started once the person agreed: react-native-webrtc runs that service when this is on.
    OnCreate {
      WebRTCModuleOptions.getInstance().enableMediaProjectionService = true
    }

    Function("start") { channel: String, title: String, text: String ->
      val manager = audio
      val first = focus == null
      if (first) {
        previousMode = manager.mode
        focus = requestFocus(manager)
      }
      manager.mode = AudioManager.MODE_IN_COMMUNICATION
      // A re-admission of the same call keeps the device the person chose.
      if (first) route().start()
      showNotification(channel, title, text)
      startKeepAlive()
    }

    Function("update") { channel: String, title: String, text: String ->
      if (focus != null) showNotification(channel, title, text)
    }

    Function("setCamera") { on: Boolean ->
      if (camera != on) {
        camera = on
        texts?.let { (channel, title, text) -> showNotification(channel, title, text) }
      }
    }

    Function("stop") {
      texts = null
      camera = false
      context.stopService(Intent(context, MonkyCallService::class.java))
      val manager = audio
      callRoute?.stop()
      manager.mode = previousMode
      abandonFocus(manager)
      stopKeepAlive()
    }

    Function("audio") { route().snapshot() }

    Function("selectDevice") { id: String? -> route().select(id?.toIntOrNull()) }

    Function("floatingSupport") { floating.support(context) }

    AsyncFunction("setFloatingScreen") { screen: FloatingVideo? -> floating.set(screen) }.runOnQueue(Queues.MAIN)

    AsyncFunction("floatScreen") { floating.enter() }.runOnQueue(Queues.MAIN)

    OnUserLeavesActivity { floating.userLeaves() }

    OnActivityDestroys { floating.release() }
  }

  private fun showNotification(channel: String, title: String, text: String) {
    texts = Triple(channel, title, text)
    val intent = Intent(context, MonkyCallService::class.java)
      .putExtra(MonkyCallService.EXTRA_CHANNEL, channel)
      .putExtra(MonkyCallService.EXTRA_TITLE, title)
      .putExtra(MonkyCallService.EXTRA_TEXT, text)
      .putExtra(MonkyCallService.EXTRA_CAMERA, camera)
    try {
      ContextCompat.startForegroundService(context, intent)
    } catch (error: RuntimeException) {
      // Android refuses it from the background; the call goes on while Monky is open.
      Log.w("MonkyCall", "Could not start the call service", error)
    }
  }

  /**
   * React Native stops the JavaScript timers while the app is in the background,
   * unless a headless task runs. A call needs them there: reconnecting after the
   * network changes, the SFU rejoin backoff, the recovery of peer links.
   */
  private fun startKeepAlive() {
    val react = appContext.reactContext as? ReactContext ?: return
    UiThreadUtil.runOnUiThread {
      if (keepAliveTask != null) return@runOnUiThread
      try {
        keepAliveTask = HeadlessJsTaskContext.getInstance(react)
          .startTask(HeadlessJsTaskConfig(KEEP_ALIVE_TASK, Arguments.createMap(), 0, true))
      } catch (error: RuntimeException) {
        Log.w("MonkyCall", "Could not keep the call's timers running", error)
      }
    }
  }

  private fun stopKeepAlive() {
    val react = appContext.reactContext as? ReactContext ?: return
    UiThreadUtil.runOnUiThread {
      val task = keepAliveTask ?: return@runOnUiThread
      keepAliveTask = null
      val tasks = HeadlessJsTaskContext.getInstance(react)
      if (tasks.isTaskRunning(task)) tasks.finishTask(task)
    }
  }

  private fun requestFocus(manager: AudioManager): Any {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      val request = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT)
        .setAudioAttributes(
          AudioAttributes.Builder()
            .setUsage(AudioAttributes.USAGE_VOICE_COMMUNICATION)
            .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
            .build()
        )
        .build()
      manager.requestAudioFocus(request)
      return request
    }
    val listener = AudioManager.OnAudioFocusChangeListener {}
    @Suppress("DEPRECATION")
    manager.requestAudioFocus(listener, AudioManager.STREAM_VOICE_CALL, AudioManager.AUDIOFOCUS_GAIN_TRANSIENT)
    return listener
  }

  private fun abandonFocus(manager: AudioManager) {
    val held = focus ?: return
    focus = null
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && held is AudioFocusRequest) {
      manager.abandonAudioFocusRequest(held)
    } else if (held is AudioManager.OnAudioFocusChangeListener) {
      @Suppress("DEPRECATION")
      manager.abandonAudioFocus(held)
    }
  }

  companion object {
    /** Registered by the app (index.ts); it resolves when the call ends. */
    private const val KEEP_ALIVE_TASK = "MonkyCallKeepAlive"
  }
}
