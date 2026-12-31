package expo.modules.monkycamera

import android.os.Handler
import android.os.HandlerThread
import android.util.Log
import com.google.mlkit.vision.common.InputImage
import com.google.mlkit.vision.segmentation.Segmentation
import com.google.mlkit.vision.segmentation.Segmenter
import com.google.mlkit.vision.segmentation.selfie.SelfieSegmenterOptions
import com.oney.WebRTCModule.videoEffects.VideoFrameProcessor
import org.webrtc.JavaI420Buffer
import org.webrtc.SurfaceTextureHelper
import org.webrtc.VideoFrame
import java.nio.ByteBuffer
import java.util.concurrent.Executor
import java.util.concurrent.atomic.AtomicBoolean

/**
 * The effects of one open camera. The capture thread never waits: it hands over a frame when the previous one is
 * done and sends the last finished one. Until the first is ready, and after any failure, it sends black: the raw
 * camera, which the person asked to hide, never goes out.
 */
internal class CameraEffectProcessor(
  private val effects: () -> CameraEffects,
  private val onFailure: (CameraEffects, String) -> Unit
) : VideoFrameProcessor {
  private val thread = HandlerThread("MonkyCameraEffects").apply { start() }
  private val handler = Handler(thread.looper)
  private val executor = Executor { handler.post(it) }
  private val busy = AtomicBoolean(false)
  @Volatile private var closed = false
  private val latestLock = Any()
  private var latest: VideoFrame.Buffer? = null

  // Only on the capture thread.
  private var black: JavaI420Buffer? = null

  // Only on the effects thread.
  private var renderer: CameraEffectRenderer? = null
  private var segmenter: Segmenter? = null
  /** The choices that failed: nothing is drawn with them again. */
  private var failed: CameraEffects? = null

  override fun process(frame: VideoFrame, textureHelper: SurfaceTextureHelper): VideoFrame {
    if (busy.compareAndSet(false, true)) {
      frame.retain()
      handler.post { render(frame) }
    }
    val buffer = synchronized(latestLock) { latest?.also { it.retain() } } ?: blackFrame(frame)
    return VideoFrame(buffer, 0, frame.timestampNs)
  }

  override fun release() {
    closed = true
    black?.release()
    black = null
    handler.post {
      publish(null)
      segmenter?.close()
      val renderer = renderer
      if (renderer == null) thread.quitSafely() else renderer.close { thread.quitSafely() }
    }
  }

  private fun render(frame: VideoFrame) {
    val current = effects()
    if (closed || failed === current) {
      frame.release()
      busy.set(false)
      return
    }
    attempt(current, "processing") {
      val gl = try {
        (renderer ?: CameraEffectRenderer(handler).also { renderer = it }).also { it.capture(frame, current.limitQuality) }
      } finally {
        frame.release()
      }
      if (current.segments) segment(gl, current) else finish(gl, current)
    }
  }

  private fun segment(gl: CameraEffectRenderer, current: CameraEffects) {
    val input = InputImage.fromBitmap(gl.segmentationInput(), 0)
    attempt(current, "model") {
      val model = segmenter ?: Segmentation.getClient(
        SelfieSegmenterOptions.Builder().setDetectorMode(SelfieSegmenterOptions.STREAM_MODE).build()
      ).also { segmenter = it }
      model.process(input).addOnCompleteListener(executor) { task ->
        when {
          closed -> Unit
          !task.isSuccessful -> fail(current, "model", task.exception)
          else -> attempt(current, "processing") {
            val mask = task.result
            gl.setMask(mask.buffer, mask.width, mask.height, current)
            finish(gl, current)
          }
        }
      }
    }
  }

  private fun finish(gl: CameraEffectRenderer, current: CameraEffects) {
    gl.compose(current)?.let(::publish)
    busy.set(false)
  }

  private fun publish(buffer: VideoFrame.Buffer?) {
    synchronized(latestLock) {
      latest?.release()
      latest = buffer
    }
  }

  /** Any failure at all, even a missing native library, ends in black instead of the raw camera. */
  private fun attempt(current: CameraEffects, code: String, work: () -> Unit) {
    try {
      work()
    } catch (error: Throwable) {
      fail(current, code, error)
    }
  }

  private fun fail(current: CameraEffects, code: String, error: Throwable?) {
    Log.e("MonkyCamera", "The camera effect failed ($code)", error)
    failed = current
    publish(null)
    busy.set(false)
    onFailure(current, code)
  }

  private fun blackFrame(frame: VideoFrame): VideoFrame.Buffer {
    val width = frame.rotatedWidth
    val height = frame.rotatedHeight
    val buffer = black?.takeIf { it.width == width && it.height == height }
      ?: JavaI420Buffer.allocate(width, height).also {
        fill(it.dataY, 16)
        fill(it.dataU, 128)
        fill(it.dataV, 128)
        black?.release()
        black = it
      }
    buffer.retain()
    return buffer
  }

  private fun fill(plane: ByteBuffer, value: Int) {
    plane.put(ByteArray(plane.remaining()) { value.toByte() })
  }
}
