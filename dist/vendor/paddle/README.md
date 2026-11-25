# Local browser OCR assets

Invoice pages are processed locally in a module worker. No invoice content is sent to an OCR service.

- Guten OCR browser/common 1.4.9: MIT, https://github.com/gutenye/ocr
- PP-OCRv4 detection/recognition and dictionary, distributed by @gutenye/ocr-models 1.4.2: PaddleOCR Apache-2.0, https://github.com/PaddlePaddle/PaddleOCR
- ONNX Runtime Web 1.31.1: MIT, https://github.com/microsoft/onnxruntime
- OpenCV.js @techstark/opencv-js 4.9.0-release.3: Apache-2.0
- js-clipper 1.0.1: Boost Software License 1.0; embedded JSBN by Tom Wu: its included license. Copyright notices are retained in `NOTICE-js-clipper`.
- tiny-invariant 1.3.3: MIT. Additional licenses for bundled flatbuffers, long and protobufjs are included alongside this file.

`worker.js` is a browser vendor bundle built from `scripts/ocr-worker-entry.js`. The wrapper uses OffscreenCanvas, one WASM thread, and an optional title crop. Model weights are unchanged; these assets are pretrained and have not been trained on private invoices.

To rebuild: install the pinned dependencies from `scripts/ocr-build/package.json` in that directory, then run `node scripts/build-ocr.mjs`. The existing static site requires no build or npm dependencies at runtime. Keep the included licenses alongside the assets. Asset hashes are recorded in `SHA256SUMS`.
