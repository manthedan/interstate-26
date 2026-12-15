#ifndef I76_GUEST_MEM_H
#define I76_GUEST_MEM_H
#include <stddef.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>
#if defined(__GNUC__) || defined(__clang__)
/* The browser free-run sets I76_NO_FORCE_INLINE. always_inline at every guest
 * site produced a 73MB wasm that Binaryen stayed inside for over an hour.
 * noinline keeps one out-of-line copy so softfloat can still be inlined. */
#if defined(I76_NO_FORCE_INLINE)
#define I76_ALWAYS_INLINE __attribute__((noinline, unused))
#else
#define I76_ALWAYS_INLINE __attribute__((always_inline)) inline
#endif
#else
#define I76_ALWAYS_INLINE inline
#endif
/* Browser memory leaves opt in separately from the larger CPU helpers. */
#if defined(I76_WASM_MEMORY_INLINE) && (defined(__GNUC__) || defined(__clang__))
#define I76_MEMORY_INLINE __attribute__((always_inline)) inline
#define I76_MEMORY_LEAF_INLINE I76_MEMORY_INLINE
#else
#define I76_MEMORY_INLINE I76_ALWAYS_INLINE
#define I76_MEMORY_LEAF_INLINE inline
#endif
#ifdef I76_PLAYABLE
/* Playable runtime memory: flat 64 KiB chunk pointer table (256 KiB on wasm32,
 * 512 KiB on x86_64). Zero byte-validity/written/dirty/write-check overhead. */
