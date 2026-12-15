package expo.modules.monkycall

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.media.AudioDeviceCallback
import android.media.AudioDeviceInfo
import android.media.AudioManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import androidx.core.content.ContextCompat

/**
 * Where the call sounds and which microphone it hears: the speaker, the earpiece,
 * a wired or USB headset, or a Bluetooth one. Android keeps the call on the earpiece
 * or a wired headset by itself, never on Bluetooth: a Bluetooth headset is used only
 * when it is chosen as the call's device, so the automatic choice does it here.
 *
 * Automatic: the headset that arrived last, else Bluetooth, else a wired or USB
 * headset, else the speaker, as a group call app does. A device the person picks
 * holds until it goes away or another headset arrives.
 */
class CallAudioRoute(private val context: Context, private val changed: () -> Unit) {
  /** A device of the call, as JavaScript sees it; `microphone`: it hears with its own, not the phone's. */
  data class Device(val id: Int, val kind: String, val name: String, val microphone: Boolean, internal val info: AudioDeviceInfo)

  private val audio: AudioManager
    get() = context.getSystemService(Context.AUDIO_SERVICE) as AudioManager

  /** The device the person picked for this call; null while the choice is automatic. */
  private var chosen: Int? = null
  /** The headset connected last, which the automatic choice prefers. */
  private var arrived: Int? = null
  private var devicesWatch: AudioDeviceCallback? = null
  private var routeWatch: Any? = null
  /** Before Android 12, Bluetooth is reached by opening its SCO link, which reports when it is up. */
  private var scoWatch: BroadcastReceiver? = null
  private var scoStarted = false

  fun start() {
    chosen = null
    arrived = null
    watch()
    apply()
  }

