#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
# convert-realesr-general-x4v3.py - turns the official Real-ESRGAN weights
# realesr-general-x4v3.pth (BSD-3-Clause, release v0.2.5.0 of the Real-ESRGAN
# project) into the ONNX model the Texture Studio ships:
#
#   python -I scripts/convert-realesr-general-x4v3.py <realesr-general-x4v3.pth> <out.onnx> [<reference.json>]
#
# Run it in a throw-away virtual environment outside the repository with
# "torch" (CPU) and "onnx" installed. The weights are read with
# torch.load(..., weights_only=True): only tensors, no pickled code is run.
#
# The network (SRVGGNetCompact: 3x3 conv + PReLU, 32 body convolutions, pixel
# shuffle x4, plus the nearest-upscaled input) is written directly with the
# onnx helper API - no tracing. The weights are stored as float16 (as the
# project's own inference uses half precision) with Cast nodes, so the model
# takes and returns float32: input "input" [1,3,H,W] RGB 0..1, output
# "output" [1,3,4H,4W]. The script checks the ONNX model against the PyTorch
# network (same float16-rounded weights) and optionally writes a small
# reference file for the studio's unit tests.
import hashlib
import json
import sys

import numpy as np
import onnx
import torch
import torch.nn.functional as F
from onnx import TensorProto, helper, numpy_helper

PTH_SHA256 = '8dc7edb9ac80ccdc30c3a5dca6616509367f05fbc184ad95b731f05bece96292'
NUM_FEAT, NUM_CONV, SCALE = 64, 32, 4


def sha256(path):
    h = hashlib.sha256()
    with open(path, 'rb') as f:
        for chunk in iter(lambda: f.read(1 << 20), b''):
            h.update(chunk)
    return h.hexdigest()


def load_weights(path):
    if sha256(path) != PTH_SHA256:
        raise SystemExit('unexpected SHA-256 of ' + path + ' (expected ' + PTH_SHA256 + ')')
    sd = torch.load(path, map_location='cpu', weights_only=True)
    if isinstance(sd, dict) and 'params' in sd:
        sd = sd['params']
    elif isinstance(sd, dict) and 'params_ema' in sd:
        sd = sd['params_ema']
    # float16-rounded, as shipped
    return {k: v.detach().to(torch.float16).to(torch.float32) for k, v in sd.items()}


def layers(sd):
    """[(conv weight, conv bias, prelu slope or None), ...] in order."""
    out = []
    n_modules = 2 + 2 * NUM_CONV + 1
    for i in range(0, n_modules, 2):
        w, b = sd['body.%d.weight' % i], sd['body.%d.bias' % i]
        a = sd.get('body.%d.weight' % (i + 1)) if i + 1 < n_modules else None
        out.append((w, b, a))
    if len(sd) != 2 * len(out) + sum(1 for _, _, a in out if a is not None):
        raise SystemExit('unexpected weights: %d tensors' % len(sd))
    return out


def torch_forward(sd, x):
    out = x
    for w, b, a in layers(sd):
        out = F.conv2d(out, w, b, padding=1)
        if a is not None:
            out = F.prelu(out, a)
    out = F.pixel_shuffle(out, SCALE)
    return out + F.interpolate(x, scale_factor=SCALE, mode='nearest')


def build_onnx(sd):
    nodes, inits = [], []

    def const(name, t):
        inits.append(numpy_helper.from_array(t.numpy().astype(np.float16), name + '_f16'))
        nodes.append(helper.make_node('Cast', [name + '_f16'], [name], to=TensorProto.FLOAT))
        return name

    cur = 'input'
    for i, (w, b, a) in enumerate(layers(sd)):
        wn, bn = const('conv%d.w' % i, w), const('conv%d.b' % i, b)
        nodes.append(helper.make_node('Conv', [cur, wn, bn], ['conv%d' % i], kernel_shape=[3, 3], pads=[1, 1, 1, 1]))
        cur = 'conv%d' % i
        if a is not None:
            an = const('prelu%d.a' % i, a.reshape(-1, 1, 1))
            nodes.append(helper.make_node('PRelu', [cur, an], ['act%d' % i]))
            cur = 'act%d' % i
    nodes.append(helper.make_node('DepthToSpace', [cur], ['shuffled'], blocksize=SCALE, mode='CRD'))
    inits.append(numpy_helper.from_array(np.array([1, 1, SCALE, SCALE], dtype=np.float32), 'scales'))
    nodes.append(helper.make_node('Resize', ['input', '', 'scales'], ['base'], mode='nearest',
                                  coordinate_transformation_mode='asymmetric', nearest_mode='floor'))
    nodes.append(helper.make_node('Add', ['shuffled', 'base'], ['output']))
    graph = helper.make_graph(
        nodes, 'realesr-general-x4v3',
        [helper.make_tensor_value_info('input', TensorProto.FLOAT, [1, 3, 'height', 'width'])],
        [helper.make_tensor_value_info('output', TensorProto.FLOAT, [1, 3, 'height_x4', 'width_x4'])],
        inits)
    model = helper.make_model(graph, opset_imports=[helper.make_opsetid('', 17)], producer_name='steelbound-tools')
    model.ir_version = 8
    model.doc_string = 'Real-ESRGAN realesr-general-x4v3 (BSD-3-Clause, Copyright (c) 2021 Xintao Wang), RGB 0..1, x4'
    onnx.checker.check_model(model)
    return model


def test_input(c, h, w):
    # deterministic pattern, the unit test rebuilds it the same way
    x = np.zeros((1, c, h, w), dtype=np.float32)
    for ch in range(c):
        for y in range(h):
            for xx in range(w):
                x[0, ch, y, xx] = ((xx * 7 + y * 13 + ch * 29) % 32) / 31.0
    return x


def main():
    if len(sys.argv) < 3:
        raise SystemExit('usage: convert-realesr-general-x4v3.py <in.pth> <out.onnx> [<reference.json>]')
    sd = load_weights(sys.argv[1])
    model = build_onnx(sd)
    data = model.SerializeToString()
    with open(sys.argv[2], 'wb') as f:
        f.write(data)
    print('onnx: %d bytes, sha256 %s' % (len(data), hashlib.sha256(data).hexdigest()))
    x = test_input(3, 10, 12)
    with torch.no_grad():
        ref = torch_forward(sd, torch.from_numpy(x)).numpy()
    from onnx.reference import ReferenceEvaluator
    got = ReferenceEvaluator(model).run(None, {'input': x})[0]
    diff = float(np.abs(got - ref).max())
    print('check against PyTorch: shape %s, max abs diff %.3g' % (got.shape, diff))
    if got.shape != (1, 3, 40, 48) or diff > 1e-4:
        raise SystemExit('ONNX model does not match the PyTorch network')
    if len(sys.argv) > 3:
        flat = ref.reshape(-1)
        idx = list(range(0, flat.size, 7))
        with open(sys.argv[3], 'w', newline='\n') as f:
            json.dump({'model': 'realesr-general-x4v3', 'input': [1, 3, 10, 12], 'output': list(ref.shape),
                       'pattern': '((x*7 + y*13 + c*29) % 32) / 31', 'step': 7,
                       'values': [round(float(flat[i]), 6) for i in idx]}, f)
            f.write('\n')
        print('reference: %d values' % len(idx))


if __name__ == '__main__':
    main()
