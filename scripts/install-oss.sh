#!/bin/sh
# Local checkout installer for open-vgpu (Apache-2.0 Open-Source Core).
# Installs into /opt/open-vgpu and links /usr/local/bin/open-vgpu on PATH.
set -eu

PREFIX="${OPEN_VGPU_PREFIX:-/opt/open-vgpu}"
STATE_DIR="${OPEN_VGPU_STATE_DIR:-/var/lib/open-vgpu}"
WHEEL="${1:-}"

if [ -z "$WHEEL" ]; then
  HERE=$(cd "$(dirname "$0")/.." && pwd)
  echo "Building open-vgpu wheel from $HERE..."
  mkdir -p "$HERE/dist"
  python3 -c "import sys; sys.path.insert(0, '$HERE'); import build_backend; print(build_backend.build_wheel('$HERE/dist'))" >/dev/null
  WHEEL=$(ls -t "$HERE"/dist/open_vgpu-*.whl | head -n 1)
fi

if [ ! -f "$WHEEL" ]; then
  echo "Wheel not found: $WHEEL" >&2
  exit 1
fi

python3 "$(dirname "$0")/../tools/install.py" install \
  --wheel "$WHEEL" \
  --prefix "$PREFIX" \
  --state-dir "$STATE_DIR"

ln -sf "$PREFIX/current/bin/open-vgpu" /usr/local/bin/open-vgpu
ln -sf "$PREFIX/current/bin/vgpu" /usr/local/bin/vgpu
echo "Installed open-vgpu -> /usr/local/bin/open-vgpu (alias: vgpu)"
echo "Run: open-vgpu quickstart"
