package expo.modules.monkysound

import android.media.AudioFormat
import android.media.MediaCodec
import android.media.MediaExtractor
import android.media.MediaFormat
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.io.RandomAccessFile
import java.nio.ByteBuffer
import java.nio.ByteOrder
import kotlin.math.roundToInt

/** A clip through the limiter: where its blocks are, and how loud each one was before the limit. */
class LimitedClip(val blockSeconds: Double, val intensities: List<Double>)

/** Writes 16-bit PCM WAV as it comes, then fills in the sizes the header needs. */
private class WavWriter(private val file: File, private val sampleRate: Int, private val channels: Int) : FrameSink {
  private val stream = FileOutputStream(file)
  private val chunk = ByteArray(1 shl 16)
  private var filled = 0
  private var dataBytes = 0L

  init {
    stream.write(ByteArray(HEADER_BYTES))
  }

  override fun frame(left: Float, right: Float) {
    sample(left)
    if (channels == 2) sample(right)
  }

  private fun sample(value: Float) {
    if (filled == chunk.size) drain()
    val pcm = (value.coerceIn(-1f, 1f) * Short.MAX_VALUE).roundToInt()
    chunk[filled++] = pcm.toByte()
    chunk[filled++] = (pcm shr 8).toByte()
    dataBytes += 2
  }

  private fun drain() {
    stream.write(chunk, 0, filled)
    filled = 0
  }

  fun close() {
    drain()
    stream.close()
    val header = ByteBuffer.allocate(HEADER_BYTES).order(ByteOrder.LITTLE_ENDIAN)
    header.put("RIFF".toByteArray(Charsets.US_ASCII))
    header.putInt((36 + dataBytes).toInt())
    header.put("WAVEfmt ".toByteArray(Charsets.US_ASCII))
    header.putInt(16)
    header.putShort(1)
    header.putShort(channels.toShort())
    header.putInt(sampleRate)
    header.putInt(sampleRate * channels * 2)
    header.putShort((channels * 2).toShort())
    header.putShort(16)
    header.put("data".toByteArray(Charsets.US_ASCII))
    header.putInt(dataBytes.toInt())
    RandomAccessFile(file, "rw").use { it.write(header.array()) }
  }

  fun abandon() {
    try {
      stream.close()
    } catch (_: IOException) {
    }
  }

  private companion object {
    const val HEADER_BYTES = 44
  }
}

/** The decoder's samples, in its own format, turned into the limiter's frames and written out. */
private class Decoded(private val output: File, private val level: Int) {
  private var limiter: SoundboardLimiter? = null
  private var writer: WavWriter? = null
  private var channels = 0
  private var float = false

  fun format(format: MediaFormat) {
    if (limiter != null) return
    val sampleRate = format.getInteger(MediaFormat.KEY_SAMPLE_RATE)
    channels = format.getInteger(MediaFormat.KEY_CHANNEL_COUNT)
    val encoding = if (format.containsKey(MediaFormat.KEY_PCM_ENCODING)) format.getInteger(MediaFormat.KEY_PCM_ENCODING)
      else AudioFormat.ENCODING_PCM_16BIT
    float = when (encoding) {
      AudioFormat.ENCODING_PCM_16BIT -> false
      AudioFormat.ENCODING_PCM_FLOAT -> true
      else -> throw IOException("Unsupported PCM encoding $encoding")
    }
    if (sampleRate <= 0 || channels <= 0) throw IOException("Invalid audio format $format")
    limiter = SoundboardLimiter(sampleRate, level)
    // More than two channels keep the first two, the front left and right.
    writer = WavWriter(output, sampleRate, minOf(channels, 2))
  }

  fun samples(buffer: ByteBuffer) {
    val limiter = limiter ?: throw IOException("Samples arrived before their format")
    val writer = writer!!
    buffer.order(ByteOrder.LITTLE_ENDIAN)
    val sampleBytes = if (float) 4 else 2
    val frameBytes = sampleBytes * channels
    val base = buffer.position()
    for (frame in 0 until buffer.remaining() / frameBytes) {
      val at = base + frame * frameBytes
      val left = read(buffer, at)
      // A mono clip is heard on both sides, as the desktop's stereo graph hears it.
      val right = if (channels > 1) read(buffer, at + sampleBytes) else left
      limiter.process(left, right, writer)
    }
  }

  private fun read(buffer: ByteBuffer, at: Int): Float = if (float) buffer.getFloat(at) else buffer.getShort(at) / 32768f

  fun finish(): LimitedClip {
    val limiter = limiter ?: throw IOException("The clip has no sound")
    val writer = writer!!
    limiter.finish(writer)
    writer.close()
    return LimitedClip(limiter.blockSeconds, limiter.intensities)
  }

  fun abandon() {
    writer?.abandon()
    output.delete()
  }
}

/**
 * Decodes the clip at `input` with the phone's own decoders (the formats the soundboard takes:
 * MP3, WAV, OGG, M4A, AAC, WebM), puts it through the limiter at `level` and writes the result to
 * `output` as WAV. Throws when the clip cannot be read; the caller plays it as it is then.
 */
fun limitClip(input: File, output: File, level: Int): LimitedClip {
  val extractor = MediaExtractor()
  var codec: MediaCodec? = null
  val decoded = Decoded(output, level)
  try {
    extractor.setDataSource(input.path)
    val track = (0 until extractor.trackCount).firstOrNull {
      extractor.getTrackFormat(it).getString(MediaFormat.KEY_MIME)?.startsWith("audio/") == true
    } ?: throw IOException("The clip has no audio track")
    extractor.selectTrack(track)
    val format = extractor.getTrackFormat(track)
    codec = MediaCodec.createDecoderByType(format.getString(MediaFormat.KEY_MIME)!!)
    codec.configure(format, null, null, 0)
    codec.start()
    val info = MediaCodec.BufferInfo()
    var inputDone = false
    var idle = 0
    while (true) {
      if (!inputDone) {
        val index = codec.dequeueInputBuffer(TIMEOUT_US)
        if (index >= 0) {
          val buffer = codec.getInputBuffer(index)!!
          val size = extractor.readSampleData(buffer, 0)
          if (size < 0) {
            codec.queueInputBuffer(index, 0, 0, 0, MediaCodec.BUFFER_FLAG_END_OF_STREAM)
            inputDone = true
          } else {
            codec.queueInputBuffer(index, 0, size, extractor.sampleTime, 0)
            extractor.advance()
          }
        }
      }
      val index = codec.dequeueOutputBuffer(info, TIMEOUT_US)
      if (index >= 0) {
        idle = 0
        if (info.size > 0) {
          decoded.format(codec.getOutputFormat(index))
          val buffer = codec.getOutputBuffer(index)!!
          buffer.position(info.offset)
          buffer.limit(info.offset + info.size)
          decoded.samples(buffer)
        }
        codec.releaseOutputBuffer(index, false)
        if (info.flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM != 0) break
      } else if (inputDone && ++idle > MAX_IDLE) {
        throw IOException("The decoder stopped before the end of the clip")
      }
    }
    return decoded.finish()
  } catch (error: Throwable) {
    decoded.abandon()
    throw error
  } finally {
    try {
      codec?.stop()
    } catch (_: IllegalStateException) {
    }
    codec?.release()
    extractor.release()
  }
}

private const val TIMEOUT_US = 10_000L

// About five seconds without output once the whole clip went in.
private const val MAX_IDLE = 500
