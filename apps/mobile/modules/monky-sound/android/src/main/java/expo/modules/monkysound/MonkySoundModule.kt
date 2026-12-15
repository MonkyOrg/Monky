package expo.modules.monkysound

import android.net.Uri
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.File
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors

/**
 * Soundboard clips on the phone: puts a clip through the desktop's limiter before it plays, as
 * expo-audio cannot change a clip's sound while playing it.
 */
class MonkySoundModule : Module() {
  // Decoding a long clip takes a moment: off Expo's shared queue, one clip after another.
  private val worker: ExecutorService = Executors.newSingleThreadExecutor()

  override fun definition() = ModuleDefinition {
    Name("MonkySound")

    AsyncFunction("limit") { input: String, output: String, level: Int, promise: Promise ->
      worker.execute {
        try {
          val clip = limitClip(file(input), file(output), level)
          promise.resolve(mapOf("blockSeconds" to clip.blockSeconds, "intensities" to clip.intensities))
        } catch (error: Throwable) {
          promise.reject("ERR_SOUND_LIMIT", error.message ?: error.javaClass.simpleName, error)
        }
      }
    }

    OnDestroy {
      worker.shutdownNow()
    }
  }

  private fun file(uri: String): File {
    val parsed = Uri.parse(uri)
    require(parsed.scheme == null || parsed.scheme == "file") { "Only local files can be limited" }
    return File(requireNotNull(parsed.path) { "The file has no path" })
  }
}
