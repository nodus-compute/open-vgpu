# Multi-stage container image for ghcr.io/nodus-compute/open-vgpu
# Compiles the zero-CUDA-header C11 interposition shim (libopenvgpu.so) and
# installs the zero-dependency Python 3.10+ CLI via tools/install.py.
FROM debian:bookworm-slim AS builder

RUN apt-get update && \
    apt-get install -y --no-install-recommends gcc libc6-dev python3 && \
    rm -rf /var/lib/apt/lists/*

WORKDIR /src
COPY pyproject.toml build_backend.py README.md LICENSE PROVENANCE.json ./
COPY shim/ shim/
COPY src/ src/
COPY tools/install.py tools/install.py

RUN mkdir -p /tmp/out /tmp/dist && \
    gcc -std=c11 -O2 -fPIC -shared \
      -fvisibility=hidden -U_FORTIFY_SOURCE -D_FORTIFY_SOURCE=2 \
      -fstack-protector-strong -Wformat -Wformat-security \
      -Wl,-Bsymbolic-functions -Wl,--no-undefined \
      -Wl,-z,relro,-z,now -Wl,-z,noexecstack \
      -o /tmp/out/libopenvgpu.so shim/openvgpu.c -ldl -lpthread && \
    chmod 0755 /tmp/out/libopenvgpu.so && \
    WHEEL_NAME="$(python3 -c 'import build_backend; print(build_backend.build_wheel("/tmp/dist"))')" && \
    python3 tools/install.py install \
      --wheel "/tmp/dist/${WHEEL_NAME}" \
      --prefix /opt/open-vgpu \
      --state-dir /var/lib/open-vgpu && \
    mkdir -p /opt/open-vgpu/lib && \
    install -m 0755 /tmp/out/libopenvgpu.so /opt/open-vgpu/lib/libopenvgpu.so

FROM debian:bookworm-slim

RUN apt-get update && \
    apt-get install -y --no-install-recommends python3 ca-certificates && \
    rm -rf /var/lib/apt/lists/*

ENV NVIDIA_VISIBLE_DEVICES=all
ENV NVIDIA_DRIVER_CAPABILITIES=compute,utility
ENV OPEN_VGPU_STATE_DIR=/var/lib/open-vgpu

COPY --from=builder /opt/open-vgpu /opt/open-vgpu
COPY LICENSE /opt/open-vgpu/LICENSE

RUN install -d -m 0700 /var/lib/open-vgpu && \
    ln -sf /opt/open-vgpu/current/bin/open-vgpu /usr/local/bin/open-vgpu && \
    ln -sf /opt/open-vgpu/current/bin/vgpu /usr/local/bin/vgpu && \
    test -f /opt/open-vgpu/lib/libopenvgpu.so && \
    /usr/local/bin/open-vgpu --version

ENTRYPOINT ["/usr/local/bin/open-vgpu"]
CMD ["--help"]
