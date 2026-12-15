#ifndef I76_LIFT_ABI_H
#define I76_LIFT_ABI_H
#include <stdint.h>
#define LIFT_MAX_ARGS 16u
#define LIFT_MAX_BYTES 16384u
typedef struct LiftRegs {
    uint32_t eax,ebx,ecx,edx,esi,edi,ebp,esp,flags;
    /* FXSAVE x87: CW, SW (including TOP), abridged physical tag, ST0 80 bits. */
    uint32_t cw,sw,tag,st[24];
} LiftRegs;
typedef struct LiftByte { uint32_t address,value; } LiftByte;
typedef struct LiftIndirect { uint32_t site,target; } LiftIndirect;
typedef struct LiftExt {
    uint32_t pc,argc,args[LIFT_MAX_ARGS];
    LiftRegs entry,leave;
} LiftExt;
#endif
