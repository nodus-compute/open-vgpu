# Multi-stage container image building BOTH zero-CUDA-header libopenvgpu.so AND static open-vgpu-k8s-plugin.
FROM debian:bullseye-slim AS shim-builder
RUN apt-get update && apt-get install -y --no-install-recommends gcc libc6-dev binutils && rm -rf /var/lib/apt/lists/*
WORKDIR /src
COPY shim/ shim/
RUN sh shim/build.sh /out && \
    if objdump -T /out/libopenvgpu.so | grep -E 'GLIBC_2\.(3[2-9]|[4-9][0-9])'; then \
      echo "ERROR: libopenvgpu.so links glibc > 2.31 symbols (breaks Ubuntu 20.04)" >&2; exit 1; \
    fi

FROM golang:1.26-bookworm AS go-builder
ENV GOTOOLCHAIN=auto
WORKDIR /src
COPY integrations/k8s-device-plugin/ .
RUN CGO_ENABLED=0 GOOS=linux go build -ldflags="-s -w" -o /out/open-vgpu-k8s-plugin ./cmd/open-vgpu-k8s-plugin

FROM debian:bookworm-slim
# The NVIDIA runtime only injects nvidia-smi into containers that ask for a GPU.
ENV NVIDIA_VISIBLE_DEVICES=all
ENV NVIDIA_DRIVER_CAPABILITIES=utility
RUN mkdir -p /opt/open-vgpu/lib /etc/cdi
COPY --from=shim-builder /out/libopenvgpu.so /opt/open-vgpu/lib/libopenvgpu.so
COPY --from=go-builder /out/open-vgpu-k8s-plugin /usr/local/bin/open-vgpu-k8s-plugin
ENTRYPOINT ["/usr/local/bin/open-vgpu-k8s-plugin"]
