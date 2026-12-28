# Silero VAD

Unmodified MIT-licensed model from
[snakers4/silero-vad](https://github.com/snakers4/silero-vad/blob/446da2ad95fc90d67a3b12e12ea3f5410b9b3ec4/src/silero_vad/data/silero_vad.onnx).

Revision: `446da2ad95fc90d67a3b12e12ea3f5410b9b3ec4`.
SHA-256: `f6f4407b41e05e277e7f5cfd9b9ae957b1dfe763c6076a934734c0b448e09b31`.

Model and LICENSE are bundled as local assets. Inference uses the pinned ONNX
Runtime Web WASM backend with one thread, without remote services or runtime CDN downloads.
Input is mono 16 kHz, 512 samples plus 64 samples of context, with recurrent
state `[2, 1, 128]`. Each microphone owns its own state.
