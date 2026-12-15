import AVFoundation
import ExpoModulesCore
import UIKit

/**
 * The phone's side of a call on iOS: the audio session in voice-chat mode
 * (echo cancellation, the call volume), the speaker or the receiver. The
 * `audio` background mode keeps the call running while Monky is not on screen.
 */
public class MonkyCallModule: Module {
  /** Told when the call's output changes: the speaker toggled, a headset plugged in or out. */
  private var routeObserver: NSObjectProtocol?

  public func definition() -> ModuleDefinition {
    Name("MonkyCall")

    Events("onRouteChange")

    Function("start") { (_: String, _: String, _: String) in
      let session = AVAudioSession.sharedInstance()
      try session.setCategory(.playAndRecord, mode: .voiceChat, options: [.allowBluetooth, .allowBluetoothA2DP])
      try session.setActive(true)
      // Like a group call app, the speaker unless the person wears something to listen with.
      try self.setSpeaker(!self.hasHeadset())
      self.watchRoute()
    }

    Function("update") { (_: String, _: String, _: String) in }

    Function("stop") {
      self.unwatchRoute()
      try? AVAudioSession.sharedInstance().overrideOutputAudioPort(.none)
      try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
    }

    Function("setSpeaker") { (on: Bool) in
      try self.setSpeaker(on)
    }

    Function("route") { () -> String in
      self.route()
    }

    Function("canLeaveSpeaker") { () -> Bool in
      self.canLeaveSpeaker()
    }
  }

  private func watchRoute() {
    guard routeObserver == nil else { return }
    routeObserver = NotificationCenter.default.addObserver(
      forName: AVAudioSession.routeChangeNotification, object: nil, queue: .main
    ) { [weak self] _ in
      guard let self = self else { return }
      self.sendEvent("onRouteChange", ["route": self.route(), "canLeaveSpeaker": self.canLeaveSpeaker()])
    }
  }

  private func unwatchRoute() {
    if let observer = routeObserver { NotificationCenter.default.removeObserver(observer) }
    routeObserver = nil
  }

  /** An iPhone always has its receiver; an iPad only leaves the speaker for a headset. */
  private func canLeaveSpeaker() -> Bool {
    UIDevice.current.userInterfaceIdiom == .phone || hasHeadset()
  }

  private static let headsets: Set<AVAudioSession.Port> = [
    .headphones, .bluetoothA2DP, .bluetoothHFP, .bluetoothLE, .usbAudio, .carAudio,
  ]

  private func setSpeaker(_ on: Bool) throws {
    try AVAudioSession.sharedInstance().overrideOutputAudioPort(on ? .speaker : .none)
  }

  private func hasHeadset() -> Bool {
    AVAudioSession.sharedInstance().currentRoute.outputs.contains { Self.headsets.contains($0.portType) }
  }

  /** Where the call sounds now: `speaker`, `earpiece` or `headset`. */
  private func route() -> String {
    let outputs = AVAudioSession.sharedInstance().currentRoute.outputs
    if outputs.contains(where: { Self.headsets.contains($0.portType) }) { return "headset" }
    if outputs.contains(where: { $0.portType == .builtInSpeaker }) { return "speaker" }
    return "earpiece"
  }
}