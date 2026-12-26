# Multi-stage container image building BOTH zero-CUDA-header libopenvgpu.so AND static open-vgpu-k8s-plugin.
FROM gcc:13-bookworm AS shim-builder
WORKDIR /src
COPY shim/ shim/
RUN sh shim/build.sh /out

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
