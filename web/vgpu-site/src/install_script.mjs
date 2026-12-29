// Canonical POSIX /bin/sh installer served at GET https://vgpu.nodus-compute.ai/install.sh
// Synced with repository root install.sh and configured with resilient GitHub archive fallback.

export const INSTALL_SH = `#!/bin/sh
# One-line installer for open-vgpu (Apache-2.0 Open-Source Core by Nodus Compute).
# Usage:
#   curl -fsSL https://vgpu.nodus-compute.ai/install.sh | sh
# Fallback:
#   curl -fsSL https://raw.githubusercontent.com/nodus-compute/open-vgpu/main/install.sh | bash
set -eu

SITE_URL="\${OPEN_VGPU_SITE_URL:-https://vgpu.nodus-compute.ai}"
REPO="\${OPEN_VGPU_REPO:-nodus-compute/open-vgpu}"
REF="\${OPEN_VGPU_REF:-main}"
PREFIX="\${OPEN_VGPU_PREFIX:-/opt/open-vgpu}"
STATE_DIR="\${OPEN_VGPU_STATE_DIR:-/var/lib/open-vgpu}"
BIN_DIR="\${OPEN_VGPU_BIN_DIR:-/usr/local/bin}"
PRIMARY_TARBALL_URL="\${OPEN_VGPU_TARBALL_URL:-https://github.com/\$REPO/archive/refs/heads/\$REF.tar.gz}"
FALLBACK_TARBALL_URL="https://codeload.github.com/\$REPO/tar.gz/refs/heads/\$REF"

if ! command -v python3 >/dev/null 2>&1; then
  echo "Error: python3 (3.10+) is required." >&2
  exit 1
fi

if ! command -v curl >/dev/null 2>&1; then
  echo "Error: curl is required to download open-vgpu." >&2
  exit 1
fi

TMPDIR=\$(mktemp -d)
trap 'rm -rf "\$TMPDIR"' EXIT INT TERM

echo "Downloading open-vgpu (\$REF) via \$SITE_URL (source: github.com/\$REPO)..."
if ! curl -fsSL "\$PRIMARY_TARBALL_URL" -o "\$TMPDIR/open-vgpu.tar.gz" 2>/dev/null; then
  echo "Primary archive URL unavailable; retrying via codeload.github.com..." >&2
  curl -fsSL "\$FALLBACK_TARBALL_URL" -o "\$TMPDIR/open-vgpu.tar.gz"
fi

SRC_DIR="\$TMPDIR/src"
mkdir -p "\$SRC_DIR"
tar --strip-components=1 -xzf "\$TMPDIR/open-vgpu.tar.gz" -C "\$SRC_DIR"

mkdir -p "\$TMPDIR/dist"
python3 -c "import sys; sys.path.insert(0, '\$SRC_DIR'); import build_backend; print(build_backend.build_wheel('\$TMPDIR/dist'))" >/dev/null
WHEEL=\$(ls -t "\$TMPDIR"/dist/open_vgpu-*.whl | head -n 1)

SUDO=""
if [ "\$(id -u)" -ne 0 ] && command -v sudo >/dev/null 2>&1; then
  SUDO="sudo"
fi

\$SUDO python3 "\$SRC_DIR/tools/install.py" install \\
  --wheel "\$WHEEL" \\
  --prefix "\$PREFIX" \\
  --state-dir "\$STATE_DIR"

if command -v gcc >/dev/null 2>&1 && [ -f "\$SRC_DIR/shim/build.sh" ]; then
  \$SUDO mkdir -p "\$PREFIX/shim"
  \$SUDO cp -R "\$SRC_DIR/shim/"* "\$PREFIX/shim/"
  \$SUDO sh "\$PREFIX/shim/build.sh" "\$PREFIX/shim/build"
  \$SUDO mkdir -p "\$PREFIX/lib"
  \$SUDO cp "\$PREFIX/shim/build/libopenvgpu.so" "\$PREFIX/lib/libopenvgpu.so"
else
  echo "Warning: gcc not found, libopenvgpu.so was not built; memory caps will not apply." >&2
fi

\$SUDO mkdir -p "\$BIN_DIR"
\$SUDO ln -sf "\$PREFIX/current/bin/open-vgpu" "\$BIN_DIR/open-vgpu"
\$SUDO ln -sf "\$PREFIX/current/bin/vgpu" "\$BIN_DIR/vgpu"

echo ""
echo "Installed open-vgpu -> \$BIN_DIR/open-vgpu (alias: vgpu)"
echo "★ Star on GitHub:   https://github.com/\$REPO"
echo "Quickstart:         open-vgpu quickstart"
echo "Migration Guides:   \$SITE_URL/guides"
echo "Live Fleet Console: \$SITE_URL/fleet"
echo "Docs & Privacy:     \$SITE_URL/telemetry"
`;
