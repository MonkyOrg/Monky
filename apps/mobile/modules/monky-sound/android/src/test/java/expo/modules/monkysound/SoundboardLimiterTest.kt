package expo.modules.monkysound

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.roundToInt
import kotlin.math.sin

/**
 * Holds the phone's limiter to the desktop's: `limiter-parity.txt` is the desktop worklet's
 * output on these clips, written by apps/mobile/test/soundboardLimiter.test.cjs.
 */
class SoundboardLimiterTest {
  private class Case(val sampleRate: Int, val level: Int, val channels: Int, val seconds: Double, val stride: Int, val shape: String) {
    val values = HashMap<String, List<Double>>()
  }

  private fun reference(): List<Case> {
    val text = requireNotNull(javaClass.classLoader?.getResource("limiter-parity.txt")) { "limiter-parity.txt is missing" }.readText()
    val cases = ArrayList<Case>()
    for (line in text.lines().filter { it.isNotBlank() }) {
      val parts = line.split(' ')
      if (parts[0] == "case") {
        cases.add(Case(parts[1].toInt(), parts[2].toInt(), parts[3].toInt(), parts[4].toDouble(), parts[5].toInt(), parts[6]))
      } else {
        cases.last().values[parts[0]] = parts.drop(1).map { it.toDouble() }
      }
    }
    return cases
  }

  // The same clips as the desktop's side of the test.
  private fun amplitude(index: Int, rate: Int): Double {
    val time = index.toDouble() / rate
    return when {
      time < 0.3 -> 0.9
      time < 0.5 -> 0.05
      time < 0.6 -> 1.2
      else -> 0.3
    }
  }

  private fun assertClose(expected: List<Double>, actual: List<Double>, message: String) {
    assertEquals("$message: length", expected.size, actual.size)
    expected.forEachIndexed { index, value ->
      assertTrue("$message at $index: ${actual[index]} instead of $value", abs(actual[index] - value) <= 1e-6)
    }
  }

  @Test
  fun limitsLikeTheDesktopWorklet() {
    val cases = reference()
    assertEquals(3, cases.size)
    cases.forEachIndexed { number, case ->
      val limiter = SoundboardLimiter(case.sampleRate, case.level)
      val left = ArrayList<Double>()
      val right = ArrayList<Double>()
      var energy = 0.0
      var peak = 0.0
      var frame = 0
      val sink = FrameSink { l, r ->
        energy += l.toDouble() * l + r.toDouble() * r
        peak = max(peak, max(abs(l.toDouble()), abs(r.toDouble())))
        if (frame % case.stride == 0 && (case.shape != "clicks" || l != 0f || r != 0f)) {
          left.add(l.toDouble())
          right.add(r.toDouble())
        }
        frame++
      }
      val frames = (case.sampleRate * case.seconds).roundToInt()
      for (index in 0 until frames) {
        if (case.shape == "clicks") {
          limiter.process(if (index % 480 == 0) 0.98f else 0f, if (index % 480 == 240) -0.95f else 0f, sink)
          continue
        }
        val l = (amplitude(index, case.sampleRate) * sin(2 * Math.PI * 440 * index / case.sampleRate)).toFloat()
        val r = if (case.channels == 1) l
          else (amplitude(index, case.sampleRate) * 0.6 * sin(2 * Math.PI * 660 * index / case.sampleRate)).toFloat()
        limiter.process(l, r, sink)
      }
      limiter.finish(sink)
      assertEquals("case $number: frames out", frames, frame)
      val expectedEnergy = case.values.getValue("energy")[0]
      assertTrue("case $number: energy $energy instead of $expectedEnergy", abs(energy - expectedEnergy) <= 1e-6 * expectedEnergy)
      assertClose(case.values.getValue("peak"), listOf(peak), "case $number: peak")
      assertClose(case.values.getValue("left"), left, "case $number: left")
      assertClose(case.values.getValue("right"), right, "case $number: right")
      assertClose(case.values.getValue("intensities"), limiter.intensities, "case $number: intensities")
    }
  }
}
