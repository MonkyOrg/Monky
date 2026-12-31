package expo.modules.monkycamera

import android.graphics.Bitmap
import android.graphics.Color
import expo.modules.kotlin.records.Field
import expo.modules.kotlin.records.Record

/** The person's choices as the app keeps them (`CameraEffectSettings` of client-core), already validated there. */
internal class CameraEffectOptions : Record {
  @Field val mode: String = "off"
  @Field val backgroundColor: String = "#000000"
  @Field val backgroundSource: String = "color"
  @Field val blurRadius: Float = 16f
  @Field val personThreshold: Float = 55f
  @Field val edgeSoftness: Float = 10f
  @Field val keyColor: String = "#00ff00"
  @Field val keyTolerance: Float = 25f
  @Field val keySoftness: Float = 10f
  @Field val spillReduction: Float = 50f
  @Field val limitQuality: Boolean = false
  @Field val mirror: Boolean = false
  @Field val personFocus: String = "all"
  @Field val backgroundZoom: Float = 100f
  @Field val backgroundPositionX: Float = 50f
  @Field val backgroundPositionY: Float = 50f

  val needsImage: Boolean
    get() = mode == "image" || (mode == "chroma" && backgroundSource == "image")
}

/** One set of choices with its picture ready. A change makes a new one, so each frame is drawn from a single set. */
internal class CameraEffects(options: CameraEffectOptions, val image: Bitmap?) {
  val blur = options.mode == "blur"
  val chroma = options.mode == "chroma"
  val segments = blur || options.mode == "color" || options.mode == "image"
  val mainPersonOnly = segments && options.personFocus == "main"
  val mirror = options.mirror
  val limitQuality = options.limitQuality
  val backgroundColor = channels(options.backgroundColor)
  val keyColor = channels(options.keyColor)
  val blurRadius = options.blurRadius
  /** Confidence where the person starts to show and where they are fully opaque. */
  val personLow = (options.personThreshold - options.edgeSoftness) / 100
  val personHigh = (options.personThreshold + options.edgeSoftness) / 100
  val keyTolerance = options.keyTolerance / 100
  val keySoftness = options.keySoftness / 100
  val spillReduction = options.spillReduction / 100
  val zoom = options.backgroundZoom / 100
  val positionX = options.backgroundPositionX / 100
  val positionY = options.backgroundPositionY / 100

  private fun channels(hex: String): FloatArray {
    val color = Color.parseColor(hex)
    return floatArrayOf(Color.red(color) / 255f, Color.green(color) / 255f, Color.blue(color) / 255f)
  }
}
