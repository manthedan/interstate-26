#ifndef I76_LIFT_CPU_H
#define I76_LIFT_CPU_H
#include "lift.h"
#if (defined(HOST_X87) + defined(SOFT_X87) + defined(FAST_X87)) > 1
#error "select only one x87 backend"
#endif
#if defined(SHADOW_X87) && !defined(SOFT_X87)
#error "shadow replay requires SOFT_X87 arithmetic"
#endif
#ifdef SOFT_X87
#include "platform.h"
#include "softfloat.h"
typedef extFloat80_t X87Value;
#elif defined(FAST_X87)
typedef double X87Value;
#else
#define HOST_X87 1
typedef long double X87Value;
#endif
enum { AX,CX,DX,BX,SP,BP,SI,DI };
typedef struct Cpu {
    NativeCall *call;
    uint32_t flags_defined; /* Arithmetic flags/DF known at the current boundary. */
    uint32_t r[8],flags,entry_sp,stack_low,sw,cw,top,tag,steps;
    X87Value st[8];
    /* PORT DECISION: arithmetic does not update these fields on the hot path.
     * tools/lift/translate.py writes them only when one basic block proves the
     * last non-control x87 instruction, or FINIT/FRSTOR/FSAVE set them. Every
     * other FSAVE/FNSAVE stops. Selectors are this host's 64-bit user values,
     * measured CPUID.7.0:EBX=0x219c91a9 (bit 6 FDP-exception-only = 0, bit 13
     * FCS/FDS deprecated = 0) and CPUID.1:EAX=0x00870f10. A proved non-control
     * stores FCS 0x0033. FDS is 0x002B when the memory base is ESP or EBP, and
     * 0 for every other memory form. A register operand stores FDP 0 and FDS 0.
     * Explicit ds/es/ss/cs prefixes did not change FDS (ss:[rbx] stayed 0,
     * ds:[rsp] stayed 0x002B). fs/gs is unproved. The same CPU in 32-bit
     * protected mode stored CS 0x0023 and FDS 0x002B for both DS and SS; those
     * selectors are not emitted. Guest Windows selectors are not modeled.
     * FRSTOR loads the fields. FNINIT and FNSAVE clear them. */
    uint32_t fip,foo;
    uint16_t fcs,fop,fos;
} Cpu;
void cpu_fail(const char *,uint32_t);
uint32_t dead_scratch_read(Cpu *,uint32_t,unsigned);
uint32_t control_scratch_read(Cpu *,uint32_t);
X87Value cf(Cpu *,uint32_t,unsigned);
void cs(Cpu *,uint32_t,X87Value,unsigned);
uint32_t shift(Cpu *,uint32_t,uint32_t,unsigned,int);
uint32_t cpu_condition(Cpu *,unsigned);
void cpu_string(Cpu *,unsigned,int,int);
void cpu_scas(Cpu *,unsigned,int);
void cpu_cmps(Cpu *,unsigned);
void cpu_bsf(Cpu *,unsigned,uint32_t);
uint32_t cpu_rol8_1(Cpu *,uint32_t);
void cpu_sahf(Cpu *);
void cpu_leave(Cpu *);
/* PORT DECISION: one guest TIB page. nitro.exe only reads and writes fs:[0]. */
#define CPU_FS_BASE 0x6FE00000u
uint32_t cpu_fs_load(Cpu *,uint32_t,unsigned);
void cpu_fs_store(Cpu *,uint32_t,unsigned,uint32_t);
void finit(Cpu *);
void idiv32(Cpu *,uint32_t);
void cpu_ftol(Cpu *);
#ifdef FAST_X87
uint64_t fast_ftol(Cpu *, X87Value);
#endif
X87Value fop(Cpu *,X87Value,X87Value,int);
void fprem1(Cpu *);
void fprem(Cpu *);
void frndint(Cpu *);
void fscale(Cpu *);
void fnsave(Cpu *,uint32_t,int);
void frstor(Cpu *,uint32_t);
X87Value fmem(Cpu *,X87Value,uint32_t,unsigned,int);
void fcmp(Cpu *,X87Value,X87Value);
void fcmpmem(Cpu *,X87Value,uint32_t,unsigned);
void fexam(Cpu *);
void fldpi(Cpu *);
X87Value fild(Cpu *,uint32_t,unsigned);
void fist(Cpu *,uint32_t,unsigned);
void floadcw(Cpu *,uint32_t);
void f_sincos(Cpu *);
void ftrans(Cpu *,unsigned,uint32_t);
void cpu_trans(Cpu *,X87Value,X87Value,unsigned,uint32_t,X87Value[2]);
uint32_t fsw(Cpu *);
int n_com_args(uint32_t);
int n_com_out_mask(uint32_t);
X87Value fzero(void);
X87Value fsign(X87Value,int);
X87Value fdecode(const void *);
void fencode(void *,X87Value);
uint16_t fcontrol(uint16_t);
void n_call(Cpu *,uint32_t);
/* Generated only for lifted entries after excluding external boundaries. */
#ifdef I76_PLAYABLE
#define N_KNOWN_CALL(c,pc,fn) do { (void)(pc); fn(c); } while(0)
#elif defined(LIFT_CALL_REFERENCE)
#define N_KNOWN_CALL(c,pc,fn) n_call((c),(pc))
#else
#define N_KNOWN_CALL(c,pc,fn) do { \
    Cpu *const call_cpu=(c); \
    if(++call_cpu->steps>1000000) cpu_fail("call budget",(pc)); \
    fn(call_cpu); \
} while(0)
#endif
void n_indirect(Cpu *,uint32_t,uint32_t);
void cpu_external(Cpu *,uint32_t,uint32_t);
#ifdef I76_PLAYABLE
static I76_PLAYABLE_LEAF uint32_t cr(Cpu *c,uint32_t a,unsigned n) {
    if(n==4) return g_u32(c->call->g,a);
    if(n==1) return g_u8(c->call->g,a);
    if(n==2) return g_u16(c->call->g,a);
    cpu_fail("integer width",a);return 0;
}
static I76_PLAYABLE_LEAF void cw(Cpu *c,uint32_t a,uint32_t v,unsigned n) {
    if(n==4) { g_put_u32(c->call->g,a,v); return; }
    if(n==1) { g_put_u8(c->call->g,a,(uint8_t)v); return; }
    if(n==2) { g_put_u16(c->call->g,a,(uint16_t)v); return; }
    cpu_fail("integer write width",a);
}
#else
#if defined(I76_WASM_INTEGER_WIDTHS) && defined(I76_GUEST_FAST)
#define I76_INTEGER_INLINE __attribute__((always_inline)) inline
#define I76_CR cr_width_body
#define I76_CW cw_width_body
#else
#define I76_INTEGER_INLINE I76_ALWAYS_INLINE
#define I76_CR cr
#define I76_CW cw
#endif
static I76_INTEGER_INLINE uint32_t I76_CR(Cpu *c,uint32_t a,unsigned n) {
    if(n==1) return g_u8(c->call->g,a);
    if(n==2) return g_u16(c->call->g,a);
    if(n==4) return g_u32(c->call->g,a);
    cpu_fail("integer width",a);return 0;
}
#ifdef I76_GUEST_FAST
void cw_slow(Cpu *,uint32_t,uint32_t,unsigned);
static I76_INTEGER_INLINE void I76_CW(Cpu *c,uint32_t a,uint32_t v,unsigned n) {
    uint8_t b[4];uint64_t end;GuestMem *g;
    if(n>4) cpu_fail("integer write width",a);
    for(unsigned i=0;i<n;i++) b[i]=(uint8_t)(v>>(8*i));
    end=(uint64_t)a+n;g=c->call->g;
    /* Private stack stores are seeds: no write_check, no written bits. */
    if(n && a>=c->stack_low && end<=c->entry_sp) {
        if(!g_store_fast(g,a,b,n,0)) g_seed(g,a,b,n);
        return;
    }
    if(n && end<=UINT64_C(0x100000000) && (end<=c->stack_low || a>=c->entry_sp)) {
        g_write_inline(g,a,b,n);return;
    }
    cw_slow(c,a,v,n);
}
#else
void cw(Cpu *,uint32_t,uint32_t,unsigned);
#endif
#if defined(I76_WASM_INTEGER_WIDTHS) && defined(I76_GUEST_FAST)
/* Keep one copy per integer width, allowing constant-size Wasm loads/stores
 * inside the helper without expanding the memory guards at every guest site. */