#define PLAYABLE_MEM_CHUNK_SHIFT 16u
#define PLAYABLE_MEM_CHUNK_SIZE (1u << PLAYABLE_MEM_CHUNK_SHIFT)
#define PLAYABLE_MEM_CHUNK_MASK (PLAYABLE_MEM_CHUNK_SIZE - 1u)
#define PLAYABLE_MEM_CHUNKS 65536u
typedef struct GuestMem {
    uint8_t **chunks; /* PLAYABLE_MEM_CHUNKS entries, lazily zero-allocated */
    uint32_t stack_low, stack_scratch_end;
    uint64_t stack_end;
    void (*scratch_read)(uint32_t address, uint8_t *out, size_t count);
} GuestMem;
void g_init(GuestMem *m);
void g_destroy(GuestMem *m);
uint8_t *g_ensure_chunk(GuestMem *m, uint32_t chunk_idx);
uint8_t *g_host_ptr(GuestMem *m, uint32_t a, size_t n);
void g_seed(GuestMem *m, uint32_t a, const void *p, size_t n);
void g_read(GuestMem *m, uint32_t a, void *p, size_t n);
void g_write(GuestMem *m, uint32_t a, const void *p, size_t n);
int g_valid(GuestMem *m, uint32_t a);
void g_invalidate(GuestMem *m, uint32_t a, size_t n);
void g_stack_bounds(GuestMem *m, uint32_t low, uint64_t end);
void g_external_return(GuestMem *m, uint32_t esp);
int g_stack_scratch(GuestMem *m, uint32_t address);
int g_written(GuestMem *m, uint32_t a);
size_t g_write_count(GuestMem *m);
size_t g_valid_write_count(GuestMem *m);
#if defined(__GNUC__) || defined(__clang__)
#define I76_PLAYABLE_LEAF __attribute__((always_inline)) inline
#else
#define I76_PLAYABLE_LEAF inline
#endif
static I76_PLAYABLE_LEAF uint8_t g_u8(GuestMem *m, uint32_t a) {
    uint8_t *ch = m->chunks[a >> PLAYABLE_MEM_CHUNK_SHIFT];
    if (__builtin_expect(ch != NULL, 1)) return ch[a & PLAYABLE_MEM_CHUNK_MASK];
    uint8_t v = 0; g_read(m, a, &v, 1); return v;
}
static I76_PLAYABLE_LEAF uint16_t g_u16(GuestMem *m, uint32_t a) {
    uint32_t off = a & PLAYABLE_MEM_CHUNK_MASK;
    uint8_t *ch = m->chunks[a >> PLAYABLE_MEM_CHUNK_SHIFT];
    if (__builtin_expect(ch != NULL && off <= PLAYABLE_MEM_CHUNK_SIZE - 2u, 1)) {
        uint16_t v; memcpy(&v, ch + off, 2); return v;
    }
    uint8_t b[2]; g_read(m, a, b, 2);
    return (uint16_t)(b[0] | ((uint16_t)b[1] << 8));
}
static I76_PLAYABLE_LEAF uint32_t g_u32(GuestMem *m, uint32_t a) {
    uint32_t off = a & PLAYABLE_MEM_CHUNK_MASK;
    uint8_t *ch = m->chunks[a >> PLAYABLE_MEM_CHUNK_SHIFT];
    if (__builtin_expect(ch != NULL && off <= PLAYABLE_MEM_CHUNK_SIZE - 4u, 1)) {
        uint32_t v; memcpy(&v, ch + off, 4); return v;
    }
    uint8_t b[4]; g_read(m, a, b, 4);
    return (uint32_t)b[0] | ((uint32_t)b[1] << 8) | ((uint32_t)b[2] << 16) | ((uint32_t)b[3] << 24);
}
static I76_PLAYABLE_LEAF float g_f32(GuestMem *m, uint32_t a) {
    uint32_t u = g_u32(m, a); float v; memcpy(&v, &u, 4); return v;
}
static I76_PLAYABLE_LEAF double g_f64(GuestMem *m, uint32_t a) {
    uint32_t off = a & PLAYABLE_MEM_CHUNK_MASK;
    uint8_t *ch = m->chunks[a >> PLAYABLE_MEM_CHUNK_SHIFT];
    if (__builtin_expect(ch != NULL && off <= PLAYABLE_MEM_CHUNK_SIZE - 8u, 1)) {
        double v; memcpy(&v, ch + off, 8); return v;
    }
    double v = 0; g_read(m, a, &v, 8); return v;
}
static I76_PLAYABLE_LEAF void g_put_u8(GuestMem *m, uint32_t a, uint8_t v) {
    uint8_t *ch = m->chunks[a >> PLAYABLE_MEM_CHUNK_SHIFT];
    if (__builtin_expect(ch != NULL, 1)) { ch[a & PLAYABLE_MEM_CHUNK_MASK] = v; return; }
    g_write(m, a, &v, 1);
}
static I76_PLAYABLE_LEAF void g_put_u16(GuestMem *m, uint32_t a, uint16_t v) {
    uint32_t off = a & PLAYABLE_MEM_CHUNK_MASK;
    uint8_t *ch = m->chunks[a >> PLAYABLE_MEM_CHUNK_SHIFT];
    if (__builtin_expect(ch != NULL && off <= PLAYABLE_MEM_CHUNK_SIZE - 2u, 1)) {
        memcpy(ch + off, &v, 2); return;
    }
    g_write(m, a, &v, 2);
}
static I76_PLAYABLE_LEAF void g_put_u32(GuestMem *m, uint32_t a, uint32_t v) {
    uint32_t off = a & PLAYABLE_MEM_CHUNK_MASK;
    uint8_t *ch = m->chunks[a >> PLAYABLE_MEM_CHUNK_SHIFT];
    if (__builtin_expect(ch != NULL && off <= PLAYABLE_MEM_CHUNK_SIZE - 4u, 1)) {
        memcpy(ch + off, &v, 4); return;
    }
    g_write(m, a, &v, 4);
}
static I76_PLAYABLE_LEAF void g_put_f32(GuestMem *m, uint32_t a, float v) {
    uint32_t u; memcpy(&u, &v, 4); g_put_u32(m, a, u);
}
static I76_PLAYABLE_LEAF void g_put_f64(GuestMem *m, uint32_t a, double v) {
    uint32_t off = a & PLAYABLE_MEM_CHUNK_MASK;
    uint8_t *ch = m->chunks[a >> PLAYABLE_MEM_CHUNK_SHIFT];
    if (__builtin_expect(ch != NULL && off <= PLAYABLE_MEM_CHUNK_SIZE - 8u, 1)) {
        memcpy(ch + off, &v, 8); return;
    }
    g_write(m, a, &v, 8);
}
#else
/* Byte validity is independent of page allocation; unwritten holes fault.
 * The ordinary allocator stores one page per directory slot. Reference and
 * region modes keep the out-of-line helpers their tests already lock. */
