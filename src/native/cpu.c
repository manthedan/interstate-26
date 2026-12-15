#include "cpu.h"
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
void cpu_fail(const char *why,uint32_t pc) { fprintf(stderr,"native lift: %s pc=%08x\n",why,pc);abort(); }
/* 0049c0c9's EBP load is overwritten on the next loop iteration or restored
 * by POP EBP; no intervening use/call. Its scratch input is intentionally
 * excluded from capture. Keep non-stack reads strict and do not seed memory. */
/* Capture excludes the callee's private stack byte by byte (core.c), so a
 * store straddling entry_sp must be split the same way. */
static void store_bytes(Cpu *c,uint32_t a,const uint8_t *b,unsigned n) {
#ifdef I76_PLAYABLE
    g_write(c->call->g,a,b,n);
#else
    uint64_t end=(uint64_t)a+n;GuestMem *g=c->call->g;
#ifdef I76_GUEST_FAST
    if(n && a>=c->stack_low && end<=c->entry_sp) {
        if(!g_store_fast(g,a,b,n,0)) g_seed(g,a,b,n);
        return;
    }
    if(n && end<=UINT64_C(0x100000000) && (end<=c->stack_low || a>=c->entry_sp)) {
        g_write_inline(g,a,b,n);return;
    }
#else
    if(a>=c->stack_low && end<=c->entry_sp) { g_seed(g,a,b,n);return; }
    if(end<=UINT64_C(0x100000000) && (end<=c->stack_low || a>=c->entry_sp)) { g_write(g,a,b,n);return; }
#endif
    /* Only boundary-straddling or wrapping stores need byte classification. */
    for(unsigned i=0;i<n;i++) {
        uint32_t at=a+i;
        if(at>=c->stack_low && at<c->entry_sp) g_seed(g,at,b+i,1);
        else g_write(g,at,b+i,1);
    }
#endif
}
uint32_t dead_scratch_read(Cpu *c,uint32_t a,unsigned n) {
    if(!c->call->g->stack_end && a>=c->stack_low && (uint64_t)a+n<=c->entry_sp) return 0;
    return cr(c,a,n);
}
/* 00495443/00495452 read DWORD after FSTCW initialized only WORD. The high
 * half is private scratch, discarded before any branch or observable use;
 * retain the live control word without initializing unrelated stack bytes. */