  fun stop() {
    unwatch()
    val manager = audio
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) manager.clearCommunicationDevice()
    stopSco(manager)
    @Suppress("DEPRECATION")
    manager.isSpeakerphoneOn = false
    chosen = null
    arrived = null
  }

  /** `id` null goes back to the automatic choice. */
  fun select(id: Int?) {
    chosen = id?.takeIf { wanted -> devices().any { it.id == wanted } }
    apply()
    changed()
  }

  fun snapshot(): Map<String, Any?> {
    val devices = devices()
    return mapOf(
      "devices" to devices.map { mapOf("id" to it.id.toString(), "kind" to it.kind, "name" to it.name, "microphone" to it.microphone) },
      "current" to current(devices)?.id?.toString(),
      "chosen" to chosen?.toString(),
    )
  }

  /** The devices a call can use now, one per headset, the phone's own first. */
  fun devices(): List<Device> {
    val manager = audio
    val infos = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
      manager.availableCommunicationDevices
    } else {
      manager.getDevices(AudioManager.GET_DEVICES_OUTPUTS).toList()
    }
    val inputs = manager.getDevices(AudioManager.GET_DEVICES_INPUTS).map { it.type }.toSet()
    val devices = mutableListOf<Device>()
    for (info in infos) {
      val kind = kindOf(info.type) ?: continue
      val name = info.productName?.toString().orEmpty()
      // A headset that speaks both Bluetooth LE and classic shows up twice: it is one device.
      if (devices.any { it.kind == kind && (kind == SPEAKER || kind == EARPIECE || it.name == name) }) continue
      val microphone = when (kind) {
        // Headphones without a microphone (TYPE_WIRED_HEADPHONES) leave the call on the phone's.
        WIRED -> info.type == AudioDeviceInfo.TYPE_WIRED_HEADSET
        USB -> AudioDeviceInfo.TYPE_USB_HEADSET in inputs || AudioDeviceInfo.TYPE_USB_DEVICE in inputs
        // A Bluetooth device that carries calls (HFP or LE Audio) always has a microphone.
        BLUETOOTH -> true
        else -> false
      }
      devices.add(Device(info.id, kind, name, microphone, info))
    }
    return devices.sortedBy { ORDER.indexOf(it.kind) }
  }

  private fun current(devices: List<Device>): Device? {
    val manager = audio
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
      val device = manager.communicationDevice ?: return null
      return devices.firstOrNull { it.id == device.id } ?: devices.firstOrNull { it.kind == kindOf(device.type) }
    }
    @Suppress("DEPRECATION")
    return when {
      manager.isBluetoothScoOn -> devices.firstOrNull { it.kind == BLUETOOTH }
      manager.isSpeakerphoneOn -> devices.firstOrNull { it.kind == SPEAKER }
      else -> devices.firstOrNull { it.kind == WIRED || it.kind == USB } ?: devices.firstOrNull { it.kind == EARPIECE }
    }
  }

  private fun automatic(devices: List<Device>): Device? =
    devices.firstOrNull { it.id == arrived }
      ?: devices.firstOrNull { it.kind == BLUETOOTH || it.kind == HEARING_AID }
      ?: devices.firstOrNull { it.kind == WIRED || it.kind == USB }
      ?: devices.firstOrNull { it.kind == SPEAKER }
      ?: devices.firstOrNull()

  private fun apply() {
    val devices = devices()
    val target = devices.firstOrNull { it.id == chosen } ?: automatic(devices) ?: return
    if (target.id != chosen) chosen = null
    val manager = audio
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
      if (manager.communicationDevice?.id != target.id) manager.setCommunicationDevice(target.info)
      return
    }
    @Suppress("DEPRECATION")
    when (target.kind) {
      SPEAKER -> {
        stopSco(manager)
        manager.isSpeakerphoneOn = true
      }
      BLUETOOTH, HEARING_AID -> {
        manager.isSpeakerphoneOn = false
        if (!scoStarted) {
          scoStarted = true
          manager.startBluetoothSco()
        }
        manager.isBluetoothScoOn = true
      }
      else -> {
        stopSco(manager)
        manager.isSpeakerphoneOn = false
      }
    }
  }

  @Suppress("DEPRECATION")
  private fun stopSco(manager: AudioManager) {
    if (!scoStarted) return
    scoStarted = false
    manager.isBluetoothScoOn = false
    manager.stopBluetoothSco()
  }

  private fun watch() {
    val manager = audio
    if (devicesWatch == null) {
      val watch = object : AudioDeviceCallback() {
        override fun onAudioDevicesAdded(added: Array<out AudioDeviceInfo>) {
          // A headset put on during the call takes it over, as in a phone call.
          val headset = added.lastOrNull { it.isSink && kindOf(it.type).let { kind -> kind != null && kind != SPEAKER && kind != EARPIECE } }
          if (headset != null) {
            arrived = headset.id
            chosen = null
          }
          apply()
          changed()
        }

        override fun onAudioDevicesRemoved(removed: Array<out AudioDeviceInfo>) {
          apply()
          changed()
        }
      }
      // Registering reports the devices already there as arrivals: the automatic choice runs once more.
      manager.registerAudioDeviceCallback(watch, Handler(Looper.getMainLooper()))
      devicesWatch = watch
    }
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
      if (routeWatch == null) {
        val watch = AudioManager.OnCommunicationDeviceChangedListener { changed() }
        manager.addOnCommunicationDeviceChangedListener(ContextCompat.getMainExecutor(context), watch)
        routeWatch = watch
      }
    } else if (scoWatch == null) {
      val watch = object : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) = changed()
      }
      ContextCompat.registerReceiver(context, watch, IntentFilter(AudioManager.ACTION_SCO_AUDIO_STATE_UPDATED),
        ContextCompat.RECEIVER_NOT_EXPORTED)
      scoWatch = watch
    }
  }

  private fun unwatch() {
    val manager = audio
    devicesWatch?.let { manager.unregisterAudioDeviceCallback(it) }
    devicesWatch = null
    val watch = routeWatch
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S && watch is AudioManager.OnCommunicationDeviceChangedListener) {
      manager.removeOnCommunicationDeviceChangedListener(watch)
    }
    routeWatch = null
    scoWatch?.let { context.unregisterReceiver(it) }
    scoWatch = null
  }

  companion object {
    const val SPEAKER = "speaker"
    const val EARPIECE = "earpiece"
    const val WIRED = "wired"
    const val USB = "usb"
    const val BLUETOOTH = "bluetooth"
    const val HEARING_AID = "hearingAid"
    private val ORDER = listOf(SPEAKER, EARPIECE, WIRED, USB, BLUETOOTH, HEARING_AID)

    /** Only what can carry a call: a Bluetooth device that only plays music (A2DP) cannot. */
    fun kindOf(type: Int): String? = when (type) {
      AudioDeviceInfo.TYPE_BUILTIN_SPEAKER -> SPEAKER
      AudioDeviceInfo.TYPE_BUILTIN_EARPIECE -> EARPIECE
      AudioDeviceInfo.TYPE_WIRED_HEADSET, AudioDeviceInfo.TYPE_WIRED_HEADPHONES -> WIRED
      AudioDeviceInfo.TYPE_USB_HEADSET, AudioDeviceInfo.TYPE_USB_DEVICE -> USB
      AudioDeviceInfo.TYPE_BLUETOOTH_SCO, AudioDeviceInfo.TYPE_BLE_HEADSET, AudioDeviceInfo.TYPE_BLE_SPEAKER -> BLUETOOTH
      AudioDeviceInfo.TYPE_HEARING_AID -> HEARING_AID
      else -> null
    }
  }
}
