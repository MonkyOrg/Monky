import AVFoundation
import AVKit
import ExpoModulesCore
import UIKit

/**
 * The phone's side of a call on iOS: the audio session in voice-chat mode
 * (echo cancellation, the call volume) and the device the call sounds on: the
 * speaker, the receiver or a headset. The `audio` background mode keeps the
 * call running while Monky is not on screen.
 *
 * Automatic: a headset when one is connected, else the speaker, as a group
 * call app does. A device the person picks holds until it goes away or another
 * headset arrives.
 */
public class MonkyCallModule: Module {
  /** Told when the call's route changes: a device picked, a headset plugged in or out. */
  private var routeObserver: NSObjectProtocol?
  /** The device the person picked for this call; nil while the choice is automatic. */
  private var chosen: String?

  private struct Device {
    let id: String
    let kind: String
    let name: String
    let port: AVAudioSessionPortDescription?
    /// It hears with its own microphone; the speaker and the receiver use the phone's.
    var microphone: Bool { port != nil }
  }

  private static let speaker = "speaker"
  private static let receiver = "receiver"

  public func definition() -> ModuleDefinition {
    Name("MonkyCall")

    Events("onRouteChange")

    Function("start") { (_: String, _: String, _: String) in
      let session = AVAudioSession.sharedInstance()
      try session.setCategory(.playAndRecord, mode: .voiceChat, options: [.allowBluetooth, .allowBluetoothA2DP])
      try session.setActive(true)
      // A re-admission of the same call keeps the device the person chose.
      if self.routeObserver == nil {
        self.chosen = nil
        try self.apply()
      }
      self.watchRoute()
    }

    Function("update") { (_: String, _: String, _: String) in }

    // iOS stops every camera while the app is off screen; no background mode keeps it (see cameraVisibility.ts).
    Function("setCamera") { (_: Bool) in }

    Function("stop") {
      self.unwatchRoute()
      self.chosen = nil
      let session = AVAudioSession.sharedInstance()
      try? session.setPreferredInput(nil)
      try? session.overrideOutputAudioPort(.none)
      try? session.setActive(false, options: .notifyOthersOnDeactivation)
    }

    Function("audio") { () -> [String: Any] in
      self.snapshot()
    }

    Function("selectDevice") { (id: String?) in
      self.chosen = id.flatMap { wanted in self.devices().contains(where: { $0.id == wanted }) ? wanted : nil }
      try self.apply()
      self.sendEvent("onRouteChange", self.snapshot())
    }

    // The floating window itself belongs to react-native-webrtc's video view (see useFloatingScreen.ts).
    Function("floatingSupport") { () -> String in
      AVPictureInPictureController.isPictureInPictureSupported() ? "ready" : "unsupported"
    }
  }

  private func watchRoute() {
    guard routeObserver == nil else { return }
    routeObserver = NotificationCenter.default.addObserver(
      forName: AVAudioSession.routeChangeNotification, object: nil, queue: .main
    ) { [weak self] notification in
      guard let self = self else { return }
      let raw = notification.userInfo?[AVAudioSessionRouteChangeReasonKey] as? UInt
      let reason = raw.flatMap { AVAudioSession.RouteChangeReason(rawValue: $0) }
      // A headset put on during the call takes it over; one taken off hands it back. The app's own
      // overrides change the route too: those are only reported, never answered with another one.
      if reason == .newDeviceAvailable {
        self.chosen = nil
        try? self.apply()
      } else if reason == .oldDeviceUnavailable {
        try? self.apply()
      }
      self.sendEvent("onRouteChange", self.snapshot())
    }
  }

  private func unwatchRoute() {
    if let observer = routeObserver { NotificationCenter.default.removeObserver(observer) }
    routeObserver = nil
  }

  /** The devices a call can use now: the receiver (iPhone), the speaker and each headset with a microphone. */
  private func devices() -> [Device] {
    var list: [Device] = [Device(id: Self.speaker, kind: "speaker", name: "", port: nil)]
    if UIDevice.current.userInterfaceIdiom == .phone {
      list.append(Device(id: Self.receiver, kind: "earpiece", name: "", port: nil))
    }
    for port in AVAudioSession.sharedInstance().availableInputs ?? [] {
      guard let kind = Self.kind(of: port.portType) else { continue }
      list.append(Device(id: port.uid, kind: kind, name: port.portName, port: port))
    }
    return list
  }

  private static func kind(of type: AVAudioSession.Port) -> String? {
    switch type {
    case .headsetMic: return "wired"
    case .usbAudio: return "usb"
    case .bluetoothHFP: return "bluetooth"
    case .carAudio: return "car"
    default: return nil
    }
  }

  /** Headphones without a microphone only play: iOS sends the call to them on its own. */
  private func playsOnHeadphones() -> Bool {
    let outputs: Set<AVAudioSession.Port> = [.headphones, .bluetoothA2DP, .bluetoothLE, .bluetoothHFP, .usbAudio, .carAudio]
    return AVAudioSession.sharedInstance().currentRoute.outputs.contains { outputs.contains($0.portType) }
  }

  private func apply() throws {
    let session = AVAudioSession.sharedInstance()
    let devices = self.devices()
    guard let target = devices.first(where: { $0.id == chosen }) else {
      chosen = nil
      let headset = devices.first(where: { $0.kind == "bluetooth" || $0.kind == "car" })
        ?? devices.first(where: { $0.kind == "wired" || $0.kind == "usb" })
      try session.setPreferredInput(headset?.port)
      try session.overrideOutputAudioPort((headset != nil || playsOnHeadphones()) ? .none : .speaker)
      return
    }
    switch target.id {
    case Self.speaker:
      try session.overrideOutputAudioPort(.speaker)
    case Self.receiver:
      try session.setPreferredInput(session.availableInputs?.first(where: { $0.portType == .builtInMic }))
      try session.overrideOutputAudioPort(.none)
    default:
      try session.setPreferredInput(target.port)
      try session.overrideOutputAudioPort(.none)
    }
  }

  private func current(_ devices: [Device]) -> Device? {
    let route = AVAudioSession.sharedInstance().currentRoute
    guard let output = route.outputs.first else { return nil }
    switch output.portType {
    case .builtInSpeaker: return devices.first(where: { $0.id == Self.speaker })
    case .builtInReceiver: return devices.first(where: { $0.id == Self.receiver })
    default:
      if let input = route.inputs.first, let match = devices.first(where: { $0.id == input.uid }) { return match }
      return devices.first(where: { $0.port != nil })
    }
  }

  /** What JavaScript reads: an empty id stands for none (no current device, an automatic choice). */
  private func snapshot() -> [String: Any] {
    let devices = self.devices()
    return [
      "devices": devices.map { ["id": $0.id, "kind": $0.kind, "name": $0.name, "microphone": $0.microphone] },
      "current": current(devices)?.id ?? "",
      "chosen": chosen ?? "",
    ]
  }
}
