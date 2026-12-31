"""Converts a float16 TFLite vision model to a TensorFlow.js graph model.

Used once to produce the person assistant models in
apps/client/src/renderer/assets/camera-effects (see SOURCES.json there).

    pip install tflite numpy
    python scripts/convert-camera-model.py magic_touch.tflite person-touch

Writes <name>-model.json and <name>.bin. Weights keep their original float16 values.
"""
import base64
import json
import pathlib
import sys

import numpy as np
import tflite
from tflite import BuiltinOperator as Op

SHARD = 'group1-shard1of1.bin'
FUSED = {0: [], 1: ['Relu'], 3: ['Relu6']}
DTYPES = {0: np.float32, 1: np.float16, 2: np.int32}
OP_NAMES = {value: name for name, value in vars(Op).items() if isinstance(value, int)}


def options(op, kind):
    table = op.BuiltinOptions()
    result = kind()
    result.Init(table.Bytes, table.Pos)
    return result


def strings(values):
    return {'list': {'s': [encode(value) for value in values]}}


def encode(value):
    return base64.b64encode(value.encode()).decode()


def integers(values):
    return {'list': {'i': [str(value) for value in values]}}


def padding(value):
    return {'s': encode('SAME' if value == 0 else 'VALID')}


class Converter:
    def __init__(self, data):
        self.model = tflite.Model.GetRootAsModel(data, 0)
        self.graph = self.model.Subgraphs(0)
        self.nodes, self.weights, self.chunks = [], [], []
        self.constants, self.names = {}, {}

    def shape(self, index):
        return [int(value) for value in self.graph.Tensors(index).ShapeAsNumpy()]

    def constant(self, index):
        if index not in self.constants:
            tensor = self.graph.Tensors(index)
            raw = self.model.Buffers(tensor.Buffer()).DataAsNumpy()
            self.constants[index] = np.frombuffer(raw.tobytes(), DTYPES[tensor.Type()]).reshape(self.shape(index))
        return self.constants[index]

    def is_constant(self, index):
        return index in self.constants or self.model.Buffers(self.graph.Tensors(index).Buffer()).DataLength() > 0

    def weight(self, name, value):
        half = value.dtype != np.int32
        entry = {'name': name, 'shape': list(value.shape), 'dtype': 'float32' if half else 'int32'}
        if half:
            value = value.astype(np.float16)
            entry['quantization'] = {'dtype': 'float16', 'original_dtype': 'float32'}
        self.weights.append(entry)
        self.chunks.append(np.ascontiguousarray(value).tobytes())
        self.nodes.append({'name': name, 'op': 'Const', 'attr': {
            'dtype': {'type': 'DT_FLOAT' if half else 'DT_INT32'},
            'value': {'tensor': {'dtype': 'DT_FLOAT' if half else 'DT_INT32',
                                 'tensorShape': {'dim': [{'size': str(size)} for size in value.shape]}}}}})
        return name

    def input(self, index):
        if index in self.names:
            return self.names[index]
        self.names[index] = self.weight(f'c{index}', self.constant(index))
        return self.names[index]

    def size(self, index):
        """Upsampling sizes become inputs, so the caller can keep the camera's aspect ratio."""
        name = f'size{self.constant(index)[0]}'
        if name not in (node['name'] for node in self.nodes):
            self.nodes.append({'name': name, 'op': 'Placeholder', 'attr': {
                'dtype': {'type': 'DT_INT32'}, 'shape': {'shape': {'dim': [{'size': '2'}]}}}})
        return name

    def node(self, index, op, inputs, **attributes):
        name = f't{index}'
        self.nodes.append({'name': name, 'op': op, 'input': inputs, 'attr': {'T': {'type': 'DT_FLOAT'}, **attributes}})
        self.names[index] = name
        return name

    def activation(self, index, kind):
        for name in FUSED[kind]:
            self.nodes.append({'name': f't{index}_act', 'op': name, 'input': [self.names[index]],
                               'attr': {'T': {'type': 'DT_FLOAT'}}})
            self.names[index] = f't{index}_act'

    def convolution(self, op, depthwise):
        source, kernel, bias = (op.Inputs(slot) for slot in range(3))
        settings = options(op, tflite.DepthwiseConv2DOptions if depthwise else tflite.Conv2DOptions)
        value = self.constant(kernel)
        if depthwise:
            channels = value.shape[3] // settings.DepthMultiplier()
            value = value.reshape(value.shape[1], value.shape[2], channels, settings.DepthMultiplier())
        else:
            value = value.transpose(1, 2, 3, 0)
        output = op.Outputs(0)
        self.node(output, 'FusedDepthwiseConv2dNative' if depthwise else '_FusedConv2D',
                  [self.input(source), self.weight(f'k{output}', value), self.input(bias)],
                  strides=integers([1, settings.StrideH(), settings.StrideW(), 1]),
                  dilations=integers([1, settings.DilationHFactor(), settings.DilationWFactor(), 1]),
                  padding=padding(settings.Padding()), data_format={'s': encode('NHWC')},
                  fused_ops=strings(['BiasAdd', *FUSED[settings.FusedActivationFunction()]]),
                  num_args={'i': '1'}, epsilon={'f': 0.0})

    def convert(self):
        for index in self.graph.InputsAsNumpy():
            self.names[index] = 'input'
            self.nodes.append({'name': 'input', 'op': 'Placeholder', 'attr': {
                'dtype': {'type': 'DT_FLOAT'},
                'shape': {'shape': {'dim': [{'size': '-1'}, {'size': '-1'}, {'size': '-1'},
                                            {'size': str(self.shape(index)[3])}]}}}})
        for position in range(self.graph.OperatorsLength()):
            self.operator(self.graph.Operators(position))
        return [self.names[index] for index in self.graph.OutputsAsNumpy()]

    def operator(self, op):
        code = self.model.OperatorCodes(op.OpcodeIndex())
        kind = max(code.BuiltinCode(), code.DeprecatedBuiltinCode())
        output, first = op.Outputs(0), op.Inputs(0)
        if kind == Op.DEQUANTIZE and self.is_constant(first):
            self.constants[output] = self.constant(first)
        elif kind in (Op.CONV_2D, Op.DEPTHWISE_CONV_2D):
            self.convolution(op, kind == Op.DEPTHWISE_CONV_2D)
        elif kind in (Op.ADD, Op.MUL):
            settings = options(op, tflite.AddOptions if kind == Op.ADD else tflite.MulOptions)
            self.node(output, 'AddV2' if kind == Op.ADD else 'Mul', [self.input(first), self.input(op.Inputs(1))])
            self.activation(output, settings.FusedActivationFunction())
        elif kind == Op.RELU:
            self.node(output, 'Relu', [self.input(first)])
        elif kind == Op.LOGISTIC:
            self.node(output, 'Sigmoid', [self.input(first)])
        elif kind == Op.MEAN:
            self.node(output, 'Mean', [self.input(first), self.input(op.Inputs(1))],
                      keep_dims={'b': bool(options(op, tflite.ReducerOptions).KeepDims())})
        elif kind == Op.RESIZE_BILINEAR:
            settings = options(op, tflite.ResizeBilinearOptions)
            self.node(output, 'ResizeBilinear', [self.input(first), self.size(op.Inputs(1))],
                      align_corners={'b': bool(settings.AlignCorners())},
                      half_pixel_centers={'b': bool(settings.HalfPixelCenters())})
        elif kind == Op.PAD:
            self.node(output, 'Pad', [self.input(first), self.input(op.Inputs(1))])
        elif kind == Op.MAX_POOL_2D:
            settings = options(op, tflite.Pool2DOptions)
            self.node(output, 'MaxPool', [self.input(first)],
                      ksize=integers([1, settings.FilterHeight(), settings.FilterWidth(), 1]),
                      strides=integers([1, settings.StrideH(), settings.StrideW(), 1]),
                      padding=padding(settings.Padding()), data_format={'s': encode('NHWC')})
        elif kind == Op.RESHAPE:
            shape = self.shape(output)
            self.node(output, 'Reshape', [self.input(first), self.weight(f's{output}', np.array([-1, *shape[1:]], np.int32))])
        elif kind == Op.CONCATENATION:
            settings = options(op, tflite.ConcatenationOptions)
            axis = settings.Axis() % len(self.shape(output))
            inputs = [self.input(op.Inputs(slot)) for slot in range(op.InputsLength())]
            self.node(output, 'ConcatV2', [*inputs, self.weight(f'a{output}', np.array(axis, np.int32))],
                      N={'i': str(len(inputs))})
        else:
            raise SystemExit(f'Unsupported TFLite operator: {OP_NAMES.get(kind, kind)}')


def main():
    source, name = pathlib.Path(sys.argv[1]), sys.argv[2]
    converter = Converter(source.read_bytes())
    outputs = converter.convert()
    for tensor, output in zip(converter.graph.OutputsAsNumpy(), outputs):
        converter.nodes.append({'name': converter.graph.Tensors(tensor).Name().decode().split(':')[0].split('/')[-1],
                                'op': 'Identity', 'input': [output], 'attr': {'T': {'type': 'DT_FLOAT'}}})
    data = b''.join(converter.chunks)
    pathlib.Path(f'{name}.bin').write_bytes(data)
    pathlib.Path(f'{name}-model.json').write_text(json.dumps({
        'format': 'graph-model', 'generatedBy': 'scripts/convert-camera-model.py', 'convertedBy': None,
        'modelTopology': {'node': converter.nodes, 'versions': {'producer': 1}},
        'weightsManifest': [{'paths': [SHARD], 'weights': converter.weights}],
    }, separators=(',', ':')), encoding='utf-8')
    print(f'{name}: {len(converter.nodes)} nodes, {len(data)} bytes, outputs {outputs}')


main()
