package expo.modules.monkysound

import kotlin.math.abs
import kotlin.math.log10
import kotlin.math.max
import kotlin.math.min
import kotlin.math.pow
import kotlin.math.roundToInt
import kotlin.math.sqrt
import kotlin.math.tan

/** Takes the frames that come out of the limiter; a fun interface so floats are not boxed. */
fun interface FrameSink {
  fun frame(left: Float, right: Float)
}

/**
 * The desktop's soundboard limiter (apps/client/src/renderer/audio/soundboardLimiter.worklet.js),
 * step for step: BS.1770 K-weighted energy in 50 ms blocks, two blocks of look-ahead and a -1 dBFS
 * peak ceiling. The worklet plays while it limits; here the whole clip goes through before it
 * plays, so the look-ahead delay is taken out and the clip keeps its timing.
 *
 * `apps/mobile/test/soundboardLimiter.test.cjs` checks the worklet against `limiter-parity.json`,
 * and `SoundboardLimiterTest` checks this class against the same file: a change to one fails
 * until the other follows.
 */
class SoundboardLimiter(sampleRate: Int, level: Int) {
  private class Biquad(
    private val b0: Double,
    private val b1: Double,
    private val b2: Double,
    private val a1: Double,
    private val a2: Double,
  ) {
    private var s1 = 0.0
    private var s2 = 0.0

    fun process(value: Double): Double {
      val output = b0 * value + s1
      s1 = b1 * value - a1 * output + s2
      s2 = b2 * value - a2 * output
      return output
    }
  }

  // K weighting is used only by the detector, not on the audible signal.
  private class KWeighting(sampleRate: Int) {
    private val shelf: Biquad
    private val highPass: Biquad

    init {
      val shelfK = tan(Math.PI * 1681.974450955533 / sampleRate)
      val shelfQ = 0.7071752369554196
      val highGain = 10.0.pow(3.999843853973347 / 20)
      val middleGain = highGain.pow(0.4996667741545416)
      val shelfA0 = 1 + shelfK / shelfQ + shelfK * shelfK
      shelf = Biquad(
        (highGain + middleGain * shelfK / shelfQ + shelfK * shelfK) / shelfA0,
        2 * (shelfK * shelfK - highGain) / shelfA0,
        (highGain - middleGain * shelfK / shelfQ + shelfK * shelfK) / shelfA0,
        2 * (shelfK * shelfK - 1) / shelfA0,
        (1 - shelfK / shelfQ + shelfK * shelfK) / shelfA0,
      )
      val highPassK = tan(Math.PI * 38.13547087602444 / sampleRate)
      val highPassQ = 0.5003270373238773
      val highPassA0 = 1 + highPassK / highPassQ + highPassK * highPassK
      highPass = Biquad(
        1.0, -2.0, 1.0,
        2 * (highPassK * highPassK - 1) / highPassA0,
        (1 - highPassK / highPassQ + highPassK * highPassK) / highPassA0,
      )
    }

    fun process(value: Double): Double = highPass.process(shelf.process(value))
  }

  val blockSize = max(1, (sampleRate * 0.05).roundToInt())
  val blockSeconds = blockSize.toDouble() / sampleRate
  private val lookAhead = 2 * blockSize
  private val fadeFrames = max(1, (sampleRate * 0.005).roundToInt())
  private val samples = arrayOf(FloatArray(3 * blockSize), FloatArray(3 * blockSize))
  private val energy = DoubleArray(3)
  private val peaks = DoubleArray(3)
  private val filters = arrayOf(KWeighting(sampleRate), KWeighting(sampleRate))
  private val peakCeiling = 10.0.pow(-1.0 / 20)

  // Levels 1..10 map to -33..-6 in K-weighted energy (6 is -18).
  private val ceilingPower = 10.0.pow((-36 + 3 * level.coerceIn(1, 10) + 0.691) / 10)
  private var writeBlock = 0
  private var position = 0
  private var blockEnergy = 0.0
  private var blockPeak = 0.0
  private var previousGain = 1.0
  private var readBlock = 1
  private var currentGain = 1.0
  private var nextGain = 1.0
  private var delayed = 0
  private var received = 0L
  private var flushing = false
  private val frame = FloatArray(2)

  /** How loud each block of the clip was before the limit, from 0 to 10, in play order. */
  val intensities = ArrayList<Double>()

  private fun blockGain(block: Int): Double = minOf(
    1.0,
    if (energy[block] > ceilingPower) sqrt(ceilingPower / energy[block]) else 1.0,
    if (peaks[block] > peakCeiling) peakCeiling / peaks[block] else 1.0,
  )

  /**
   * Takes one frame of the clip (a mono clip passes the same sample twice, as the desktop's
   * stereo graph hears it) and gives `output` each frame that comes out, in order.
   */
  fun process(left: Float, right: Float, output: FrameSink) {
    if (!flushing) received++
    val write = writeBlock * blockSize + position
    for (channel in 0..1) {
      var value = if (channel == 0) left else right
      if (!value.isFinite()) value = 0f
      samples[channel][write] = value
      blockPeak = max(blockPeak, abs(value.toDouble()))
      val weighted = filters[channel].process(value.toDouble())
      blockEnergy += weighted * weighted
    }
    val read = readBlock * blockSize + position
    val rise = min(1.0, position.toDouble() / fadeFrames)
    val fall = min(1.0, (blockSize - 1 - position).toDouble() / fadeFrames)
    val gain = minOf(
      currentGain,
      previousGain + (currentGain - previousGain) * rise,
      nextGain + (currentGain - nextGain) * fall,
    )
    frame[0] = (samples[0][read] * gain).toFloat()
    frame[1] = (samples[1][read] * gain).toFloat()
    if (++position == blockSize) {
      energy[writeBlock] = blockEnergy / blockSize
      peaks[writeBlock] = blockPeak
      // Blocks of the clip only, not the silence that lets the look-ahead out.
      if (intensities.size.toLong() * blockSize < received) {
        val power = energy[writeBlock]
        intensities.add(if (power > 0) max(0.0, (-0.691 + 10 * log10(power) + 36) / 3) else 0.0)
      }
      blockEnergy = 0.0
      blockPeak = 0.0
      position = 0
      previousGain = currentGain
      writeBlock = (writeBlock + 1) % 3
      readBlock = (writeBlock + 1) % 3
      currentGain = blockGain(readBlock)
      nextGain = blockGain((writeBlock + 2) % 3)
    }
    if (delayed < lookAhead) delayed++ else output.frame(frame[0], frame[1])
  }

  /** Lets out the last frames still held for the look-ahead. */
  fun finish(output: FrameSink) {
    flushing = true
    repeat(lookAhead) { process(0f, 0f, output) }
  }
}
