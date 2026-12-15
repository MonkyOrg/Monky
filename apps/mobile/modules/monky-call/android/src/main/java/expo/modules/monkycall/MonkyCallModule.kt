package expo.modules.monkycall

import android.content.Context
import android.content.Intent
import android.media.AudioAttributes
import android.media.AudioDeviceCallback
import android.media.AudioDeviceInfo
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.util.Log
import androidx.core.content.ContextCompat
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.ReactContext
import com.facebook.react.bridge.UiThreadUtil
import com.facebook.react.jstasks.HeadlessJsTaskConfig
import com.facebook.react.jstasks.HeadlessJsTaskContext
import com.oney.WebRTCModule.WebRTCModuleOptions
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/**
 * The phone's side of a call: audio in communication mode (echo cancellation,
 * the right volume stream), the speaker or the earpiece, and a foreground
 * service so Android keeps the microphone and the connection alive while
 * Monky is in the background.
 */
class MonkyCallModule : Module() {
  /** Set while a call holds the audio focus: an AudioFocusRequest from Android 8, a listener before. */
  private var focus: Any? = null
  private var previousMode = AudioManager.MODE_NORMAL
  /** The headless task that keeps JavaScript timers running in the background during a call. */
  private var keepAliveTask: Int? = null
  /** Told when a headset comes or goes, and (Android 12+) when the call's output really changed. */
  private var devicesWatch: AudioDeviceCallback? = null
  private var routeWatch: Any? = null

  private val context: Context
    get() = appContext.reactContext ?: throw Exceptions.ReactContextLost()

  private val audio: AudioManager
    get() = context.getSystemService(Context.AUDIO_SERVICE) as AudioManager

  override fun definition() = ModuleDefinition {
    Name("MonkyCall")

    // Where the call sounds changes after the request (Android 12 switches the output asynchronously) and on
    // its own (a headset plugged in or out): the app hears it here instead of guessing right after asking.
    Events("onRouteChange")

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
      // Like a group call app, the speaker unless the person wears something to listen with.
      // A re-admission of the same call keeps what the person chose.
      if (first) setSpeaker(!hasHeadset())
      watchRoute(manager)
      showNotification(channel, title, text)
      startKeepAlive()
    }

    Function("update") { channel: String, title: String, text: String ->
      if (focus != null) showNotification(channel, title, text)
    }

    Function("stop") {
      context.stopService(Intent(context, MonkyCallService::class.java))
      val manager = audio
      unwatchRoute(manager)
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) manager.clearCommunicationDevice()
      @Suppress("DEPRECATION")
      manager.isSpeakerphoneOn = false
      manager.mode = previousMode
      abandonFocus(manager)
      stopKeepAlive()
    }

    Function("setSpeaker") { on: Boolean -> setSpeaker(on) }

    Function("route") { route() }

    Function("canLeaveSpeaker") { canLeaveSpeaker() }
  }

  private fun emitRoute() {
    sendEvent("onRouteChange", mapOf("route" to route(), "canLeaveSpeaker" to canLeaveSpeaker()))
  }

  private fun watchRoute(manager: AudioManager) {
    if (devicesWatch == null) {
      val watch = object : AudioDeviceCallback() {
        override fun onAudioDevicesAdded(added: Array<out AudioDeviceInfo>) = emitRoute()
        override fun onAudioDevicesRemoved(removed: Array<out AudioDeviceInfo>) = emitRoute()
      }
      manager.registerAudioDeviceCallback(watch, Handler(Looper.getMainLooper()))
      devicesWatch = watch
    }
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S && routeWatch == null) {
      val watch = AudioManager.OnCommunicationDeviceChangedListener { emitRoute() }
      manager.addOnCommunicationDeviceChangedListener(ContextCompat.getMainExecutor(context), watch)
      routeWatch = watch
    }
  }

  private fun unwatchRoute(manager: AudioManager) {
    devicesWatch?.let { manager.unregisterAudioDeviceCallback(it) }
    devicesWatch = null
    val watch = routeWatch
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S && watch is AudioManager.OnCommunicationDeviceChangedListener) {
      manager.removeOnCommunicationDeviceChangedListener(watch)
    }
    routeWatch = null
  }

  /** Whether the call has somewhere to sound besides the speaker: the earpiece, or a headset. */
  private fun canLeaveSpeaker(): Boolean {
    val manager = audio
    val types = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
      manager.availableCommunicationDevices.map { it.type }
    } else {
      manager.getDevices(AudioManager.GET_DEVICES_OUTPUTS).map { it.type }
    }
    return types.any { it == AudioDeviceInfo.TYPE_BUILTIN_EARPIECE || it in HEADSETS }
  }

  private fun showNotification(channel: String, title: String, text: String) {
    val intent = Intent(context, MonkyCallService::class.java)
      .putExtra(MonkyCallService.EXTRA_CHANNEL, channel)
      .putExtra(MonkyCallService.EXTRA_TITLE, title)
      .putExtra(MonkyCallService.EXTRA_TEXT, text)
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

  private fun setSpeaker(on: Boolean) {
    val manager = audio
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
      if (on) {
        manager.availableCommunicationDevices
          .firstOrNull { it.type == AudioDeviceInfo.TYPE_BUILTIN_SPEAKER }
          ?.let { manager.setCommunicationDevice(it) }
      } else {
        manager.clearCommunicationDevice()
      }
    } else {
      @Suppress("DEPRECATION")
      manager.isSpeakerphoneOn = on
    }
  }

  private fun hasHeadset(): Boolean =
    audio.getDevices(AudioManager.GET_DEVICES_OUTPUTS).any { it.type in HEADSETS }

  /** Where the call sounds now: `speaker`, `earpiece` or `headset` (wired, USB or Bluetooth). */
  private fun route(): String {
    val manager = audio
    val device = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) manager.communicationDevice else null
    return when {
      device != null && device.type in HEADSETS -> "headset"
      device != null && device.type == AudioDeviceInfo.TYPE_BUILTIN_SPEAKER -> "speaker"
      device != null -> "earpiece"
      @Suppress("DEPRECATION") manager.isSpeakerphoneOn -> "speaker"
      hasHeadset() -> "headset"
      else -> "earpiece"
    }
  }

  companion object {
    /** Registered by the app (index.ts); it resolves when the call ends. */
    private const val KEEP_ALIVE_TASK = "MonkyCallKeepAlive"
    private val HEADSETS = setOf(
      AudioDeviceInfo.TYPE_WIRED_HEADSET,
      AudioDeviceInfo.TYPE_WIRED_HEADPHONES,
      AudioDeviceInfo.TYPE_USB_HEADSET,
      AudioDeviceInfo.TYPE_BLUETOOTH_SCO,
      AudioDeviceInfo.TYPE_BLUETOOTH_A2DP,
      AudioDeviceInfo.TYPE_BLE_HEADSET,
    )
  }
}
