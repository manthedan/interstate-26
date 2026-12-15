#ifndef I76_NATIVE_LIFT_H
#define I76_NATIVE_LIFT_H
#define LIFT_HAS_DEFINED_FLAGS 1
#include "guest_mem.h"
#include "lift_abi.h"
typedef struct NativeEffects {
    uint32_t count;
    LiftByte *bytes;
} NativeEffects;
typedef struct NativeCall {
    GuestMem *g;
    LiftRegs r;
    uint32_t args[LIFT_MAX_ARGS];
    const LiftExt *ext;
    const NativeEffects *effects;
    const LiftIndirect *indirect;
    uint32_t next,used,stack_low;
    uint32_t nindirect,indirect_used,indirect_required;
    uint32_t flags_defined; /* Replay metadata, not wire data. */
    uint32_t trans_host; /* Shadow replay first pass: hardware transcendental values/status. */
    uint32_t trans_matched,trans_attributed; /* Host-shadow diagnostics, never wire data. */
} NativeCall;
void n_ext(NativeCall *,uint32_t pc,const uint32_t *args,uint32_t argc);
int n_dispatch(uint32_t,NativeCall *);
struct Cpu;
void cpu_import(struct Cpu *,uint32_t,uint32_t);
#endif