uint32_t control_scratch_read(Cpu *c,uint32_t a) {
    if(!c->call->g->stack_end && a>=c->stack_low && (uint64_t)a+4<=c->entry_sp) return cr(c,a,2);
    return cr(c,a,4);
}
#ifndef I76_PLAYABLE
#ifdef I76_GUEST_FAST
void cw_slow(Cpu *c,uint32_t a,uint32_t v,unsigned n) {
#else
void cw(Cpu *c,uint32_t a,uint32_t v,unsigned n) {
#endif
    uint8_t b[4];
    if(n>4) cpu_fail("integer write width",a);
    for(unsigned i=0;i<n;i++) b[i]=(uint8_t)(v>>(8*i));
    store_bytes(c,a,b,n);
}
#endif
/* FLDCW/FNSTCW of all 65536 words on this host: out = (in & 0x1F7F) | 0x0040.
 * Bit 6 is forced on. Bit 7 and bits 13-15 are forced off. */
static uint16_t cw_hardware(uint16_t w) { return (uint16_t)((w&0x1f7fu)|0x0040u); }
#if !defined(SOFT_X87) && !defined(FAST_X87)
X87Value cf(Cpu *c,uint32_t a,unsigned n) {
    X87Value v; uint16_t status;
    if(n==10) { uint8_t b[10];g_read(c->call->g,a,b,10);return fdecode(b); }
    if(n==4) { float f=g_f32(c->call->g,a); __asm__ volatile("fnclex; flds %2; fnstsw %1; fstpt %0":"=m"(v),"=am"(status):"m"(f):"st"); }
    else if(n==8) { double d=g_f64(c->call->g,a); __asm__ volatile("fnclex; fldl %2; fnstsw %1; fstpt %0":"=m"(v),"=am"(status):"m"(d):"st"); }
    else { cpu_fail("float width",a);return 0; }
    c->sw|=status&0x3fu;
    return v;
}
void cs(Cpu *c,uint32_t a,X87Value v,unsigned n) {
    uint8_t b[10];uint16_t status;
    if(n==10) { fencode(b,v);store_bytes(c,a,b,10);c->sw&=~0x200u;return; }
    if(n==4) { float f; __asm__ volatile("fnclex; fldt %2; fstps %0; fnstsw %1":"=m"(f),"=am"(status):"m"(v):"st");memcpy(b,&f,4); }
    else if(n==8) { double d; __asm__ volatile("fnclex; fldt %2; fstpl %0; fnstsw %1":"=m"(d),"=am"(status):"m"(v):"st");memcpy(b,&d,8); }
    else { cpu_fail("float store width",a);return; }
    c->sw=(c->sw&~0x200u)|(status&0x23fu);
    store_bytes(c,a,b,n);
}
#elif defined(SOFT_X87)
#include "cpu_soft.inc"
#endif
uint32_t shift(Cpu *c,uint32_t v,uint32_t count,unsigned bits,int arithmetic) {
    if(bits!=8 && bits!=16 && bits!=32) cpu_fail("shift width",bits);
    uint32_t mask=bits==32?UINT32_MAX:((1u<<bits)-1),sign=1u<<(bits-1);
    v&=mask;count&=31;
    if(!count) return v;
    c->flags_defined=(c->flags_defined&~0x8d5u)|0xc4u|
        ((arithmetic || count<bits)?1u:0u)|(count==1?0x800u:0u);
    uint32_t before=v,carry;
    if(arithmetic) {
        carry=count<bits?((v>>(count-1))&1):!!(v&sign);
        if(count>=bits) v=(v&sign)?mask:0;
        else if(v&sign) v=(v>>count)|(mask<<(bits-count));
        else v>>=count;
        v&=mask;
    } else {
        carry=count<=bits?((v>>(count-1))&1):0;
        v=count>=bits?0:v>>count;
    }
    uint32_t p=v&255;p^=p>>4;p^=p>>2;p^=p>>1;
    uint32_t over=count==1 && !arithmetic && (before&sign);
    c->flags=(c->flags&~0x8d5u)|carry|((!(p&1))<<2)|((v==0)<<6)|((v&sign)?128:0)|(over?0x800u:0);
    return v;
}
uint32_t cpu_condition(Cpu *c,unsigned condition_code) {
    uint32_t cf=c->flags&1u,pf=(c->flags>>2)&1u,zf=(c->flags>>6)&1u;
    uint32_t sf=(c->flags>>7)&1u,of=(c->flags>>11)&1u,result;
    switch(condition_code) {
    case 0: result=of;break;
    case 2: result=cf;break;
    case 4: result=zf;break;
    case 6: result=cf|zf;break;
    case 8: result=sf;break;
    case 10: result=pf;break;
    case 12: result=sf^of;break;
    case 14: result=zf|(sf^of);break;
    default:
        if(condition_code>15) cpu_fail("condition code",condition_code);
        result=!cpu_condition(c,condition_code-1);break;
    }
    return result;
}
void cpu_string(Cpu *c,unsigned width,int is_stos,int repeat) {
    if(width!=1 && width!=2 && width!=4) cpu_fail("string width",width);
    uint32_t count=repeat?c->r[CX]:1;
    uint32_t step=(c->flags&0x400u)?0u-width:width;
    while(count--) {
        uint32_t value=is_stos?c->r[AX]:cr(c,c->r[SI],width);
        cw(c,c->r[DI],value,width);
        if(!is_stos) c->r[SI]+=step;
        c->r[DI]+=step;
        if(repeat) c->r[CX]--;
    }
}
void cpu_scas(Cpu *c,unsigned width,int equal) {
    if(width!=1 && width!=2 && width!=4) cpu_fail("SCAS width",width);
    uint32_t step=(c->flags&0x400u)?0u-width:width;
    while(c->r[CX]) {
        (void)alu(c,c->r[AX],cr(c,c->r[DI],width),width*8,1);
        c->r[DI]+=step;c->r[CX]--;
        if(!!(c->flags&64)!=equal) break;
    }
}
/* REPE/REPZ CMPS. ECX 0 leaves flags, ESI, and EDI alone. Each step compares
 * DS:[ESI] with ES:[EDI] (flat here), writes the subtraction flags, then
 * steps both pointers and ECX. Stop when ECX hits 0 or ZF is clear. */
void cpu_cmps(Cpu *c,unsigned width) {
    if(width!=1 && width!=2 && width!=4) cpu_fail("CMPS width",width);
    uint32_t step=(c->flags&0x400u)?0u-width:width;
    while(c->r[CX]) {
        (void)alu(c,cr(c,c->r[SI],width),cr(c,c->r[DI],width),width*8,1);
        c->r[SI]+=step;c->r[DI]+=step;c->r[CX]--;
        if(!(c->flags&64u)) break;
    }
}
/* SDM: a zero source leaves the destination undefined, and CF/PF/AF/SF/OF are
 * undefined either way. This Zen 2 keeps the destination when the source is 0
 * and preserves every flag except ZF. ZF is 1 iff the source is 0. */
void cpu_bsf(Cpu *c,unsigned dest,uint32_t src) {
    if(dest>7u) cpu_fail("BSF register",dest);
    if(src) { c->r[dest]=(uint32_t)__builtin_ctz(src);c->flags&=~0x40u; }
    else c->flags|=0x40u;
    c->flags_defined=(c->flags_defined&~0x8d5u)|0x40u;
}
uint32_t cpu_rol8_1(Cpu *c,uint32_t value) {
    uint32_t before=value&0xffu,result=((before<<1)|(before>>7))&0xffu;
    uint32_t carry=before>>7;
    c->flags=(c->flags&~0x801u)|carry|((((result>>7)^carry)&1u)<<11);
    c->flags_defined|=0x801u;
    return result;
}
void cpu_sahf(Cpu *c) {
    c->flags=(c->flags&~0xd5u)|((c->r[AX]>>8)&0xd5u);
    c->flags_defined|=0xd5u;
}
void cpu_leave(Cpu *c) { c->r[SP]=c->r[BP];c->r[BP]=pop(c); }
/* PORT DECISION: SNP registers and context record no FS base, and nitro.exe
 * only uses fs:[0], the SEH ExceptionList. CPU_FS_BASE is one page at
 * 0x6FE00000, in the hole between the loader arena (ends 0x60000000) and
 * the frame stack (0x70000000). It misses the image, both frame arenas,
 * and the synthetic IAT. A metadata scan of the lift corpus found no
 * captured region in that hole. In non-frame profiles an absent slot reads as 0xFFFFFFFF and is
 * not written until the guest stores. Any other offset fails closed.
 * Exception dispatch is not modeled. */
uint32_t cpu_fs_load(Cpu *c,uint32_t offset,unsigned width) {
    if(offset||width!=4u) cpu_fail("fs offset",offset);
#ifdef I76_PLAYABLE
    return g_u32(c->call->g,CPU_FS_BASE);
#elif defined(I76_FRAME_OBSERVE)
    /* PORT DECISION lift39: frame parity and NON-PARITY own only fs:[0].
     * No initial head is known; a read before the first store stops. */
#ifndef I76_LIFT_PLAY_BUILD
    for(unsigned i=0;i<4;i++) if(!g_written(c->call->g,CPU_FS_BASE+i))
        cpu_fail("SEH head read before write",CPU_FS_BASE);
#endif
    return g_u32(c->call->g,CPU_FS_BASE);
#else
    if(!g_valid(c->call->g,CPU_FS_BASE)) return 0xffffffffu;
    return g_u32(c->call->g,CPU_FS_BASE);
#endif
}
void cpu_fs_store(Cpu *c,uint32_t offset,unsigned width,uint32_t value) {
    if(offset||width!=4u) cpu_fail("fs offset",offset);
    g_put_u32(c->call->g,CPU_FS_BASE,value);
}
void idiv32(Cpu *c,uint32_t d) {
    int32_t divisor=(int32_t)d;
    uint64_t bits=((uint64_t)c->r[DX]<<32)|c->r[AX];
    int64_t dividend;
    memcpy(&dividend,&bits,sizeof(dividend));
    if(!divisor || (dividend==INT64_MIN && divisor==-1)) cpu_fail("IDIV overflow",0);
    int64_t quotient=dividend/divisor;
    if(quotient<INT32_MIN || quotient>INT32_MAX) cpu_fail("IDIV overflow",0);
    c->r[AX]=(uint32_t)(int32_t)quotient;
    c->r[DX]=(uint32_t)(int32_t)(dividend%divisor);
    c->flags_defined&=~0x8d5u;
}
void cpu_ftol(Cpu *c) {
    X87Value value=st(c,0);uint64_t bits;
#ifdef SOFT_X87
    bits=soft_ftol(c,value);
#elif defined(FAST_X87)
    bits=fast_ftol(c,value);
#else
    uint16_t saved=(uint16_t)c->cw,chop=(uint16_t)((saved&~0xc00u)|0xc00u),status;
    int64_t result;
    /* FLDT reconstructs the emulated ST0. Clear only its host-side effects;
     * virtual sticky status is retained below, as it is by native FISTP. */
    __asm__ volatile("fldt %3; fnclex; fldcw %4; fistpq %0; fnstsw %1; fldcw %2"
                     : "=m"(result),"=am"(status):"m"(saved),"m"(value),"m"(chop):"st");
    c->sw=(c->sw&~0x200u)|(status&0x23fu);
    memcpy(&bits,&result,sizeof(bits));
#endif
    fpop(c);c->r[AX]=(uint32_t)bits;c->r[DX]=(uint32_t)(bits>>32);
}
/* FXAM classifies raw encodings without quieting an sNaN or raising IE. */
void fexam(Cpu *c) {
    uint32_t classification;
    uint8_t raw[10];uint64_t significand=0;fencode(raw,c->st[c->top]);
    for(unsigned i=0;i<8;i++) significand|=(uint64_t)raw[i]<<(8*i);
    unsigned sign=raw[9]>>7,exponent=((unsigned)raw[8]|((unsigned)raw[9]<<8))&0x7fffu;
    if(!(c->tag&(1u<<c->top))) classification=0x4100u;
    else {
        if(!exponent) classification=significand?0x4400u:0x4000u;
        else if(!(significand>>63)) classification=0;
        else if(exponent==0x7fffu)
            classification=significand==UINT64_C(0x8000000000000000)?0x500u:0x100u;
        else classification=0x400u;
    }
    /* C1 reports the retained physical sign even when the tag is empty. */
    c->sw=(c->sw&~0x4700u)|classification|(sign<<9);
}
/* x87 constants obey RC but ignore PC. Positive PI rounds down for RC=down/zero. */
void fldpi(Cpu *c) {
    uint32_t raw[3]={((c->cw>>10)&3u)==1u || ((c->cw>>10)&3u)==3u?
                     0x2168c234u:0x2168c235u,0xc90fdaa2u,0x4000u};
    fpush(c,fdecode(raw));
}
/* FINIT is FWAIT then FNINIT. An unmasked control word uses the existing
 * FWAIT contract, which is stricter than hardware: hardware traps only when
 * an exception is already pending. The FNINIT image is CW 0x037F, SW 0,
 * TOP 0, and an empty tag stack. SDM tag word 0xFFFF is this port's tag
 * mask 0. The eight data registers keep their raw contents, as on hardware
 * (snapshots compare them). HOST also resets the real x87; SOFT resets only
 * emulated state. */
void finit(Cpu *c) {
    if((c->cw&63u)!=63u) cpu_fail("unmasked x87 wait",0);
    c->cw=0x037fu;c->sw=0;c->top=0;c->tag=0;
    c->fip=0;c->foo=0;c->fcs=0;c->fop=0;c->fos=0;
#if !defined(SOFT_X87) && !defined(FAST_X87)
    __asm__ volatile("fninit":::"st","memory");
#endif
}
#if !defined(SOFT_X87) && !defined(FAST_X87)
X87Value fild(Cpu *c,uint32_t a,unsigned n) {
    X87Value v;uint16_t status;
    if(n==4) {
        int32_t i=(int32_t)cr(c,a,4);
        __asm__ volatile("fnclex; fildl %2; fnstsw %1; fstpt %0":"=m"(v),"=am"(status):"m"(i):"st");
    } else if(n==8) {
        int64_t i;g_read(c->call->g,a,&i,8);
        __asm__ volatile("fnclex; fildq %2; fnstsw %1; fstpt %0":"=m"(v),"=am"(status):"m"(i):"st");
    } else { cpu_fail("FILD width",a);return 0; }
    c->sw|=status&0x3fu;
    return v;
}
void fist(Cpu *c,uint32_t a,unsigned n) {
    X87Value v=st(c,0);uint16_t status;uint8_t b[8];
    if(n==4) {
        int32_t i;
        __asm__ volatile("fnclex; fldt %2; fistpl %0; fnstsw %1":"=m"(i),"=am"(status):"m"(v):"st");
        memcpy(b,&i,4);
    } else if(n==8) {
        int64_t i;
        __asm__ volatile("fnclex; fldt %2; fistpq %0; fnstsw %1":"=m"(i),"=am"(status):"m"(v):"st");
        memcpy(b,&i,8);
    } else { cpu_fail("FISTP width",a);return; }
    c->sw=(c->sw&~0x200u)|(status&0x23fu);
    store_bytes(c,a,b,n);
}
void floadcw(Cpu *c,uint32_t value) {
    uint16_t control=cw_hardware((uint16_t)value);
    if((control&63)!=63) cpu_fail("unmasked x87 exceptions are unsupported",0);
    c->cw=control;
    __asm__ volatile("fldcw %0"::"m"(control));
}
X87Value fop(Cpu *c,X87Value a,X87Value b,int op) {
    if(op==4 || op==5) { X87Value out[2];cpu_trans(c,op==4?b:a,op==4?a:b,op==4?4:0,0,out);return out[0]; }
    X87Value v;uint16_t status;
#define BIN(bytes) __asm__ volatile("fnclex; fldt %2; fldt %3; " bytes "; fnstsw %1; fstpt %0":"=m"(v),"=am"(status):"m"(a),"m"(b):"st")
    if(op==0) { BIN(".byte 0xde,0xc1"); }
    else if(op==1) { BIN(".byte 0xde,0xe9"); }
    else if(op==2) { BIN(".byte 0xde,0xc9"); }
    else if(op==3) { BIN(".byte 0xde,0xf9"); }
    else if(op==4) { BIN("fpatan"); }
    else if(op==5) { __asm__ volatile("fnclex; fldt %2; fsin; fnstsw %1; fstpt %0":"=m"(v),"=am"(status):"m"(a):"st"); }
    else if(op==8) { __asm__ volatile("fnclex; fldt %2; fsqrt; fnstsw %1; fstpt %0":"=m"(v),"=am"(status):"m"(a):"st"); }
    else {cpu_fail("x87 operation",0);return 0;}
#undef BIN
    unsigned status_mask=op==5?0x63fu:0x23fu;
    c->sw=(c->sw&~(op==5?0x600u:0x200u))|(status&status_mask);return v;
}
/* A memory arithmetic operand must reach the instruction without a separate
 * FLD: that would quiet an sNaN before x87 chooses the propagated payload. */
X87Value fmem(Cpu *c,X87Value a,uint32_t address,unsigned n,int op) {
    X87Value v;uint16_t status;
#define MEM(insn,suffix,b) __asm__ volatile("fnclex; fldt %2; " insn suffix " %3; fnstsw %1; fstpt %0":"=m"(v),"=am"(status):"m"(a),"m"(b):"st")
#define OPS(suffix,b) do { \
    switch(op) { \
    case 0: MEM("fadd",suffix,b);break; \
    case 1: MEM("fsub",suffix,b);break; \
    case 2: MEM("fmul",suffix,b);break; \
    case 3: MEM("fdiv",suffix,b);break; \
    case 6: MEM("fsubr",suffix,b);break; \
    case 7: MEM("fdivr",suffix,b);break; \
    default: cpu_fail("x87 memory operation",address);return 0; \
    } \
} while(0)
    if(n==4) { float b=g_f32(c->call->g,address);OPS("s",b); }
    else if(n==8) { double b=g_f64(c->call->g,address);OPS("l",b); }
    else { cpu_fail("x87 memory width",address);return 0; }
#undef OPS
#undef MEM
    c->sw=(c->sw&~0x200u)|(status&0x23fu);return v;
}
void fcmpmem(Cpu *c,X87Value a,uint32_t address,unsigned n) {
    uint16_t status;
#define CMP(suffix,b) __asm__ volatile("fnclex; fldt %1; fcom" suffix " %2; fnstsw %0; fstp %%st(0)":"=am"(status):"m"(a),"m"(b):"st")
    if(n==4) { float b=g_f32(c->call->g,address);CMP("s",b); }
    else if(n==8) { double b=g_f64(c->call->g,address);CMP("l",b); }
    else { cpu_fail("x87 compare width",address);return; }
#undef CMP
    c->sw=(c->sw&~0x4700u)|(status&0x473fu);
}
void fcmp(Cpu *c,X87Value a,X87Value b) {
    uint16_t status;
    __asm__ volatile("fnclex; fldt %2; fldt %1; fcompp; fnstsw %0":"=am"(status):"m"(a),"m"(b):"st");
    c->sw=(c->sw&~0x4700u)|(status&0x473fu);
}
/* Invalid and NaN remainder keep C0/C3 and clear C1/C2. Preload those bits so
 * the merged status word is not whatever the host FPU happened to hold.
 * FRNDINT replaces only C1; C0/C2/C3 and sticky exceptions stay in c->sw. */