#define I76_INTEGER_WIDTH(n) \
static __attribute__((noinline,unused)) uint32_t cr##n(Cpu *c,uint32_t a) { return cr_width_body(c,a,n); } \
static __attribute__((noinline,unused)) void cw##n(Cpu *c,uint32_t a,uint32_t v) { cw_width_body(c,a,v,n); }
I76_INTEGER_WIDTH(1)
I76_INTEGER_WIDTH(2)
I76_INTEGER_WIDTH(4)
#undef I76_INTEGER_WIDTH
static I76_INTEGER_INLINE uint32_t cr(Cpu *c,uint32_t a,unsigned n) {
    if(n==1) return cr1(c,a);
    if(n==2) return cr2(c,a);
    if(n==4) return cr4(c,a);
    return cr_width_body(c,a,n);
}
static I76_INTEGER_INLINE void cw(Cpu *c,uint32_t a,uint32_t v,unsigned n) {
    if(n==1) cw1(c,a,v);
    else if(n==2) cw2(c,a,v);
    else if(n==4) cw4(c,a,v);
    else cw_width_body(c,a,v,n);
}
#endif
#undef I76_CR
#undef I76_CW
#endif /* I76_PLAYABLE */
#if defined(I76_WASM_CPU_LEAVES)
#define I76_CPU_LEAF_INLINE __attribute__((always_inline)) inline
#else
#define I76_CPU_LEAF_INLINE I76_ALWAYS_INLINE
#endif
static I76_CPU_LEAF_INLINE uint32_t alu(Cpu *c,uint32_t a,uint32_t b,unsigned bits,int op) {
    uint32_t mask=bits==32?UINT32_MAX:((1u<<bits)-1),sign=1u<<(bits-1),v=0;
    a&=mask;b&=mask;
    uint32_t carry=0,over=0;
    if(op==0) { uint64_t sum=(uint64_t)a+b;v=(uint32_t)sum&mask;carry=sum>mask;over=((~(a^b)&(a^v))&sign)!=0; }
    else if(op==1) { v=(a-b)&mask;carry=a<b;over=(((a^b)&(a^v))&sign)!=0; }
    else if(op==2) v=a&b;
    else if(op==3) v=a^b;
    else if(op==4) v=a|b;
    else cpu_fail("ALU opcode",0);
    c->flags_defined=(c->flags_defined&~0x8d5u)|(op<2?0x8d5u:0x8c5u);
    uint32_t p=v&255;p^=p>>4;p^=p>>2;p^=p>>1;
    c->flags=(c->flags&~0x8d5u)|carry|((!(p&1))<<2)|(((a^b^v)&16))|((v==0)<<6)|((v&sign)?128:0)|(over<<11);
    return v;
}
#if defined(I76_WASM_PLAY) || defined(I76_PLAYABLE)
/* The translator proves a complete overwrite before any flag consumer or
 * observation. Operand reads and the arithmetic result still execute. */
