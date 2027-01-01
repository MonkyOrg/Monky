/** Longest side of the image the matte is computed on; smaller loses fingers and headset bands. */
const MATTE_SIDE = 640;
/** Without a real GPU the processor does its work, and the larger matte takes a Full HD frame past its deadline. */
const SOFTWARE_MATTE_SIDE = 480;
const SOFTWARE_RENDERER = /swiftshader|basic render|llvmpipe|softpipe|software/i;

export function matteSide(gl: WebGLRenderingContext | WebGL2RenderingContext): number {
  const info = gl.getExtension('WEBGL_debug_renderer_info');
  const renderer: unknown = info && gl.getParameter(info.UNMASKED_RENDERER_WEBGL);
  return typeof renderer === 'string' && SOFTWARE_RENDERER.test(renderer) ? SOFTWARE_MATTE_SIDE : MATTE_SIDE;
}