static void host_remainder(Cpu *c,X87Value a,X87Value b,int nearest) {
    X87Value v;uint16_t status,cw=(uint16_t)c->cw;uint8_t env[28];
    uint16_t preset=(uint16_t)(c->sw&0x4700u);
    __asm__ volatile("fninit; fldcw %1; fnstenv %0":"=m"(env):"m"(cw):"memory");
    env[4]=(uint8_t)preset;env[5]=(uint8_t)(preset>>8);
    if(nearest)
        __asm__ volatile("fldenv %2; fldcw %3; fldt %5; fldt %4; fprem1; fnstsw %0; fstpt %1; fstp %%st(0)"
            :"=am"(status),"=m"(v):"m"(env),"m"(cw),"m"(a),"m"(b):"st","memory");
    else
        __asm__ volatile("fldenv %2; fldcw %3; fldt %5; fldt %4; fprem; fnstsw %0; fstpt %1; fstp %%st(0)"
            :"=am"(status),"=m"(v):"m"(env),"m"(cw),"m"(a),"m"(b):"st","memory");
    fst(c,0,v);
    c->sw=(c->sw&~0x4700u)|(status&0x473fu);
}
void fprem1(Cpu *c) { host_remainder(c,st(c,0),st(c,1),1); }
void fprem(Cpu *c) { host_remainder(c,st(c,0),st(c,1),0); }
void frndint(Cpu *c) {
    X87Value a=st(c,0),v;uint16_t status,cw=(uint16_t)c->cw;
    __asm__ volatile("fnclex; fldcw %3; fldt %2; frndint; fnstsw %0; fstpt %1"
        :"=am"(status),"=m"(v):"m"(a),"m"(cw):"st","memory");
    fst(c,0,v);
    c->sw=(c->sw&~0x200u)|(status&0x23fu);
}
void fscale(Cpu *c) {
    X87Value a=st(c,0),b=st(c,1),v;uint16_t status;
    __asm__ volatile("fnclex; fldt %3; fldt %2; fscale; fnstsw %0; fstpt %1; fstp %%st(0)"
        :"=am"(status),"=m"(v):"m"(a),"m"(b):"st","memory");
    fst(c,0,v);
    c->sw=(c->sw&~0x200u)|(status&0x23fu);
}
X87Value fzero(void) { return 0; }
X87Value fsign(X87Value v,int absolute) { return absolute?fabsl(v):-v; }
X87Value fdecode(const void *bytes) { X87Value v=0;memcpy(&v,bytes,10);return v; }
void fencode(void *bytes,X87Value v) { memcpy(bytes,&v,10); }
uint16_t fcontrol(uint16_t control) {
    uint16_t old;
    __asm__ volatile("fnstcw %0":"=m"(old));
    __asm__ volatile("fldcw %0"::"m"(control));
    return old;
}
#endif
uint32_t fsw(Cpu *c) { return (c->sw&~0x3800u)|(c->top<<11); }
/* Tag codes are physical, recomputed from the register encoding the way FSAVE
 * stores them: 0 valid, 1 zero (including -0), 2 special, 3 empty. A tag value
 * loaded by FRSTOR only selects empty versus occupied; the next FSAVE
 * recomputes it. Reserved header words are stored as 0xFFFF. */
