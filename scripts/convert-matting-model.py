"""Rebuilds the Robust Video Matting weights of the TensorFlow.js model in float16.

The authors only publish the TensorFlow.js model rounded to 8 bits, which loses whole hands and
faces under strong light. They also publish the original weights, as ONNX. This keeps the graph
of the first and takes the values of the second (see SOURCES.json in
apps/client/src/renderer/assets/camera-effects).

    pip install onnx numpy
    python scripts/convert-matting-model.py model.json group1-shard1of1.bin rvm_mobilenetv3_fp32.onnx rvm

Writes <name>-model.json and <name>.bin, and stops if any weight has no match.
"""
import json
import pathlib
import sys

import numpy as np
import onnx
from onnx import numpy_helper

STEP = 0.51
"""Largest difference accepted, in 8-bit steps; rounding explains up to half a step."""


def decode(entry, data, start):
    count = int(np.prod(entry['shape'], dtype=int))
    rounded = entry.get('quantization')
    kind = np.uint8 if rounded or entry['dtype'] == 'bool' else {'int32': np.int32, 'float32': np.float32}[entry['dtype']]
    end = start + count * np.dtype(kind).itemsize
    value = np.frombuffer(data[start:end], kind).reshape(entry['shape'])
    if rounded:
        value = value * rounded['scale'] + rounded['min']
    return value, data[start:end], end


def layouts(value, shape):
    """The same weight in the layouts of TensorFlow: convolution, depthwise and flat."""
    if value.ndim == 4 and len(shape) == 4:
        options = [value.transpose(2, 3, 1, 0), value.transpose(2, 3, 0, 1)]
    else:
        options = [value.reshape(shape)] if value.size == np.prod(shape, dtype=int) else []
    return [option for option in options if list(option.shape) == list(shape)]


def originals(path):
    graph = onnx.load(path).graph
    tensors = list(graph.initializer)
    tensors += [node.attribute[0].t for node in graph.node if node.op_type == 'Constant' and node.attribute[0].name == 'value']
    return [value for value in map(numpy_helper.to_array, tensors) if value.dtype == np.float32]


def direct(value, scale, sources):
    best = min(((np.abs(option - value).max() / scale, index, option)
                for index, source in enumerate(sources) for option in layouts(source, value.shape)),
               key=lambda match: match[:2], default=(np.inf, 0, None))
    return best[2] if best[0] <= STEP else None


def dilated(kernel, scales, sources):
    """TensorFlow keeps these kernels apart from the scale of their normalization; ONNX has the product."""
    best = min(((np.abs(kernel[..., 0] * scale - source[:, 0].transpose(1, 2, 0)).max(), name, index)
                for name, scale in scales.items() if scale.size == kernel.shape[2]
                for index, source in enumerate(sources)
                if source.shape == (kernel.shape[2], 1, *kernel.shape[:2])), default=None)
    if best is None:
        return None
    product = sources[best[2]][:, 0].transpose(1, 2, 0)
    scale = np.abs(product).max((0, 1))
    scale[scale == 0] = 1
    return (product / scale)[..., None], best[1], scale


def main():
    manifest_path, data_path, onnx_path, name = sys.argv[1:5]
    manifest = json.loads(pathlib.Path(manifest_path).read_text(encoding='utf-8'))
    data = pathlib.Path(data_path).read_bytes()
    sources = originals(onnx_path)
    entries = manifest['weightsManifest'][0]['weights']
    values, raw, exact, start = {}, {}, {}, 0
    for entry in entries:
        value, raw[entry['name']], start = decode(entry, data, start)
        # Single numbers are already exact in 8 bits.
        if 'quantization' in entry and value.size > 1:
            values[entry['name']] = value
            exact[entry['name']] = direct(value, entry['quantization']['scale'], sources)
    if start != len(data):
        raise SystemExit('The weights do not match the manifest')

    missing = {key: values[key] for key, value in exact.items() if value is None}
    scales = {key: value for key, value in missing.items() if key.endswith('Scaled')}
    for key, value in missing.items():
        if value.ndim == 4 and (match := dilated(value, scales, sources)):
            exact[key], scaled, exact[scaled] = match
        elif value.size == 3 and key.endswith('truediv_recip'):
            exact[key] = 1 / np.array([0.229, 0.224, 0.225])  # ImageNet normalization, inlined in ONNX.
        elif np.ptp(value) == 0 and np.isclose(value.flat[0], 1 / 3, atol=0.01):
            exact[key] = np.full(value.shape, 1 / 3)  # Color average.
    lost = [key for key, value in exact.items() if value is None]
    if lost:
        raise SystemExit(f'No original value for {lost}')

    chunks = []
    for entry in entries:
        value = exact.get(entry['name'])
        if value is None:
            chunks.append(raw[entry['name']])
            continue
        half = np.ascontiguousarray(value, dtype=np.float16)
        if not np.isfinite(half).all():
            raise SystemExit(f'{entry["name"]} does not fit in float16')
        entry['quantization'] = {'dtype': 'float16', 'original_dtype': 'float32'}
        chunks.append(half.tobytes())
    result = b''.join(chunks)
    pathlib.Path(f'{name}.bin').write_bytes(result)
    pathlib.Path(f'{name}-model.json').write_text(json.dumps(manifest, separators=(',', ':')), encoding='utf-8')
    print(f'{name}: {len(exact)} weights restored, {len(result)} bytes')


main()