#if !defined(LIFT_MEMORY_REFERENCE) && !defined(LIFT_MEMORY_REGIONS)
#define I76_GUEST_FAST 1
#endif
#if defined(I76_LIFT_PLAY_BUILD) && (!defined(I76_NATIVE_LIFT) || !defined(I76_BROWSER_FREERUN) || !defined(SOFT_X87))
#error "lean memory is private NON-PARITY browser SOFT only"
#endif
typedef struct GuestPage {
    uint8_t bytes[4096];
#ifdef I76_LIFT_PLAY_BUILD
    uint32_t dirty; /* Interval snapshot: every byte mutation marks the page. */
#endif
#ifndef I76_LIFT_PLAY_BUILD
    uint8_t valid[4096], written[4096];
#endif
} GuestPage;
typedef struct GuestMem {
    GuestPage **pages;
#ifdef I76_LIFT_PLAY_BUILD
    uint32_t stack_dirty_low;
#endif
#ifdef I76_FRAME_OBSERVE
    /* NON-PARITY frame policy only; never-written owned stack holes. */
    void (*undefined_stack_read)(uint32_t address, uint8_t *out, size_t count);
#endif
#ifdef I76_LOADER_READONLY_GUARD
    /* Private loader profile; root replay layout and hot path stay unchanged. */
    void (*write_check)(uint32_t address, size_t count);
#endif
    /* Loader-only thread stack ownership; zero end keeps root replay unchanged. */
    uint32_t stack_low,stack_scratch_end;
    uint64_t stack_end;
    /* Optional EXE-only scratch resolver; boundary services keep strict reads. */
    void (*scratch_read)(uint32_t address, uint8_t *out, size_t count);
#if defined(LIFT_MEMORY_REGIONS) && !defined(LIFT_MEMORY_REFERENCE)
    uint32_t region_base;
    GuestPage *region;
#endif
} GuestMem;
#ifdef I76_FRAME_OBSERVE
/* Private frame-only streaming observations; never enabled in root replay. */
void frame_memory_event(char kind,uint32_t address,const void *data,size_t count);
/* watch_all logs every access. Otherwise only a fully contained [lo,hi) access does. */
extern uint32_t frame_watch_lo,frame_watch_hi;
extern int frame_watch_all;
static inline int g_frame_watched(uint32_t a,size_t n) {
    if(frame_watch_all) return 1;
    if(!n || a<frame_watch_lo) return 0;
    return (uint64_t)a+n<=frame_watch_hi;
}
#endif
int g_emit_region(GuestMem *m,uint32_t base,uint32_t size,FILE *out);
size_t g_span_valid_writes(GuestMem *m,uint32_t base,uint32_t size);
void g_init(GuestMem *m);
void g_destroy(GuestMem *m);
void g_seed(GuestMem *m, uint32_t a, const void *p, size_t n);
void g_read(GuestMem *m, uint32_t a, void *p, size_t n);
void g_write(GuestMem *m, uint32_t a, const void *p, size_t n);
int g_valid(GuestMem *m, uint32_t a);
void g_invalidate(GuestMem *m, uint32_t a, size_t n);
void g_stack_bounds(GuestMem *m, uint32_t low, uint64_t end);
void g_external_return(GuestMem *m, uint32_t esp);
int g_stack_scratch(GuestMem *m, uint32_t address);
int g_written(GuestMem *m, uint32_t a);
size_t g_write_count(GuestMem *m);
/* Snapshot exit coverage excludes writes whose lifetime has been revoked. */
size_t g_valid_write_count(GuestMem *m);
#ifdef I76_GUEST_FAST
/* Misses (holes, missing pages, page crosses, wraps) stay on g_read/g_write/g_seed. */
static I76_MEMORY_LEAF_INLINE int g_fast_width(uint32_t a,size_t n) {
    unsigned off=a&4095u;
    return (n==1||n==2||n==4||n==8||n==10) && n<=4096u-off;
}
static I76_MEMORY_LEAF_INLINE int g_span_valid(const GuestPage *q,unsigned off,size_t n) {
#ifdef I76_LIFT_PLAY_BUILD
    (void)q;(void)off;(void)n;return 1;
#else
    if(n==1) return q->valid[off]==1;
    if(n==2) { uint16_t v; memcpy(&v,q->valid+off,2); return v==UINT16_C(0x0101); }
    if(n==4) { uint32_t v; memcpy(&v,q->valid+off,4); return v==UINT32_C(0x01010101); }
    if(n==8) { uint64_t v; memcpy(&v,q->valid+off,8); return v==UINT64_C(0x0101010101010101); }
    if(n==10) {
        uint64_t lo;uint16_t hi;memcpy(&lo,q->valid+off,8);memcpy(&hi,q->valid+off+8,2);
        return lo==UINT64_C(0x0101010101010101) && hi==UINT16_C(0x0101);
    }
    return 0;
#endif
}
static I76_MEMORY_LEAF_INLINE int g_load_fast(GuestMem *m,uint32_t a,void *out,size_t n) {
    GuestPage *q;unsigned off;
    if(!m->pages || !g_fast_width(a,n)) return 0;
    q=m->pages[(size_t)a>>12];if(!q) return 0;
    off=a&4095u;
    if(!g_span_valid(q,off,n)) return 0;
    memcpy(out,q->bytes+off,n);
#if defined(I76_FRAME_OBSERVE) && !defined(I76_LIFT_PLAY_BUILD)
    if(g_frame_watched(a,n)) frame_memory_event('R',a,out,n);
#endif
    return 1;
}
/* written==0 is a seed: do not clear existing written bits and do not log. */
static I76_MEMORY_LEAF_INLINE int g_store_fast(GuestMem *m,uint32_t a,const void *in,size_t n,int written) {
    GuestPage *q;unsigned off;
    if(!m->pages || !g_fast_width(a,n)) return 0;
    q=m->pages[(size_t)a>>12];if(!q) return 0;
    off=a&4095u;
    memcpy(q->bytes+off,in,n);
#ifdef I76_LIFT_PLAY_BUILD
    (void)written;
    q->dirty=1;
    if(a>=m->stack_low && (uint64_t)a+n<=m->stack_end && a<m->stack_dirty_low) m->stack_dirty_low=a;
#else
    memset(q->valid+off,1,n);
    if(written) memset(q->written+off,1,n);
#endif
    return 1;
}
static I76_MEMORY_LEAF_INLINE void g_write_inline(GuestMem *m,uint32_t a,const void *in,size_t n) {
    GuestPage *q;
    if(!m->pages || !g_fast_width(a,n) || !(q=m->pages[(size_t)a>>12])) { g_write(m,a,in,n);return; }
#if defined(I76_LOADER_READONLY_GUARD) && !defined(I76_LIFT_PLAY_BUILD)
    if(m->write_check) m->write_check(a,n);
#endif
#if defined(I76_FRAME_OBSERVE) && !defined(I76_LIFT_PLAY_BUILD)
    if(g_frame_watched(a,n)) frame_memory_event('W',a,in,n);
#endif
#ifdef I76_LIFT_PLAY_BUILD
    g_store_fast(m,a,in,n,1);
#else
    memcpy(q->bytes+(a&4095u),in,n);memset(q->valid+(a&4095u),1,n);memset(q->written+(a&4095u),1,n);
#endif
}
static I76_MEMORY_INLINE uint8_t g_u8(GuestMem *m,uint32_t a) { uint8_t v; if(!g_load_fast(m,a,&v,1)) g_read(m,a,&v,1); return v; }
static I76_MEMORY_INLINE uint16_t g_u16(GuestMem *m,uint32_t a) { uint8_t b[2]; if(!g_load_fast(m,a,b,2)) g_read(m,a,b,2); return (uint16_t)(b[0]|((uint16_t)b[1]<<8)); }
static I76_MEMORY_INLINE uint32_t g_u32(GuestMem *m,uint32_t a) { uint8_t b[4]; if(!g_load_fast(m,a,b,4)) g_read(m,a,b,4); return b[0]|((uint32_t)b[1]<<8)|((uint32_t)b[2]<<16)|((uint32_t)b[3]<<24); }
static I76_MEMORY_INLINE float g_f32(GuestMem *m,uint32_t a) { uint32_t u=g_u32(m,a); float v; memcpy(&v,&u,4); return v; }
static I76_MEMORY_INLINE double g_f64(GuestMem *m,uint32_t a) { uint8_t b[8]; uint64_t u=0; double v; if(!g_load_fast(m,a,b,8)) g_read(m,a,b,8); for(unsigned i=0;i<8;i++) u|=(uint64_t)b[i]<<(8*i); memcpy(&v,&u,8); return v; }
static I76_MEMORY_INLINE void g_put_u8(GuestMem *m,uint32_t a,uint8_t v) { g_write_inline(m,a,&v,1); }
static I76_MEMORY_INLINE void g_put_u16(GuestMem *m,uint32_t a,uint16_t v) { uint8_t b[2]={(uint8_t)v,(uint8_t)(v>>8)}; g_write_inline(m,a,b,2); }
static I76_MEMORY_INLINE void g_put_u32(GuestMem *m,uint32_t a,uint32_t v) { uint8_t b[4]; for(unsigned i=0;i<4;i++) b[i]=(uint8_t)(v>>(8*i)); g_write_inline(m,a,b,4); }
static I76_MEMORY_INLINE void g_put_f32(GuestMem *m,uint32_t a,float v) { uint32_t u; memcpy(&u,&v,4); g_put_u32(m,a,u); }
static I76_MEMORY_INLINE void g_put_f64(GuestMem *m,uint32_t a,double v) { uint64_t u; uint8_t b[8]; memcpy(&u,&v,8); for(unsigned i=0;i<8;i++) b[i]=(uint8_t)(u>>(8*i)); g_write_inline(m,a,b,8); }
#else
uint8_t g_u8(GuestMem *, uint32_t);
uint16_t g_u16(GuestMem *, uint32_t);
uint32_t g_u32(GuestMem *, uint32_t);
float g_f32(GuestMem *, uint32_t);
double g_f64(GuestMem *, uint32_t);
void g_put_u8(GuestMem *, uint32_t, uint8_t);
void g_put_u16(GuestMem *, uint32_t, uint16_t);
void g_put_u32(GuestMem *, uint32_t, uint32_t);
void g_put_f32(GuestMem *, uint32_t, float);
void g_put_f64(GuestMem *, uint32_t, double);
#endif
#endif /* I76_PLAYABLE */
/* Functions receive a GuestMem *g; writes are deliberately explicit. */
#define G_U8(a) g_u8(g,(a))
#define G_U16(a) g_u16(g,(a))
#define G_U32(a) g_u32(g,(a))
#define G_F32(a) g_f32(g,(a))
#define G_F64(a) g_f64(g,(a))
#endif
