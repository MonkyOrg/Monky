import { loadGraphModel, type GraphModel } from '@tensorflow/tfjs-converter';
import { CameraEffectError } from '../../utils/cameraEffects';

/** Loads a bundled graph model; every one of them ships its weights in a single file. */
export function loadCameraModel(modelUrl: string, weightsUrl: string): Promise<GraphModel> {
  return loadGraphModel(new URL(modelUrl, self.location.href).href, {
    weightUrlConverter: async name => {
      if (name !== 'group1-shard1of1.bin') throw new CameraEffectError('model');
      return new URL(weightsUrl, self.location.href).href;
    },
  });
}
