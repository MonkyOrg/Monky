import AVFoundation
import ExpoModulesCore

/**
 * The phone's side of a call on iOS: the audio session in voice-chat mode
 * (echo cancellation, the call volume), the speaker or the receiver. The
 * `audio` background mode keeps the call running while Monky is not on screen.
 */
public class MonkyCallModule: Module {
  public func definition() -> ModuleDefinition {
    Name("MonkyCall")

    Function("start") { (_: String, _: String, _: String) in
      let session = AVAudioSession.sharedInstance()
      try session.setCategory(.playAndRecord, mode: .voiceChat, options: [.allowBluetooth, .allowBluetoothA2DP])
      try session.setActive(true)
      // Like a group call app, the speaker unless the person wears something to listen with.
      try self.setSpeaker(!self.hasHeadset())
    }

    Function("update") { (_: String, _: String, _: String) in }

    Function("stop") {
      try? AVAudioSession.sharedInstance().overrideOutputAudioPort(.none)
      try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
    }

    Function("setSpeaker") { (on: Bool) in
      try self.setSpeaker(on)
    }

    Function("route") { () -> String in
      self.route()
    }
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