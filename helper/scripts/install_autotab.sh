#!/usr/bin/env bash
# Installs the second-generation auto-tab (beat tracking + note model) into the helper's venv.
# Basic Pitch is installed without its TensorFlow dependency (no TensorFlow wheels for this Python);
# it runs its bundled ONNX model through onnxruntime instead. Beat This! downloads its model
# (~77 MB, from the authors' server at JKU Linz) the first time it runs.
set -euo pipefail
cd "$(dirname "$0")/.."
UV="$(command -v uv || echo "$HOME/.local/bin/uv")"
"$UV" pip install --python .venv/bin/python beat-this onnxruntime scipy librosa resampy pretty-midi mir-eval
"$UV" pip install --python .venv/bin/python --no-deps basic-pitch
.venv/bin/python -c "from basshopper_helper import bassline; print('auto-tab v2 ready' if bassline.available() else 'auto-tab v2 NOT available')"