static int x87_tag_code(const Cpu *c,unsigned phys) {
    if(!(c->tag&(1u<<phys))) return 3;
    uint8_t b[10];fencode(b,c->st[phys]);
    uint64_t sig=0;for(unsigned i=0;i<8;i++) sig|=(uint64_t)b[i]<<(8*i);
    unsigned exp=(unsigned)(b[8]|((unsigned)b[9]<<8))&0x7fffu;
    if(!exp && !sig) return 1;
    if(!exp || exp==0x7fffu || !(sig>>63)) return 2;
    return 0;
}
static void put16(uint8_t *p,uint16_t v) { p[0]=(uint8_t)v;p[1]=(uint8_t)(v>>8); }
static void put32(uint8_t *p,uint32_t v) {
    p[0]=(uint8_t)v;p[1]=(uint8_t)(v>>8);p[2]=(uint8_t)(v>>16);p[3]=(uint8_t)(v>>24);
}
static uint16_t get16(const uint8_t *p) { return (uint16_t)(p[0]|((unsigned)p[1]<<8)); }
static uint32_t get32(const uint8_t *p) {
    return (uint32_t)p[0]|((uint32_t)p[1]<<8)|((uint32_t)p[2]<<16)|((uint32_t)p[3]<<24);
}
void fnsave(Cpu *c,uint32_t address,int wait) {
    /* FSAVE is FWAIT then FNSAVE. Both reject an unmasked word before the
     * image is written; hardware FWAIT traps only when a flag is already pending.
     * fip/fcs/fop/foo/fos are stored as the translator left them (or as FRSTOR
     * loaded them and FNINIT cleared them). This path does not recompute them. */
    (void)wait;
    if((c->cw&63u)!=63u) cpu_fail("unmasked x87 wait",0);
    uint8_t image[108];memset(image,0,sizeof image);
    put16(image,(uint16_t)c->cw);
    put16(image+2,0xffffu);
    put16(image+4,(uint16_t)((c->sw&~0xb880u)|(c->top<<11)));
    put16(image+6,0xffffu);
    uint16_t tw=0;
    for(unsigned i=0;i<8;i++) tw|=(uint16_t)(x87_tag_code(c,i)<<(2*i));
    put16(image+8,tw);
    put16(image+10,0xffffu);
    put32(image+12,c->fip);
    put16(image+16,c->fcs);
    put16(image+18,c->fop);
    put32(image+20,c->foo);
    put16(image+24,c->fos);
    put16(image+26,0xffffu);
    for(unsigned k=0;k<8;k++) fencode(image+28+10*k,c->st[(c->top+k)&7]);
    store_bytes(c,address,image,108);
    finit(c);
}
void frstor(Cpu *c,uint32_t address) {
    uint8_t image[108];g_read(c->call->g,address,image,108);
    uint16_t cw=cw_hardware(get16(image)),sw=get16(image+4),tw=get16(image+8);
    if((cw&63u)!=63u) cpu_fail("unmasked x87 exceptions are unsupported",0);
    c->cw=cw;c->top=(sw>>11)&7u;c->sw=sw&~0x8080u;
    c->fip=get32(image+12);c->fcs=get16(image+16);c->fop=get16(image+18);
    c->foo=get32(image+20);c->fos=get16(image+24);
    c->tag=0;
    for(unsigned k=0;k<8;k++) {
        unsigned phys=(c->top+k)&7u;
        c->st[phys]=fdecode(image+28+10*k);
        if(((tw>>(2*phys))&3u)!=3u) c->tag|=1u<<phys;
    }
#if !defined(SOFT_X87) && !defined(FAST_X87)
    __asm__ volatile("fnclex; fldcw %0"::"m"(cw):"memory");
#elif defined(SOFT_X87)
    if(((c->cw>>8)&3u)!=1u) soft_begin(c);
#endif
}
#ifndef I76_PLAYABLE
void cpu_external(Cpu *c,uint32_t pc,uint32_t argc) {
    uint32_t args[LIFT_MAX_ARGS];uint8_t memmove_source[LIFT_MAX_BYTES];
    if(argc>LIFT_MAX_ARGS || c->call->used>=c->call->next) cpu_fail("missing external record",pc);
    for(uint32_t i=0;i<argc;i++) args[i]=cr(c,c->r[SP]+4+4*i,4);
    NativeCall *call=c->call;const LiftExt *e=&call->ext[call->used];
    call->r.eax=c->r[AX];call->r.edx=c->r[DX];call->r.ecx=c->r[CX];
    uint32_t cleanup=(n_com_args(pc)>=0 || pc==0x004c1128u || pc==0x004c1134u)?4*argc:0;
    if(c->r[SP]!=e->entry.esp || (uint64_t)c->r[SP]+4+cleanup>UINT32_MAX ||
       e->leave.esp!=c->r[SP]+4+cleanup) cpu_fail("external stack contract",pc);
    uint32_t memmove_size=0;
    if(pc==0x004c11a4u) {
        memmove_size=args[2];
        if(memmove_size>LIFT_MAX_BYTES ||
           (uint64_t)args[0]+memmove_size>UINT64_C(0x100000000) ||
           (uint64_t)args[1]+memmove_size>UINT64_C(0x100000000))
            cpu_fail("memmove range/capacity",pc);
        /* Snapshot before any destination write. This is also the strict read
         * that preserves memmove semantics when the guest ranges overlap. */
        if(memmove_size) g_read(call->g,args[1],memmove_source,memmove_size);
    }
    uint32_t used=call->used;
    n_ext(call,pc,args,argc);
    uint32_t mask=(uint32_t)n_com_out_mask(pc),expected_count=0;
    for(unsigned i=0;i<argc;i++) if(mask&(1u<<i)) expected_count+=4;
    const NativeEffects *effects=call->effects?&call->effects[used]:NULL;
    if(pc==0x004c11a4u) {
        expected_count=memmove_size;
        if(!effects || effects->count!=memmove_size ||
           (memmove_size && !effects->bytes) || e->leave.eax!=args[0])
            cpu_fail("memmove effect/return contract",pc);
        for(uint32_t i=0;i<memmove_size;i++) {
            LiftByte b=effects->bytes[i];
            if(b.address!=args[0]+i || b.value>255 || b.value!=memmove_source[i])
                cpu_fail("memmove effect bytes",pc);
        }
        for(uint32_t i=0;i<memmove_size;i++)
            cw(c,effects->bytes[i].address,effects->bytes[i].value,1);
    }
    if(pc==0x004c1128u && args[1]==8 && e->leave.eax) {
        expected_count=args[2];
        if(expected_count>LIFT_MAX_BYTES || (uint64_t)e->leave.eax+expected_count>UINT64_C(0x100000000) ||
           (effects?effects->count:0)!=expected_count || (expected_count && (!effects || !effects->bytes)))
            cpu_fail("zero allocation effect contract",pc);
        for(uint32_t i=0;i<expected_count;i++) {
            LiftByte b=effects->bytes[i];
            if(b.address!=e->leave.eax+i || b.value) cpu_fail("zero allocation effect bytes",pc);
            cw(c,b.address,b.value,1);
        }
    }
    if(pc==0x004c1134u) {
        if(args[1] || !args[2] || args[2]>UINT32_MAX-123 || !e->leave.eax ||
           (effects && (effects->count>124 || (effects->count && !effects->bytes)))) cpu_fail("HeapFree effect contract",pc);
        for(uint32_t i=0;effects && i<effects->count;i++) {
            LiftByte b=effects->bytes[i];
            if(b.address<args[2] || b.address-args[2]>=124 || b.value>255 ||
               (i && b.address<=effects->bytes[i-1].address)) cpu_fail("HeapFree effect range/order",pc);
            cw(c,b.address,b.value,1);
        }
        expected_count=effects?effects->count:0;
    }
    if((effects?effects->count:0)!=expected_count || (mask && e->leave.eax))
        cpu_fail("external write-set contract",pc);
    uint32_t at=0;
    for(unsigned i=0;i<argc;i++) if(mask&(1u<<i)) {
        if(!args[i] || args[i]>UINT32_MAX-3) cpu_fail("external output range",pc);
        for(unsigned byte=0;byte<4;byte++,at++) {
            if(!effects->bytes || effects->bytes[at].address!=args[i]+byte || effects->bytes[at].value>255)
                cpu_fail("external write-set address/value",pc);
            cw(c,args[i]+byte,effects->bytes[at].value,1);
        }
    }
    c->r[AX]=call->r.eax;c->r[DX]=call->r.edx;c->r[CX]=call->r.ecx;
    c->r[SP]=e->leave.esp;c->flags=e->leave.flags;
    /* Opaque DLLs do not capture the defining instruction for arithmetic flags. */
    c->flags_defined&=~0x8d5u;
    c->cw=call->r.cw;c->sw=call->r.sw;c->top=(c->sw>>11)&7;c->tag=call->r.tag;
    if((c->cw&63)!=63) cpu_fail("external unmasked x87 exceptions",pc);
    for(unsigned i=0;i<8;i++) c->st[(c->top+i)&7]=fdecode(&call->r.st[i*3]);
    uint16_t control=(uint16_t)c->cw;
    (void)fcontrol(control);
}
#endif /* !I76_PLAYABLE */
