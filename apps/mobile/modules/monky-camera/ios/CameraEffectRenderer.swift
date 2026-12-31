import CoreImage
import CoreImage.CIFilterBuiltins
import CoreVideo
import Vision

enum CameraEffectFailure: Error {
  /** No person mask. */
  case model
  /** The frame could not be read or drawn. */
  case processing
}

/** Draws one camera frame with its effect, with the desktop's formulas. Everything here runs on a single queue. */
final class CameraEffectRenderer {
  /** "Limit to 720p" (`CAMERA_EFFECT_LIMITS`), in either orientation. */
  private static let maxLongSide = 1280.0
  private static let maxShortSide = 720.0
  /** Enough to tell people apart. */
  private static let trackedShortSide = 256.0
  /** Where the edge's smoothstep reaches 40%: from there on a cell is part of a person. */
  private static let personPoint = 0.433
  private static let maxBuffers = 6

  /** Colors stay as the camera gives them: the key color and its tolerances are compared with the raw values. */
  private static let rawColors: [CIImageOption: Any] = [.colorSpace: NSNull()]
  private let context = CIContext(options: [
    .workingColorSpace: NSNull(), .workingFormat: CIFormat.RGBAh, .cacheIntermediates: false,
  ])
  private var segmentation = CameraEffectRenderer.segmentationRequest()
  private var sequence = VNSequenceRequestHandler()
  private var prominentPerson = ProminentPerson()
  private var pool: CVPixelBufferPool?
  private var poolSize = CGSize.zero
  private var poolFormat: OSType = 0

  static func picture(_ image: CGImage) -> CIImage { CIImage(cgImage: image, options: rawColors) }

  /** A camera that opens again starts from scratch, without the previous one's people. */
  func reset() {
    segmentation = Self.segmentationRequest()
    sequence = VNSequenceRequestHandler()
    prominentPerson.reset()
  }

  /** Nil when every buffer it may use is still being sent. */
  func render(
    _ source: CVPixelBuffer, crop: CGRect, orientation: CGImagePropertyOrientation, effects: CameraEffects
  ) throws -> CVPixelBuffer? {
    let camera = upright(source, crop: crop, orientation: orientation, effects: effects)
    guard let output = try nextBuffer(size: camera.extent.size, like: source) else { return nil }
    let image = try compose(camera, effects)
    context.render(image, to: output, bounds: camera.extent, colorSpace: nil)
    return output
  }

  private func compose(_ camera: CIImage, _ effects: CameraEffects) throws -> CIImage {
    let bounds = camera.extent
    if let cube = effects.chromaCube {
      let filter = CIFilter.colorCube()
      filter.inputImage = camera
      filter.cubeDimension = Float(CameraEffects.cubeSize)
      filter.cubeData = cube
      return try result(filter).composited(over: background(effects, bounds)).cropped(to: bounds)
    }
    guard effects.segments else { return camera }
    let person = try personMask(camera, effects)
    let filter = CIFilter.blendWithRedMask()
    filter.inputImage = camera
    filter.backgroundImage = effects.blur ? try blurred(camera, person, effects) : background(effects, bounds)
    filter.maskImage = person
    return try result(filter).cropped(to: bounds)
  }

  /** The camera standing up, in the size that is sent, with its corner at zero. */
  private func upright(
    _ source: CVPixelBuffer, crop: CGRect, orientation: CGImagePropertyOrientation, effects: CameraEffects
  ) -> CIImage {
    // The crop counts from the top; Core Image counts from the bottom.
    let height = CGFloat(CVPixelBufferGetHeight(source))
    var image = CIImage(cvPixelBuffer: source, options: Self.rawColors)
      .cropped(to: CGRect(x: crop.minX, y: height - crop.maxY, width: crop.width, height: crop.height))
      .oriented(orientation)
    if effects.mirror { image = image.oriented(.upMirrored) }
    let size = image.extent.size
    let long = max(size.width, size.height)
    let short = min(size.width, size.height)
    let scale = effects.limitQuality ? min(1, Self.maxLongSide / long, Self.maxShortSide / short) : 1
    let width = max(2, (size.width * scale / 2).rounded(.down) * 2)
    let finalHeight = max(2, (size.height * scale / 2).rounded(.down) * 2)
    return image
      .transformed(by: CGAffineTransform(translationX: -image.extent.minX, y: -image.extent.minY))
      .clampedToExtent()
      .transformed(by: CGAffineTransform(scaleX: width / size.width, y: finalHeight / size.height))
      .cropped(to: CGRect(x: 0, y: 0, width: width, height: finalHeight))
  }

  /** How much of the person each point shows, in the red channel. */
  private func personMask(_ camera: CIImage, _ effects: CameraEffects) throws -> CIImage {
    do {
      try sequence.perform([segmentation], on: camera)
    } catch {
      throw CameraEffectFailure.model
    }
    guard let mask = segmentation.results?.first?.pixelBuffer else { throw CameraEffectFailure.model }
    var confidence = CIImage(cvPixelBuffer: mask, options: Self.rawColors)
    if effects.mainPersonOnly {
      confidence = mainPerson(confidence, effects)
    } else {
      prominentPerson.reset()
    }
    // smoothstep(personLow, personHigh, confidence): the straight part, its limits and then the curve.
    let range = effects.personHigh - effects.personLow
    let line = CIFilter.colorMatrix()
    line.inputImage = confidence
    line.rVector = CIVector(x: 1 / range, y: 0, z: 0, w: 0)
    line.gVector = CIVector(x: 0, y: 0, z: 0, w: 0)
    line.bVector = CIVector(x: 0, y: 0, z: 0, w: 0)
    line.aVector = CIVector(x: 0, y: 0, z: 0, w: 0)
    line.biasVector = CIVector(x: -effects.personLow / range, y: 0, z: 0, w: 1)
    let limits = CIFilter.colorClamp()
    limits.inputImage = try result(line)
    let curve = CIFilter.colorPolynomial()
    curve.inputImage = try result(limits)
    curve.redCoefficients = CIVector(x: 0, y: 0, z: 3, w: -2)
    let person = try result(curve)
    let size = person.extent.size
    return person
      .clampedToExtent()
      .transformed(by: CGAffineTransform(scaleX: camera.extent.width / size.width, y: camera.extent.height / size.height))
      .cropped(to: camera.extent)
  }

