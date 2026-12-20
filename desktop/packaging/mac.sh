#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/../.."
.venv/bin/python -m PyInstaller --clean --noconfirm --name jm-worker --onedir --distpath build/mac-python \
  --workpath build/pyinstaller --specpath build --paths src --collect-all curl_cffi --collect-all Crypto \
  --collect-data certifi --log-level WARN desktop/engine/worker.py
build/mac-python/jm-worker/jm-worker --self-test
.venv/bin/python - <<'PY'
from pathlib import Path
from importlib.metadata import distribution
from shutil import copy2
import sysconfig
dest = Path("build/mac-python/jm-worker/licenses")
dest.mkdir(exist_ok=True)
for name in ("certifi", "cffi", "curl_cffi", "pillow", "pycparser", "pycryptodome", "pyyaml", "setuptools"):
    dist = distribution(name)
    for entry in dist.files:
        if ".dist-info/licenses/" in str(entry):
            target = dest / name / Path(*entry.parts[2:])
            target.parent.mkdir(parents=True, exist_ok=True)
            copy2(entry.locate(), target)
license = Path(sysconfig.get_path("stdlib")) / "LICENSE.txt"
if license.is_file():
    copy2(license, dest / "Python.txt")
PY
