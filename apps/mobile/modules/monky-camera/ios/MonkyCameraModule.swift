import CoreImage
import ExpoModulesCore
import UIKit

/** The background effects of the phone's camera, drawn on the phone before the video is sent. */
public class MonkyCameraModule: Module {
  /** The name the app gives to the track (`CAMERA_EFFECTS` in index.ts). */
  private static let processorName = "monkyCameraEffects"

  // The type is written out because the closure reads `processor`: inferring it would be circular.
  private lazy var processor: CameraEffectProcessor = CameraEffectProcessor(CameraEffects(CameraEffectOptions(), image: nil)) {
    [weak self] failed, code in
    // What failed with older choices no longer matters.
    guard let self = self, failed === self.processor.effects else { return }
    self.sendEvent("onFailure", ["code": code])
  }
  /** The picture in use and where it came from: moving a slider does not decode it again. */
  private var picture: (url: URL, image: CIImage)?

  public func definition() -> ModuleDefinition {
    Name("MonkyCamera")

    Events("onFailure")

    OnCreate {
      MonkyCameraRegistry.addProcessor(self.processor, forName: Self.processorName)
    }

    // Rejects, and changes nothing, when the picture these choices need is missing or unreadable.
    AsyncFunction("setEffects") { (options: CameraEffectOptions, image: URL?) in
      let ready = try options.needsImage ? self.load(image) : nil
      self.processor.effects = CameraEffects(options, image: ready?.image)
      self.picture = ready
    }.runOnQueue(Self.queue)
  }

  /** One change at a time, in the order they were made. */
  private static let queue = DispatchQueue(label: "monky.camera.settings", qos: .userInitiated)

  private func load(_ url: URL?) throws -> (url: URL, image: CIImage) {
    guard let url = url else {
      throw Exception(name: "ImageMissing", description: "No background picture was chosen", code: "imageMissing")
    }
    if let picture = picture, picture.url == url { return picture }
    guard let data = try? Data(contentsOf: url) else {
      throw Exception(name: "ImageMissing", description: "The background picture is gone", code: "imageMissing")
    }
    guard let image = UIImage(data: data)?.cgImage else {
      throw Exception(name: "ImageDecode", description: "The background picture could not be read", code: "imageDecode")
    }
    return (url, CameraEffectRenderer.picture(image))
  }
}
