#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
python3 -m venv .venv
.venv/bin/python -m pip install -r requirements.txt
npm ci
if [[ "${1:-}" != "--skip-download" ]]; then
    .venv/bin/python scripts/fetch-runtime.py
fi
mkdir -p roms
if [[ ! -e .env ]]; then
    sed -e 's@\.venv/Scripts/python\.exe@.venv/bin/python@' \
        -e 's@mgba_libretro\.dll@mgba_libretro.so@' .env.example > .env
    chmod 600 .env
fi
printf 'Add your GBA cartridge dump to roms and edit .env.\n'
