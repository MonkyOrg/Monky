import Foundation

/**
 * The desktop's soundboard limiter (apps/client/src/renderer/audio/soundboardLimiter.worklet.js),
 * step for step, as the Android one (SoundboardLimiter.kt): BS.1770 K-weighted energy in 50 ms
 * blocks, two blocks of look-ahead and a -1 dBFS peak ceiling. The whole clip goes through
 * before it plays, so the look-ahead delay is taken out and the clip keeps its timing.
 */
final class SoundboardLimiter {
  private struct Biquad {
    let b0: Double
    let b1: Double
    let b2: Double
    let a1: Double
    let a2: Double
    var s1 = 0.0
    var s2 = 0.0

    init(_ b0: Double, _ b1: Double, _ b2: Double, _ a1: Double, _ a2: Double) {
      self.b0 = b0
      self.b1 = b1
      self.b2 = b2
      self.a1 = a1
      self.a2 = a2
    }

    mutating func process(_ value: Double) -> Double {
      let output = b0 * value + s1
      s1 = b1 * value - a1 * output + s2
      s2 = b2 * value - a2 * output
      return output
    }
  }

  // K weighting is used only by the detector, not on the audible signal.
  private struct KWeighting {
    var shelf: Biquad
    var highPass: Biquad

    init(sampleRate: Double) {
      let shelfK = tan(Double.pi * 1681.974450955533 / sampleRate)
      let shelfQ = 0.7071752369554196
      let highGain = pow(10.0, 3.999843853973347 / 20)
      let middleGain = pow(highGain, 0.4996667741545416)
      let shelfA0 = 1 + shelfK / shelfQ + shelfK * shelfK
      shelf = Biquad(
        (highGain + middleGain * shelfK / shelfQ + shelfK * shelfK) / shelfA0,
        2 * (shelfK * shelfK - highGain) / shelfA0,
        (highGain - middleGain * shelfK / shelfQ + shelfK * shelfK) / shelfA0,
        2 * (shelfK * shelfK - 1) / shelfA0,
        (1 - shelfK / shelfQ + shelfK * shelfK) / shelfA0
      )
      let highPassK = tan(Double.pi * 38.13547087602444 / sampleRate)
      let highPassQ = 0.5003270373238773
      let highPassA0 = 1 + highPassK / highPassQ + highPassK * highPassK
      highPass = Biquad(
        1, -2, 1,
        2 * (highPassK * highPassK - 1) / highPassA0,
        (1 - highPassK / highPassQ + highPassK * highPassK) / highPassA0
      )
    }

    mutating func process(_ value: Double) -> Double {
      highPass.process(shelf.process(value))
    }
  }

  let blockSeconds: Double
  /// How loud each block of the clip was before the limit, from 0 to 10, in play order.
  private(set) var intensities: [Double] = []
  private let blockSize: Int
  private let lookAhead: Int
  private let fadeFrames: Int
  private let peakCeiling = pow(10.0, -1.0 / 20)
  private let ceilingPower: Double
  private var left: [Float]
  private var right: [Float]
  private var energy = [Double](repeating: 0, count: 3)
  private var peaks = [Double](repeating: 0, count: 3)
  private var filters: [KWeighting]
  private var writeBlock = 0
  private var position = 0
  private var blockEnergy = 0.0
  private var blockPeak = 0.0
  private var previousGain = 1.0
  private var readBlock = 1
  private var currentGain = 1.0
  private var nextGain = 1.0
  private var delayed = 0
  private var received = 0
  private var flushing = false

  init(sampleRate: Double, level: Int) {
    blockSize = max(1, Int((sampleRate * 0.05).rounded()))
    blockSeconds = Double(blockSize) / sampleRate
    lookAhead = 2 * blockSize
    fadeFrames = max(1, Int((sampleRate * 0.005).rounded()))
    left = [Float](repeating: 0, count: 3 * blockSize)
    right = [Float](repeating: 0, count: 3 * blockSize)
    filters = [KWeighting(sampleRate: sampleRate), KWeighting(sampleRate: sampleRate)]
    // Levels 1..10 map to -33..-6 in K-weighted energy (6 is -18).
    ceilingPower = pow(10.0, (-36 + 3 * Double(min(10, max(1, level))) + 0.691) / 10)
  }

  private func blockGain(_ block: Int) -> Double {
    min(
      1,
      energy[block] > ceilingPower ? (ceilingPower / energy[block]).squareRoot() : 1,
      peaks[block] > peakCeiling ? peakCeiling / peaks[block] : 1
    )
  }

  /// Takes one frame of the clip (a mono clip passes the same sample twice, as the desktop's
  /// stereo graph hears it) and gives `output` each frame that comes out, in order.
  func process(_ inputLeft: Float, _ inputRight: Float, _ output: (Float, Float) throws -> Void) rethrows {
    if !flushing { received += 1 }
    let write = writeBlock * blockSize + position
    let leftValue = inputLeft.isFinite ? inputLeft : 0
    let rightValue = inputRight.isFinite ? inputRight : 0
    left[write] = leftValue
    right[write] = rightValue
    blockPeak = max(blockPeak, Double(abs(leftValue)), Double(abs(rightValue)))
    let leftWeighted = filters[0].process(Double(leftValue))
    blockEnergy += leftWeighted * leftWeighted
    let rightWeighted = filters[1].process(Double(rightValue))
    blockEnergy += rightWeighted * rightWeighted
    let read = readBlock * blockSize + position
    let rise = min(1, Double(position) / Double(fadeFrames))
    let fall = min(1, Double(blockSize - 1 - position) / Double(fadeFrames))
    let gain = min(
      currentGain,
      previousGain + (currentGain - previousGain) * rise,
      nextGain + (currentGain - nextGain) * fall
    )
    let outputLeft = Float(Double(left[read]) * gain)
    let outputRight = Float(Double(right[read]) * gain)
    position += 1
    if position == blockSize {
      energy[writeBlock] = blockEnergy / Double(blockSize)
      peaks[writeBlock] = blockPeak
      // Blocks of the clip only, not the silence that lets the look-ahead out.
      if intensities.count * blockSize < received {
        let power = energy[writeBlock]
        intensities.append(power > 0 ? max(0, (-0.691 + 10 * log10(power) + 36) / 3) : 0)
      }
      blockEnergy = 0
      blockPeak = 0
      position = 0
      previousGain = currentGain
      writeBlock = (writeBlock + 1) % 3
      readBlock = (writeBlock + 1) % 3
      currentGain = blockGain(readBlock)
      nextGain = blockGain((writeBlock + 2) % 3)
    }
    if delayed < lookAhead {
      delayed += 1
    } else {
      try output(outputLeft, outputRight)
    }
  }

  /// Lets out the last frames still held for the look-ahead.
  func finish(_ output: (Float, Float) throws -> Void) rethrows {
    flushing = true
    for _ in 0..<lookAhead {
      try process(0, 0, output)
    }
  }
}
