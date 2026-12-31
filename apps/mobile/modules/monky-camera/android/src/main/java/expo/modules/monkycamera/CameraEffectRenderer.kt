package expo.modules.monkycamera

import android.graphics.Bitmap
import android.graphics.Matrix
import android.opengl.GLES20
import android.opengl.GLUtils
import android.os.Handler
import com.oney.WebRTCModule.EglUtils
import org.webrtc.EglBase
import org.webrtc.GlRectDrawer
import org.webrtc.GlShader
import org.webrtc.GlTextureFrameBuffer
import org.webrtc.GlUtil
import org.webrtc.TextureBufferImpl
import org.webrtc.VideoFrame
import org.webrtc.VideoFrameDrawer
import org.webrtc.YuvConverter
import java.nio.ByteBuffer
import kotlin.math.floor
import kotlin.math.max
import kotlin.math.min

/**
 * Draws one camera frame with its effect on the GPU. Everything here runs on `handler`'s thread, which owns the
 * OpenGL context; what it draws is shared with webrtc's renderers and encoders through the common root context.
 */
internal class CameraEffectRenderer(private val handler: Handler) {
  private val egl = EglBase.create(EglUtils.getRootEglBaseContext(), EglBase.CONFIG_PIXEL_BUFFER)
  private val corners = GlUtil.createFloatBuffer(floatArrayOf(-1f, -1f, 1f, -1f, -1f, 1f, 1f, 1f))
  private val shaders = mutableListOf<GlShader>()
  private val targets = mutableListOf<GlTextureFrameBuffer>()
  /** Frames webrtc gave back, ready to be drawn again. */
  private val spare = ArrayDeque<GlTextureFrameBuffer>()

  private val frameDrawer = VideoFrameDrawer()
  private val rectDrawer = GlRectDrawer()
  private var yuv: YuvConverter? = null
  private var maskTexture = 0
  private var imageTexture = 0
  private var uploadedImage: Bitmap? = null

  /** The camera, upright, in the size that is sent. */
  private val camera: GlTextureFrameBuffer
  private val small: GlTextureFrameBuffer
  private val blurSource: GlTextureFrameBuffer
  private val blurHorizontal: GlTextureFrameBuffer
  private val blurVertical: GlTextureFrameBuffer
  private val shrink: GlShader
  private val prepareBlur: GlShader
  private val blur: GlShader
  private val composite: GlShader

  private var smallPixels: ByteBuffer? = null
  private var smallBitmap: Bitmap? = null
  private var maskFloats = FloatArray(0)
  private var maskBytes = ByteArray(0)
  private val prominentPerson = ProminentPerson()

  /** Frames handed to webrtc that it still uses. */
  private var lent = 0
  private var onIdle: (() -> Unit)? = null

  init {
    try {
      egl.createDummyPbufferSurface()
      egl.makeCurrent()
      yuv = YuvConverter()
      maskTexture = GlUtil.generateTexture(GLES20.GL_TEXTURE_2D)
      imageTexture = GlUtil.generateTexture(GLES20.GL_TEXTURE_2D)
      camera = target()
      small = target()
      blurSource = target()
      blurHorizontal = target()
      blurVertical = target()
      shrink = shader(CameraEffectShaders.SHRINK)
      prepareBlur = shader(CameraEffectShaders.BLUR_SOURCE)
      blur = shader(CameraEffectShaders.BLUR)
      composite = shader(CameraEffectShaders.COMPOSITE)
    } catch (error: Throwable) {
      destroy()
      throw error
    }
  }

  /** Copies the frame, turned upright and in the size that is sent, so the camera gets its buffer back at once. */
  fun capture(frame: VideoFrame, limitQuality: Boolean) {
    val width = frame.rotatedWidth
    val height = frame.rotatedHeight
    val scale = if (limitQuality) min(1f, min(MAX_LONG_SIDE / max(width, height), MAX_SHORT_SIDE / min(width, height))) else 1f
    camera.setSize(even(width * scale), even(height * scale))
    GLES20.glBindFramebuffer(GLES20.GL_FRAMEBUFFER, camera.frameBufferId)
    frameDrawer.drawFrame(frame, rectDrawer, null, 0, 0, camera.width, camera.height)
    // The camera may write over its buffer as soon as it is given back.
    GLES20.glFinish()
    GlUtil.checkNoGLES2Error("camera frame")
  }

