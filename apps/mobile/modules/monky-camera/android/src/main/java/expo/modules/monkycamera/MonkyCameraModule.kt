package expo.modules.monkycamera

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.net.Uri
import com.oney.WebRTCModule.videoEffects.ProcessorProvider
import com.oney.WebRTCModule.videoEffects.VideoFrameProcessorFactoryInterface
import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.IOException

/** The background effects of the phone's camera, drawn on the phone before the video is sent. */
class MonkyCameraModule : Module() {
  @Volatile private var effects = CameraEffects(CameraEffectOptions(), null)
  /** The picture in use and where it came from: moving a slider does not decode it again. */
  private var picture: Pair<Uri, Bitmap>? = null

  private val context: Context
    get() = appContext.reactContext ?: throw Exceptions.ReactContextLost()

  override fun definition() = ModuleDefinition {
    Name("MonkyCamera")

    Events("onFailure")

    OnCreate {
      ProcessorProvider.addProcessor(PROCESSOR, VideoFrameProcessorFactoryInterface {
        CameraEffectProcessor({ effects }) { failed, code ->
          // What failed with older choices no longer matters.
          if (failed === effects) sendEvent("onFailure", mapOf("code" to code))
        }
      })
    }

    // Rejects, and changes nothing, when the picture these choices need is missing or unreadable.
    AsyncFunction("setEffects") { options: CameraEffectOptions, image: Uri? ->
      val ready = if (options.needsImage) load(image) else null
      effects = CameraEffects(options, ready?.second)
      picture = ready
    }
  }

  private fun load(uri: Uri?): Pair<Uri, Bitmap> {
    if (uri == null) throw CodedException("imageMissing", "No background picture was chosen", null)
    picture?.takeIf { it.first == uri }?.let { return it }
    val bitmap = try {
      context.contentResolver.openInputStream(uri)?.use(BitmapFactory::decodeStream)
    } catch (error: IOException) {
      throw CodedException("imageMissing", "The background picture is gone", error)
    }
    return uri to (bitmap ?: throw CodedException("imageDecode", "The background picture could not be read", null))
  }

  private companion object {
    /** The name the app gives to the track (`CAMERA_EFFECTS` in index.ts). */
    const val PROCESSOR = "monkyCameraEffects"
  }
}
