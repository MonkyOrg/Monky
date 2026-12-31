import CoreImage
import ExpoModulesCore

/** The person's choices as the app keeps them (`CameraEffectSettings` of client-core), already validated there. */
struct CameraEffectOptions: Record {
  @Field var mode: String = "off"
  @Field var backgroundColor: String = "#000000"
  @Field var backgroundSource: String = "color"
  @Field var blurRadius: Double = 16
  @Field var personThreshold: Double = 55
  @Field var edgeSoftness: Double = 10
  @Field var keyColor: String = "#00ff00"
  @Field var keyTolerance: Double = 25
  @Field var keySoftness: Double = 10
  @Field var spillReduction: Double = 50
  @Field var limitQuality: Bool = false
  @Field var mirror: Bool = false
  @Field var personFocus: String = "all"
  @Field var backgroundZoom: Double = 100
  @Field var backgroundPositionX: Double = 50
  @Field var backgroundPositionY: Double = 50

  var needsImage: Bool { mode == "image" || (mode == "chroma" && backgroundSource == "image") }
}

/** One set of choices with its picture ready. A change makes a new one, so each frame is drawn from a single set. */
final class CameraEffects {
  let blur: Bool
  let segments: Bool
  let mainPersonOnly: Bool
  let mirror: Bool
  let limitQuality: Bool
  let backgroundColor: CIColor
  let blurRadius: Double
  /** Confidence where the person starts to show and where they are fully opaque. */
  let personLow: Double
  let personHigh: Double
  let zoom: Double
  let positionX: Double
  let positionY: Double
  let image: CIImage?
  /** Every color with its opacity, when the key color is what is replaced. */
  let chromaCube: Data?

  init(_ options: CameraEffectOptions, image: CIImage?) {
    blur = options.mode == "blur"
    segments = blur || options.mode == "color" || options.mode == "image"
    mainPersonOnly = segments && options.personFocus == "main"
    mirror = options.mirror
    limitQuality = options.limitQuality
    let color = CameraEffects.channels(options.backgroundColor)
    backgroundColor = CIColor(red: color.r / 255, green: color.g / 255, blue: color.b / 255)
    blurRadius = options.blurRadius
    personLow = (options.personThreshold - options.edgeSoftness) / 100
    // Equal edges would divide by zero.
    personHigh = max((options.personThreshold + options.edgeSoftness) / 100, personLow + 0.004)
    zoom = options.backgroundZoom / 100
    positionX = options.backgroundPositionX / 100
    positionY = options.backgroundPositionY / 100
    self.image = image
    chromaCube = options.mode == "chroma" ? CameraEffects.chromaCube(options) : nil
  }

  static let cubeSize = 64

  private typealias Channels = (r: Double, g: Double, b: Double)

  private static func channels(_ hex: String) -> Channels {
    let value = UInt32(hex.dropFirst(), radix: 16) ?? 0
    return (Double((value >> 16) & 0xff), Double((value >> 8) & 0xff), Double(value & 0xff))
  }

  private static func smoothstep(_ low: Double, _ high: Double, _ value: Double) -> Double {
    let position = min(1, max(0, (value - low) / (high - low)))
    return position * position * (3 - 2 * position)
  }

  /** The desktop's chroma key formula (`CameraGpuCompositor`) for each color, in the layout of `CIColorCube`. */
  private static func chromaCube(_ options: CameraEffectOptions) -> Data {
    let key = channels(options.keyColor)
    let low = options.keyTolerance / 100
    let high = low + options.keySoftness / 100
    let spill = options.spillReduction / 100
    let neutral = max(key.r, key.g, key.b) - min(key.r, key.g, key.b) < 16
    let keySum = key.r + key.g + key.b
    let last = Double(cubeSize - 1)
    var cube: [Float] = []
    cube.reserveCapacity(cubeSize * cubeSize * cubeSize * 4)
    for blue in 0..<cubeSize {
      for green in 0..<cubeSize {
        for red in 0..<cubeSize {
          let r = Double(red) * 255 / last
          let b = Double(blue) * 255 / last
          var g = Double(green) * 255 / last
          var alpha = 1.0
          let largest = max(r, g, b)
          if neutral || (largest >= 8 && largest - min(r, g, b) >= 12) {
            let distance: Double
            if neutral {
              distance = max(abs(r - key.r), abs(g - key.g), abs(b - key.b)) / 255
            } else {
              let sum = r + g + b
              let dr = r / sum - key.r / keySum
              let dg = g / sum - key.g / keySum
              let db = b / sum - key.b / keySum
              distance = ((dr * dr + dg * dg + db * db) / 2).squareRoot()
            }
            alpha = smoothstep(low, high, distance)
            if !neutral && key.g > max(key.r, key.b) && g > max(r, b) {
              g -= (g - max(r, b)) * spill * (1 - smoothstep(low, high + 0.2, distance))
            }
          }
          // The filter expects premultiplied colors.
          cube.append(Float(r / 255 * alpha))
          cube.append(Float(g / 255 * alpha))
          cube.append(Float(b / 255 * alpha))
          cube.append(Float(alpha))
        }
      }
    }
    return cube.withUnsafeBufferPointer { Data(buffer: $0) }
  }
}