  /** The captured frame in the small size the segmenter works with. */
  fun segmentationInput(): Bitmap {
    val scale = SEGMENTED_SHORT_SIDE / min(camera.width, camera.height)
    val width = even(camera.width * scale)
    val height = even(camera.height * scale)
    small.setSize(width, height)
    draw(shrink, small) {
      texture(shrink, "frameTexture", camera.textureId, 0)
      GLES20.glUniform2f(shrink.getUniformLocation("quarter"), 0.25f / width, 0.25f / height)
    }
    val pixels = smallPixels?.takeIf { it.capacity() == width * height * 4 }
      ?: ByteBuffer.allocateDirect(width * height * 4).also { smallPixels = it }
    pixels.rewind()
    GLES20.glPixelStorei(GLES20.GL_PACK_ALIGNMENT, 1)
    GLES20.glReadPixels(0, 0, width, height, GLES20.GL_RGBA, GLES20.GL_UNSIGNED_BYTE, pixels)
    GlUtil.checkNoGLES2Error("segmentation input")
    pixels.rewind()
    val bitmap = smallBitmap?.takeIf { it.width == width && it.height == height }
      ?: Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888).also { smallBitmap = it }
    bitmap.copyPixelsFromBuffer(pixels)
    return bitmap
  }

  /** Takes the segmenter's confidence (one float per pixel, the first row on top) for the captured frame. */
  fun setMask(confidence: ByteBuffer, width: Int, height: Int, effects: CameraEffects) {
    val size = width * height
    if (maskFloats.size != size) {
      maskFloats = FloatArray(size)
      maskBytes = ByteArray(size)
    }
    confidence.rewind()
    confidence.asFloatBuffer().get(maskFloats)
    for (index in 0 until size) {
      val value = maskFloats[index]
      check(value.isFinite()) { "The segmenter returned an invalid mask" }
      maskBytes[index] = (value.coerceIn(0f, 1f) * 255 + 0.5f).toInt().toByte()
    }
    if (effects.mainPersonOnly) {
      val person = effects.personLow + (effects.personHigh - effects.personLow) * PERSON_POINT
      prominentPerson.keepIn(maskBytes, width, height, person)
    } else {
      prominentPerson.reset()
    }
    GLES20.glBindTexture(GLES20.GL_TEXTURE_2D, maskTexture)
    GLES20.glPixelStorei(GLES20.GL_UNPACK_ALIGNMENT, 1)
    GLES20.glTexImage2D(
      GLES20.GL_TEXTURE_2D, 0, GLES20.GL_LUMINANCE, width, height, 0,
      GLES20.GL_LUMINANCE, GLES20.GL_UNSIGNED_BYTE, ByteBuffer.wrap(maskBytes)
    )
    GlUtil.checkNoGLES2Error("person mask")
  }

  /**
   * The captured frame with its effect, or null when webrtc still holds every frame it may borrow.
   * The caller owns the buffer.
   */
  fun compose(effects: CameraEffects): VideoFrame.Buffer? {
    if (lent >= MAX_LENT) return null
    if (effects.blur) blurBackground(effects)
    effects.image?.let(::uploadImage)
    val output = spare.removeFirstOrNull() ?: GlTextureFrameBuffer(GLES20.GL_RGBA)
    try {
      output.setSize(camera.width, camera.height)
      drawComposite(effects, output)
      // Other OpenGL contexts read it next, so it has to be complete.
      GLES20.glFinish()
      GlUtil.checkNoGLES2Error("camera effect")
    } catch (error: Throwable) {
      output.release()
      throw error
    }
    lent++
    return TextureBufferImpl(
      output.width, output.height, VideoFrame.TextureBuffer.Type.RGB, output.textureId, Matrix(), handler, yuv
    ) { handler.post { takeBack(output) } }
  }

  /** Frees everything once webrtc gives back the last frame, then calls `done`. */
  fun close(done: () -> Unit) {
    onIdle = {
      destroy()
      done()
    }
    if (lent == 0) onIdle?.invoke()
  }

  private fun takeBack(output: GlTextureFrameBuffer) {
    lent--
    spare.addLast(output)
    if (lent == 0) onIdle?.invoke()
  }

  private fun drawComposite(effects: CameraEffects, output: GlTextureFrameBuffer) {
    val image = effects.image
    draw(composite, output) {
      texture(composite, "frameTexture", camera.textureId, 0)
      texture(composite, "maskTexture", maskTexture, 1)
      texture(composite, "backgroundTexture", if (effects.blur) blurVertical.textureId else imageTexture, 2)
      personRange(composite, effects)
      GLES20.glUniform3fv(composite.getUniformLocation("backgroundColor"), 1, effects.backgroundColor, 0)
      GLES20.glUniform3fv(composite.getUniformLocation("keyColor"), 1, effects.keyColor, 0)
      GLES20.glUniform3f(
        composite.getUniformLocation("keySettings"), effects.keyTolerance, effects.keySoftness, effects.spillReduction
      )
      GLES20.glUniform1f(composite.getUniformLocation("mirror"), if (effects.mirror) 1f else 0f)
      GLES20.glUniform1i(
        composite.getUniformLocation("foregroundKind"), if (effects.segments) 1 else if (effects.chroma) 2 else 0
      )
      GLES20.glUniform1i(
        composite.getUniformLocation("backgroundKind"), if (effects.blur) 2 else if (image != null) 1 else 0
      )
      placeImage(effects, image)
    }
  }

  /** The same placement as `backgroundImageRect` of client-core, as fractions of the frame. */
  private fun placeImage(effects: CameraEffects, image: Bitmap?) {
    var width = 1f
    var height = 1f
    if (image != null) {
      val scale = max(camera.width / image.width.toFloat(), camera.height / image.height.toFloat()) * effects.zoom
      width = image.width * scale / camera.width
      height = image.height * scale / camera.height
    }
    GLES20.glUniform4f(
      composite.getUniformLocation("backgroundRect"),
      (1 - width) * effects.positionX, (1 - height) * effects.positionY, width, height
    )
  }

  private fun blurBackground(effects: CameraEffects) {
    val sigma = effects.blurRadius * min(camera.width, camera.height) / MAX_SHORT_SIDE
    val scale = floor(sigma / 2).coerceIn(1f, 4f)
    blurSource.setSize(camera.width, camera.height)
    draw(prepareBlur, blurSource) {
      texture(prepareBlur, "frameTexture", camera.textureId, 0)
      texture(prepareBlur, "maskTexture", maskTexture, 1)
      personRange(prepareBlur, effects)
    }
    blurPass(blurSource, blurHorizontal, scale, sigma / camera.width / 2, 0f)
    blurPass(blurHorizontal, blurVertical, scale, 0f, sigma / camera.height / 2)
  }

  private fun blurPass(source: GlTextureFrameBuffer, output: GlTextureFrameBuffer, scale: Float, stepX: Float, stepY: Float) {
    output.setSize(even(camera.width / scale), even(camera.height / scale))
    draw(blur, output) {
      texture(blur, "frameTexture", source.textureId, 0)
      GLES20.glUniform2f(blur.getUniformLocation("stepSize"), stepX, stepY)
    }
  }

  private fun uploadImage(image: Bitmap) {
    if (uploadedImage === image) return
    GLES20.glBindTexture(GLES20.GL_TEXTURE_2D, imageTexture)
    GLUtils.texImage2D(GLES20.GL_TEXTURE_2D, 0, image, 0)
    GlUtil.checkNoGLES2Error("background picture")
    uploadedImage = image
  }

  private fun personRange(shader: GlShader, effects: CameraEffects) {
    GLES20.glUniform2f(shader.getUniformLocation("personRange"), effects.personLow, effects.personHigh)
  }

  private fun texture(shader: GlShader, name: String, texture: Int, unit: Int) {
    GLES20.glActiveTexture(GLES20.GL_TEXTURE0 + unit)
    GLES20.glBindTexture(GLES20.GL_TEXTURE_2D, texture)
    GLES20.glUniform1i(shader.getUniformLocation(name), unit)
  }

  /** Leaves `output` bound, for whoever reads it back. */
  private fun draw(shader: GlShader, output: GlTextureFrameBuffer, uniforms: () -> Unit) {
    shader.useProgram()
    shader.setVertexAttribArray("position", 2, corners)
    uniforms()
    GLES20.glActiveTexture(GLES20.GL_TEXTURE0)
    GLES20.glBindFramebuffer(GLES20.GL_FRAMEBUFFER, output.frameBufferId)
    GLES20.glViewport(0, 0, output.width, output.height)
    GLES20.glDrawArrays(GLES20.GL_TRIANGLE_STRIP, 0, 4)
  }

  private fun shader(fragment: String) = GlShader(CameraEffectShaders.VERTEX, fragment).also { shaders.add(it) }

  private fun target() = GlTextureFrameBuffer(GLES20.GL_RGBA).also { targets.add(it) }

  private fun destroy() {
    shaders.forEach { it.release() }
    targets.forEach { it.release() }
    spare.forEach { it.release() }
    spare.clear()
    frameDrawer.release()
    rectDrawer.release()
    yuv?.release()
    GLES20.glDeleteTextures(2, intArrayOf(maskTexture, imageTexture), 0)
    uploadedImage = null
    egl.release()
  }

  private companion object {
    /** "Limit to 720p" (`CAMERA_EFFECT_LIMITS`), in either orientation. */
    const val MAX_LONG_SIDE = 1280f
    const val MAX_SHORT_SIDE = 720f
    const val SEGMENTED_SHORT_SIDE = 256f
    const val MAX_LENT = 6
    /** Where the edge's smoothstep reaches 40%: from there on a cell is part of a person. */
    const val PERSON_POINT = 0.433f

    fun even(size: Float) = max(2, floor(size / 2).toInt() * 2)
  }
}
