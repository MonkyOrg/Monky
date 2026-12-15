import AVFoundation
import ExpoModulesCore

/// A clip through the limiter: where its blocks are, and how loud each one was before the limit.
struct LimitedClip {
  let blockSeconds: Double
  let intensities: [Double]
}

struct SoundLimitError: LocalizedError {
  let message: String

  init(_ message: String) {
    self.message = message
  }

  var errorDescription: String? { message }
}

/**
 * Soundboard clips on the phone: puts a clip through the desktop's limiter before it plays, as
 * expo-audio cannot change a clip's sound while playing it.
 */
public class MonkySoundModule: Module {
  // Decoding a long clip takes a moment: off Expo's queue, one clip after another.
  private static let queue = DispatchQueue(label: "com.monky.sound.limiter", qos: .userInitiated)

  public func definition() -> ModuleDefinition {
    Name("MonkySound")

    AsyncFunction("limit") { (input: String, output: String, level: Int, promise: Promise) in
      MonkySoundModule.queue.async {
        do {
          let source = try MonkySoundModule.fileURL(input)
          let target = try MonkySoundModule.fileURL(output)
          let clip = try MonkySoundModule.limitClip(input: source, output: target, level: level)
          let result: [String: Any] = ["blockSeconds": clip.blockSeconds, "intensities": clip.intensities]
          promise.resolve(result)
        } catch {
          promise.reject("ERR_SOUND_LIMIT", error.localizedDescription)
        }
      }
    }
  }

  private static func fileURL(_ uri: String) throws -> URL {
    if let url = URL(string: uri), url.isFileURL { return url }
    if uri.hasPrefix("/") { return URL(fileURLWithPath: uri) }
    throw SoundLimitError("Only local files can be limited")
  }

  /// Decodes the clip at `input` (the formats iOS reads: MP3, WAV, M4A, AAC; not OGG or WebM),
  /// puts it through the limiter at `level` and writes the result to `output` as WAV. Throws when
  /// the clip cannot be read; the caller plays it as it is then.
  private static func limitClip(input: URL, output: URL, level: Int) throws -> LimitedClip {
    do {
      return try render(input: input, output: output, level: level)
    } catch {
      try? FileManager.default.removeItem(at: output)
      throw error
    }
  }

  private static func render(input: URL, output: URL, level: Int) throws -> LimitedClip {
    let source = try AVAudioFile(forReading: input, commonFormat: .pcmFormatFloat32, interleaved: false)
    let format = source.processingFormat
    let channels = Int(format.channelCount)
    guard channels > 0, format.sampleRate > 0 else { throw SoundLimitError("The clip has no sound") }
    // More than two channels keep the first two, the front left and right.
    let outputChannels = min(channels, 2)
    let settings: [String: Any] = [
      AVFormatIDKey: kAudioFormatLinearPCM,
      AVSampleRateKey: format.sampleRate,
      AVNumberOfChannelsKey: outputChannels,
      AVLinearPCMBitDepthKey: 16,
      AVLinearPCMIsFloatKey: false,
      AVLinearPCMIsBigEndianKey: false,
      AVLinearPCMIsNonInterleaved: false,
    ]
    let target = try AVAudioFile(forWriting: output, settings: settings, commonFormat: .pcmFormatFloat32, interleaved: false)
    let capacity: AVAudioFrameCount = 4096
    guard let decoded = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: capacity),
          let limited = AVAudioPCMBuffer(pcmFormat: target.processingFormat, frameCapacity: capacity),
          let sourceData = decoded.floatChannelData,
          let targetData = limited.floatChannelData
    else { throw SoundLimitError("The clip's buffers could not be made") }
    let limiter = SoundboardLimiter(sampleRate: format.sampleRate, level: level)
    var filled = 0
    let emit: (Float, Float) throws -> Void = { left, right in
      targetData[0][filled] = left
      if outputChannels == 2 { targetData[1][filled] = right }
      filled += 1
      if filled == Int(capacity) {
        limited.frameLength = capacity
        try target.write(from: limited)
        filled = 0
      }
    }
    while source.framePosition < source.length {
      try source.read(into: decoded, frameCount: capacity)
      let frames = Int(decoded.frameLength)
      if frames == 0 { break }
      for frame in 0..<frames {
        let left = sourceData[0][frame]
        // A mono clip is heard on both sides, as the desktop's stereo graph hears it.
        let right = channels > 1 ? sourceData[1][frame] : left
        try limiter.process(left, right, emit)
      }
    }
    try limiter.finish(emit)
    if filled > 0 {
      limited.frameLength = AVAudioFrameCount(filled)
      try target.write(from: limited)
    }
    return LimitedClip(blockSeconds: limiter.blockSeconds, intensities: limiter.intensities)
  }
}