  private func mainPerson(_ confidence: CIImage, _ effects: CameraEffects) -> CIImage {
    let size = confidence.extent.size
    let scale = min(1, Self.trackedShortSide / min(size.width, size.height))
    // Rows have to be a multiple of four bytes.
    let width = max(4, Int(size.width * scale / 4) * 4)
    let height = max(2, Int(size.height * scale))
    let bounds = CGRect(x: 0, y: 0, width: width, height: height)
    let small = confidence.transformed(
      by: CGAffineTransform(scaleX: CGFloat(width) / size.width, y: CGFloat(height) / size.height)
    )
    var cells = [UInt8](repeating: 0, count: width * height)
    cells.withUnsafeMutableBytes { bytes in
      guard let address = bytes.baseAddress else { return }
      context.render(small, toBitmap: address, rowBytes: width, bounds: bounds, format: .R8, colorSpace: nil)
    }
    let person = effects.personLow + (effects.personHigh - effects.personLow) * Self.personPoint
    prominentPerson.keep(in: &cells, width: width, height: height, person: person)
    return CIImage(bitmapData: Data(cells), bytesPerRow: width, size: bounds.size, format: .R8, colorSpace: nil)
  }

  /** The person is left out before blurring, so no enlarged silhouette of them stains the background. */
  private func blurred(_ camera: CIImage, _ person: CIImage, _ effects: CameraEffects) throws -> CIImage {
    let bounds = camera.extent
    let withoutPerson = CIFilter.blendWithRedMask()
    withoutPerson.inputImage = CIImage(color: .clear).cropped(to: bounds)
    withoutPerson.backgroundImage = camera
    withoutPerson.maskImage = person
    let sigma = effects.blurRadius * min(bounds.width, bounds.height) / Self.maxShortSide
    return try result(withoutPerson)
      .clampedToExtent()
      .applyingGaussianBlur(sigma: sigma)
      .cropped(to: bounds)
      .unpremultiplyingAlpha()
      .settingAlphaOne(in: bounds)
  }

  /** The color, with the picture over it. The same placement as `backgroundImageRect` of client-core. */
  private func background(_ effects: CameraEffects, _ bounds: CGRect) -> CIImage {
    let color = CIImage(color: effects.backgroundColor).cropped(to: bounds)
    guard let picture = effects.image else { return color }
    let size = picture.extent.size
    let scale = max(bounds.width / size.width, bounds.height / size.height) * effects.zoom
    let left = (bounds.width - size.width * scale) * effects.positionX
    let bottom = (bounds.height - size.height * scale) * (1 - effects.positionY)
    return picture
      .transformed(by: CGAffineTransform(scaleX: scale, y: scale))
      .transformed(by: CGAffineTransform(translationX: left, y: bottom))
      .composited(over: color)
      .cropped(to: bounds)
  }

  private func result(_ filter: CIFilter) throws -> CIImage {
    guard let image = filter.outputImage else { throw CameraEffectFailure.processing }
    return image
  }

  /** The camera's own pixel format, so webrtc encodes and shows it as it does the camera. */
  private func nextBuffer(size: CGSize, like source: CVPixelBuffer) throws -> CVPixelBuffer? {
    let format = CVPixelBufferGetPixelFormatType(source)
    if pool == nil || poolSize != size || poolFormat != format {
      let attributes: [CFString: Any] = [
        kCVPixelBufferPixelFormatTypeKey: format,
        kCVPixelBufferWidthKey: Int(size.width),
        kCVPixelBufferHeightKey: Int(size.height),
        kCVPixelBufferIOSurfacePropertiesKey: [CFString: Any](),
        kCVPixelBufferMetalCompatibilityKey: true,
      ]
      var created: CVPixelBufferPool?
      CVPixelBufferPoolCreate(kCFAllocatorDefault, nil, attributes as CFDictionary, &created)
      guard created != nil else { throw CameraEffectFailure.processing }
      pool = created
      poolSize = size
      poolFormat = format
    }
    guard let pool = pool else { throw CameraEffectFailure.processing }
    var buffer: CVPixelBuffer?
    let limit = [kCVPixelBufferPoolAllocationThresholdKey: Self.maxBuffers] as CFDictionary
    let status = CVPixelBufferPoolCreatePixelBufferWithAuxAttributes(kCFAllocatorDefault, pool, limit, &buffer)
    if status == kCVReturnWouldExceedAllocationThreshold { return nil }
    guard status == kCVReturnSuccess, let output = buffer else { throw CameraEffectFailure.processing }
    // How the camera turns colors into luma and chroma.
    CVBufferPropagateAttachments(source, output)
    return output
  }

  private static func segmentationRequest() -> VNGeneratePersonSegmentationRequest {
    let request = VNGeneratePersonSegmentationRequest()
    request.qualityLevel = .balanced
    request.outputPixelFormat = kCVPixelFormatType_OneComponent8
    return request
  }
}
