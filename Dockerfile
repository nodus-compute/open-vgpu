# SPDX-License-Identifier: Apache-2.0
# Multi-stage build producing the open-vgpu runtime image referenced by
# charts/open-vgpu: libopenvgpu.so + libnodus_interpose.so (C/C++, zero CUDA
# headers), the classic Kubernetes Device Plugin, and the DRA driver (Go).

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

FROM gcr.io/distroless/cc-debian12
COPY --from=go-build /out/open-vgpu-k8s-plugin /usr/local/bin/open-vgpu-k8s-plugin
COPY --from=go-build /out/nodus-dra-driver /usr/local/bin/nodus-dra-driver
COPY --from=runtime-build /src/runtime/build/libnodus_interpose.so /opt/open-vgpu/lib/libnodus_interpose.so
COPY --from=runtime-build /src/runtime/build/libopen_vgpu.so /opt/open-vgpu/lib/libopen_vgpu.so
COPY --from=runtime-build /src/shim/build/libopenvgpu.so /opt/open-vgpu/lib/libopenvgpu.so
ENTRYPOINT ["/usr/local/bin/open-vgpu-k8s-plugin"]
