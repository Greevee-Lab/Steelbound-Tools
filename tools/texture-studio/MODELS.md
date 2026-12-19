# Upscale models of the Texture Studio

The studio's own upscaler runs ONNX models offline in the browser. One model
comes with the studio; players can add their own `.onnx` files
(**Models › Add model file…**). This file records where the built-in model
comes from and how it was made.

## Built-in: Real-ESRGAN General x4v3

| | |
|---|---|
| Model | `realesr-general-x4v3` of the Real-ESRGAN project (network SRVGGNetCompact: 32 convolution layers with PReLU, pixel shuffle ×4, plus the nearest-upscaled input) |
| Scale | 4× (the studio makes the 2× image by reducing the 4× result) |
| License | BSD-3-Clause, Copyright (c) 2021, Xintao Wang – see `vendor/realesrgan/LICENSE` |
| Source (only the official release) | https://github.com/xinntao/Real-ESRGAN/releases/download/v0.2.5.0/realesr-general-x4v3.pth |
| SHA-256 of the source `.pth` | `8dc7edb9ac80ccdc30c3a5dca6616509367f05fbc184ad95b731f05bece96292` |
| License text | https://github.com/xinntao/Real-ESRGAN/blob/v0.2.5.0/LICENSE (SHA-256 `4a699ec4863d96a91fc265948a0c90033f7e8735d515524dcf3444736406e0c2`) |
| Result `realesr-general-x4v3.onnx` | 2 438 245 bytes, SHA-256 `8c666804b75134fa293d0833c31dd5801ab271ddbc6ba651c20207fcedbb3a80` |
| In the studio | `vendor/realesrgan/realesr-general-x4v3.onnx.js` (the same bytes as base64 text; checked against the SHA-256 above before use) |
| Input / output | `input` [1, 3, H, W] RGB 0..1 → `output` [1, 3, 4H, 4W]; ONNX opset 17 |

Why this model: small (2.4 MB), fast (a 256 × 256 texture takes well under a
second on a graphics card), general purpose (trained on real-world images with
mixed degradations, so it copes with compressed game textures), and its
license allows passing it on.

### How it was made

1. Download the `.pth` from the official release above and check its SHA-256.
2. In a throw-away Python virtual environment **outside the repository**
   install `torch` (CPU) and `onnx`, then run

   ```
   python -I scripts/convert-realesr-general-x4v3.py realesr-general-x4v3.pth realesr-general-x4v3.onnx tools/texture-studio/tests/fixtures/realesr-general-x4v3.ref.json
   ```

   The script reads the weights with `torch.load(..., weights_only=True)`
   (tensors only, no pickled code is run), writes the network directly with
   the ONNX helper API (no tracing), stores the weights as float16 (as the
   project's own inference uses half precision) with Cast nodes so the model
   takes and returns float32, compares the ONNX model with the PyTorch network
   (max. difference 2e-6) and writes a small reference output for the unit
   tests. Delete the virtual environment afterwards.
3. `node scripts/vendor-model.js realesr-general-x4v3.onnx LICENSE` writes
   `vendor/realesrgan/` (model script, license, `vendor.json` with all
   hashes); `--check` verifies the committed files.

Used for the conversion (19 Dec 2026): Python 3.13, torch 2.16.0+cpu,
onnx 1.24.0, numpy 2.5.5. The conversion is deterministic: the same `.pth`
gives the same `.onnx` bytes.

## Own models

What the studio runs, where to find models and what to look for is in the
studio (**Models › Where to get models…**) and in the README (section
"Upscale inside the studio"). In short: single-file `.onnx`, one RGB image
input, 2× or 4×, made of convolutions (ESRGAN / Real-ESRGAN / Compact and
similar). `.pth` / `.pt` / `.safetensors` files are never read by the studio;
convert them outside (for example with chaiNNer or PyTorch's ONNX export).
Imported models stay in the browser (IndexedDB) and are listed with name,
scale, size and SHA-256.
