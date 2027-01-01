package expo.modules.monkycamera

/** The same formulas as the desktop's `CameraGpuCompositor`, for OpenGL ES 2. Textures have v = 1 at the top. */
internal object CameraEffectShaders {
  const val VERTEX = """
attribute vec2 position;
varying vec2 uv;
void main() {
  uv = position * 0.5 + 0.5;
  gl_Position = vec4(position, 0.0, 1.0);
}
"""

  private const val HEADER = """
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif
varying vec2 uv;
"""

  /** The mask is uploaded with its first row at the top, so v is flipped for it. */
  private const val PERSON = """
uniform sampler2D maskTexture;
uniform vec2 personRange;
float person(vec2 point) {
  float confidence = texture2D(maskTexture, vec2(point.x, 1.0 - point.y)).r;
  return smoothstep(personRange.x, max(personRange.y, personRange.x + 0.004), confidence);
}
"""

  /** A small copy for the segmenter, upside down so that the first row read back is the top one. */
  const val SHRINK = HEADER + """
uniform sampler2D frameTexture;
uniform vec2 quarter;
void main() {
  vec2 point = vec2(uv.x, 1.0 - uv.y);
  gl_FragColor = 0.25 * (texture2D(frameTexture, point + quarter) + texture2D(frameTexture, point - quarter)
    + texture2D(frameTexture, point + vec2(quarter.x, -quarter.y)) + texture2D(frameTexture, point + vec2(-quarter.x, quarter.y)));
}
"""

  /** Leaves the person out before blurring, so no enlarged silhouette of them stains the background. */
  const val BLUR_SOURCE = HEADER + PERSON + """
uniform sampler2D frameTexture;
void main() {
  float weight = 1.0 - person(uv);
  gl_FragColor = vec4(texture2D(frameTexture, uv).rgb * weight, weight);
}
"""

  const val BLUR = HEADER + """
uniform sampler2D frameTexture;
uniform vec2 stepSize;
void main() {
  vec4 color = vec4(0.0);
  float total = 0.0;
  for (int index = -6; index <= 6; index++) {
    float offset = float(index) * 0.5;
    float weight = exp(-0.5 * offset * offset);
    color += texture2D(frameTexture, uv + float(index) * stepSize) * weight;
    total += weight;
  }
  gl_FragColor = color / total;
}
"""

  /**
   * `foregroundKind`: 0 the whole camera, 1 the person, 2 what is not the key color.
   * `backgroundKind`: 0 the color, 1 the picture over the color, 2 the blurred camera.
   */
  const val COMPOSITE = HEADER + PERSON + """
uniform sampler2D frameTexture;
uniform sampler2D backgroundTexture;
uniform vec3 backgroundColor;
uniform vec3 keyColor;
uniform vec3 keySettings;
uniform vec4 backgroundRect;
uniform float mirror;
uniform int foregroundKind;
uniform int backgroundKind;
void main() {
  vec2 point = vec2(mix(uv.x, 1.0 - uv.x, mirror), uv.y);
  vec3 foreground = texture2D(frameTexture, point).rgb;
  float alpha = 1.0;
  if (foregroundKind == 1) {
    alpha = person(point);
  } else if (foregroundKind == 2) {
    vec3 channels = floor(foreground * 255.0 + 0.5);
    vec3 key = floor(keyColor * 255.0 + 0.5);
    float largest = max(channels.r, max(channels.g, channels.b));
    float smallest = min(channels.r, min(channels.g, channels.b));
    bool neutral = max(key.r, max(key.g, key.b)) - min(key.r, min(key.g, key.b)) < 16.0;
    if (neutral || (largest >= 8.0 && largest - smallest >= 12.0)) {
      vec3 difference = abs(channels - key);
      float distance = neutral ? max(difference.r, max(difference.g, difference.b)) / 255.0
        : length(channels / dot(channels, vec3(1.0)) - key / dot(key, vec3(1.0))) / sqrt(2.0);
      alpha = smoothstep(keySettings.x, keySettings.x + keySettings.y, distance);
      if (!neutral && key.g > max(key.r, key.b) && channels.g > max(channels.r, channels.b)) {
        float fringe = 1.0 - smoothstep(keySettings.x, keySettings.x + keySettings.y + 0.2, distance);
        foreground.g = (channels.g - (channels.g - max(channels.r, channels.b)) * keySettings.z * fringe) / 255.0;
      }
    }
  }
  vec3 background = backgroundColor;
  if (backgroundKind == 1) {
    // The picture has its first row at the top and premultiplied colors.
    vec4 image = texture2D(backgroundTexture, (vec2(uv.x, 1.0 - uv.y) - backgroundRect.xy) / backgroundRect.zw);
    background = image.rgb + backgroundColor * (1.0 - image.a);
  } else if (backgroundKind == 2) {
    vec4 image = texture2D(backgroundTexture, point);
    background = image.a > 0.01 ? image.rgb / image.a : backgroundColor;
  }
  gl_FragColor = vec4(mix(background, foreground, alpha), 1.0);
}
"""
}