static __attribute__((always_inline)) inline uint32_t alu_value(Cpu *c,uint32_t a,uint32_t b,unsigned bits,int op) {
    (void)c;uint32_t mask=bits==32?UINT32_MAX:((1u<<bits)-1);
    a&=mask;b&=mask;
    if(op==0) return (a+b)&mask;
    if(op==1) return (a-b)&mask;
    if(op==2) return a&b;
    if(op==3) return a^b;
    if(op==4) return a|b;
    cpu_fail("ALU opcode",0);return 0;
}
#define N_DEAD_ALU(c,a,b,bits,op) alu_value(c,a,b,bits,op)
#else
#define N_DEAD_ALU(c,a,b,bits,op) alu(c,a,b,bits,op)
#endif
/* A test that does not link cpu.c passes -D and supplies the symbol.
 * The free-run does not, so these bodies stay inline. The stubs are not
 * the free-run bodies: push writes through g_put_u32, and fpush asserts. */
#ifndef I76_CPU_EXTERN_PUSH
static I76_CPU_LEAF_INLINE void push(Cpu *c,uint32_t v) { c->r[SP]-=4;cw(c,c->r[SP],v,4); }
#else
void push(Cpu *,uint32_t);
#endif
#ifndef I76_CPU_EXTERN_POP
static I76_CPU_LEAF_INLINE uint32_t pop(Cpu *c) { uint32_t v=cr(c,c->r[SP],4);c->r[SP]+=4;return v; }
#else
uint32_t pop(Cpu *);
#endif
static I76_CPU_LEAF_INLINE X87Value st(Cpu *c,unsigned n) { unsigned i=(c->top+n)&7;if(!(c->tag&(1u<<i))) cpu_fail("x87 stack underflow",0);return c->st[i]; }
static I76_CPU_LEAF_INLINE void fst(Cpu *c,unsigned n,X87Value v) { c->st[(c->top+n)&7]=v; }
#ifndef I76_CPU_EXTERN_FPUSH
static I76_CPU_LEAF_INLINE void fpush(Cpu *c,X87Value v) { c->top=(c->top-1)&7;if(c->tag&(1u<<c->top)) cpu_fail("x87 stack overflow",0);c->tag|=1u<<c->top;c->st[c->top]=v;c->sw&=~0x200u; }
#else
void fpush(Cpu *,X87Value);
#endif
static I76_CPU_LEAF_INLINE void fpop(Cpu *c) { c->tag&=~(1u<<c->top);c->top=(c->top+1)&7; }
#endif
