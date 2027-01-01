import CoreVideo
import Foundation
import ImageIO
import WebRTC

/**
 * The effects of the open camera. The capture queue never waits: it hands over a frame when the previous one is
 * done and sends the last finished one. Until the first is ready, and after any failure, it sends black: the raw
 * camera, which the person asked to hide, never goes out.
 *
 * react-native-webrtc keeps one processor for every camera session, so each session starts with nothing to show.
 */
final class CameraEffectProcessor: NSObject {
  /** A camera that stops for this long is another session. */
  private static let sessionGapNs: Int64 = 1_000_000_000

  private let queue = DispatchQueue(label: "monky.camera.effects", qos: .userInitiated)
  private let onFailure: (CameraEffects, String) -> Void

  // Guarded by `lock`.
  private let lock = NSLock()
  private var current: CameraEffects
  private var busy = false
  private var latest: CVPixelBuffer?
  /** The choices that failed: nothing is drawn with them again. */
  private var failed: CameraEffects?
  private var session = 0
  private weak var capturer: RTCVideoCapturer?
  private var lastFrameNs: Int64 = 0

  // Only on the capture queue.
  private var black: CVPixelBuffer?

  // Only on `queue`.
  private lazy var renderer = CameraEffectRenderer()
  private var renderedSession = 0

  init(_ effects: CameraEffects, onFailure: @escaping (CameraEffects, String) -> Void) {
    current = effects
    self.onFailure = onFailure
  }

  var effects: CameraEffects {
    get { lock.withLock { current } }
    set { lock.withLock { current = newValue } }
  }

  @objc(capturer:didCaptureVideoFrame:)
  func process(_ capturer: RTCVideoCapturer, frame: RTCVideoFrame) -> RTCVideoFrame {
    let ready: CVPixelBuffer? = lock.withLock {
      if self.capturer !== capturer || abs(frame.timeStampNs - lastFrameNs) > Self.sessionGapNs {
        self.capturer = capturer
        session += 1
        latest = nil
        failed = nil
      }
      lastFrameNs = frame.timeStampNs
      if !busy && failed !== current {
        busy = true
        let effects = current
        let session = self.session
        queue.async { [weak self] in autoreleasepool { self?.render(frame, effects, session) } }
      }
      return latest
    }
    guard let buffer = ready ?? blackFrame(frame) else {
      // Without memory for a black frame, an empty one still hides the camera.
      return RTCVideoFrame(buffer: RTCI420Buffer(width: 2, height: 2), rotation: ._0, timeStampNs: frame.timeStampNs)
    }
    return RTCVideoFrame(buffer: RTCCVPixelBuffer(pixelBuffer: buffer), rotation: ._0, timeStampNs: frame.timeStampNs)
  }

  private func render(_ frame: RTCVideoFrame, _ effects: CameraEffects, _ session: Int) {
    if renderedSession != session {
      renderedSession = session
      renderer.reset()
    }
    do {
      guard let source = frame.buffer as? RTCCVPixelBuffer else { throw CameraEffectFailure.processing }
      let crop = CGRect(
        x: CGFloat(source.cropX), y: CGFloat(source.cropY),
        width: CGFloat(source.cropWidth), height: CGFloat(source.cropHeight)
      )
      let output = try renderer.render(
        source.pixelBuffer, crop: crop, orientation: Self.orientation(frame.rotation), effects: effects
      )
      lock.withLock {
        busy = false
        // A frame of a camera that has closed is not shown by the next one.
        if let output = output, session == self.session { latest = output }
      }
    } catch {
      let code = (error as? CameraEffectFailure) == .model ? "model" : "processing"
      let concerns = lock.withLock { () -> Bool in
        busy = false
        guard session == self.session else { return false }
        failed = effects
        latest = nil
        return effects === current
      }
      NSLog("[MonkyCamera] The camera effect failed (%@): %@", code, String(describing: error))
      if concerns { onFailure(effects, code) }
    }
  }

  /** `rotation` is the clockwise turn that makes the picture stand up. */
  private static func orientation(_ rotation: RTCVideoRotation) -> CGImagePropertyOrientation {
    switch rotation {
    case ._90: return .right
    case ._180: return .down
    case ._270: return .left
    default: return .up
    }
  }

  private func blackFrame(_ frame: RTCVideoFrame) -> CVPixelBuffer? {
    let sideways = frame.rotation == ._90 || frame.rotation == ._270
    let width = Int(sideways ? frame.height : frame.width)
    let height = Int(sideways ? frame.width : frame.height)
    if let black = black, CVPixelBufferGetWidth(black) == width, CVPixelBufferGetHeight(black) == height { return black }
    var created: CVPixelBuffer?
    let attributes: [CFString: Any] = [
      kCVPixelBufferIOSurfacePropertiesKey: [CFString: Any](), kCVPixelBufferMetalCompatibilityKey: true,
    ]
    CVPixelBufferCreate(
      kCFAllocatorDefault, width, height, kCVPixelFormatType_420YpCbCr8BiPlanarFullRange, attributes as CFDictionary, &created
    )
    guard let buffer = created else { return nil }
    CVPixelBufferLockBaseAddress(buffer, [])
    defer { CVPixelBufferUnlockBaseAddress(buffer, []) }
    for (plane, value) in [(0, Int32(0)), (1, Int32(128))] {
      guard let address = CVPixelBufferGetBaseAddressOfPlane(buffer, plane) else { return nil }
      memset(address, value, CVPixelBufferGetBytesPerRowOfPlane(buffer, plane) * CVPixelBufferGetHeightOfPlane(buffer, plane))
    }
    black = buffer
    return buffer
  }
}
