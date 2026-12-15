import { NativeModule, requireNativeModule } from 'expo';

/** A clip through the limiter: where its blocks are, and how loud each one was before the limit, 0 to 10. */
export interface LimitedSound {
  blockSeconds: number;
  intensities: number[];
}

declare class MonkySoundNative extends NativeModule {
  /**
   * Puts the clip at `input` (a file URI) through the desktop's soundboard limiter at `level`
   * (1 to 10) and writes it to `output` as WAV. Rejects when the phone cannot decode the clip.
   */
  limit(input: string, output: string, level: number): Promise<LimitedSound>;
}

export default requireNativeModule<MonkySoundNative>('MonkySound');
