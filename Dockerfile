# SPDX-License-Identifier: Apache-2.0
# Multi-stage build producing the open-vgpu runtime image referenced by
# charts/open-vgpu: libopenvgpu.so + libnodus_interpose.so (C/C++, zero CUDA
# headers), the Kubernetes Device Plugin gRPC daemon, and the DRA driver (Go).

FROM golang:1.26-bookworm AS go-build
WORKDIR /src
COPY integrations/k8s-device-plugin/ ./integrations/k8s-device-plugin/
COPY integrations/dra-driver/ ./integrations/dra-driver/
COPY runtime/ ./runtime/
RUN cd runtime && make all
RUN cd integrations/k8s-device-plugin && CGO_ENABLED=0 go build -o /out/open-vgpu-k8s-plugin ./cmd/open-vgpu-k8s-plugin
RUN cd integrations/dra-driver && CGO_ENABLED=1 go build -o /out/nodus-dra-driver .

FROM debian:bookworm-slim AS runtime-build
WORKDIR /src
RUN apt-get update && apt-get install -y --no-install-recommends build-essential && rm -rf /var/lib/apt/lists/*
COPY runtime/ ./runtime/
COPY shim/ ./shim/
RUN cd runtime && make all
RUN sh shim/build.sh shim/build
RUN mkdir -p /staged/lib && \
    cp /src/runtime/build/libnodus_interpose.so /staged/lib/libnodus_interpose.so && \
    cp /src/runtime/build/libopen_vgpu.so /staged/lib/libopen_vgpu.so && \
    cp /src/shim/build/libopenvgpu.so /staged/lib/libopenvgpu.so && \
    ln -sf libopen_vgpu.so /staged/lib/libopen_vgpu.so.1 && \
    ln -sf libnodus_interpose.so /staged/lib/libnodus_interpose.so.1

FROM gcr.io/distroless/cc-debian12
COPY --from=go-build /out/open-vgpu-k8s-plugin /usr/local/bin/open-vgpu-k8s-plugin
COPY --from=go-build /out/nodus-dra-driver /usr/local/bin/nodus-dra-driver
# Stage libraries outside /opt/open-vgpu/lib so the DaemonSet initContainer can
# atomically install them onto the host's /opt/open-vgpu/lib hostPath volume.
COPY --from=runtime-build /staged/lib/ /usr/share/open-vgpu/lib/
ENTRYPOINT ["/usr/local/bin/open-vgpu-k8s-plugin"]
