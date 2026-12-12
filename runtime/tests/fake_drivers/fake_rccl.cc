/* SPDX-License-Identifier: Apache-2.0
 * ABI-faithful mock librccl.so for dlopen contract verification ONLY.
 */
#include <atomic>
#include <cstdint>
#include <cstring>
#include <new>

namespace {
struct NcclUniqueId { char internal[128]; };
struct FakeComm { int rank; int world; bool aborted; };
std::atomic<uint32_t> g_abort_calls{0};
}

extern "C" {

uint32_t fake_rccl_abort_calls(void) { return g_abort_calls.load(); }

int ncclGetUniqueId(NcclUniqueId *uid) {
    if (!uid) return 1;
    std::memset(uid->internal, 0x3C, sizeof(uid->internal));
    return 0;
}

int ncclCommInitRank(void **comm, int nranks, NcclUniqueId, int myrank) {
    if (!comm || nranks <= 0 || myrank < 0 || myrank >= nranks) return 1;
    *comm = new (std::nothrow) FakeComm{myrank, nranks, false};
    return *comm ? 0 : 2;
}

int ncclAllReduce(const void *sendbuf, void *recvbuf, size_t count, int dtype,
                  int, void *comm, void *) {
    if (!sendbuf || !recvbuf || !comm) return 1;
    auto *c = reinterpret_cast<FakeComm *>(comm);
    if (c->aborted) return 1;
    const size_t elem = (dtype == 7) ? 4 : (dtype == 6 || dtype == 9) ? 2 : 1;
    if (sendbuf != recvbuf) std::memcpy(recvbuf, sendbuf, count * elem);
    return 0;
}

int ncclCommAbort(void *comm) {
    if (!comm) return 1;
    auto *c = reinterpret_cast<FakeComm *>(comm);
    c->aborted = true;
    g_abort_calls.fetch_add(1);
    delete c;
    return 0;
}

int ncclCommDestroy(void *comm) {
    delete reinterpret_cast<FakeComm *>(comm);
    return 0;
}

}  // extern "C"
