/**
 * Whether WebGL runs on a real GPU. Without one (hardware acceleration turned off in the browser),
 * separating the person from the background takes seconds per frame, so those effects are not offered.
 */
export function hasWebglAcceleration(
  open: (attributes: WebGLContextAttributes) => WebGL2RenderingContext | null,
): boolean {
  const gl = open({ failIfMajorPerformanceCaveat: true });
  gl?.getExtension('WEBGL_lose_context')?.loseContext();
  return gl !== null;
}
