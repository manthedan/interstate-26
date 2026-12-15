#include "playable_anet.h"
#include <assert.h>
#include <stdio.h>
#include <string.h>

enum {
    STACK = PLAYABLE_STACK_BASE + 0x8000,
    TRANSPORT = 0x10000,
    INIT = 0x10100,
    OUT = 0x10200,
    SESSION = 0x10300,
    NAME = 0x10400,
    GROUP = 0x10500,
    FROM = 0x10600,
    TO = FROM + 2,
    FLAGS = FROM + 4,
    SIZE = FROM + 8,
    FILE_NAME = 0x10700,
    BUF = 0x1fffc,
    DATA = 0x2fffc,
    CTX = 0x40000,
    TRANSPORT_CB = 1,
    SESSION_CB,
    OPEN_CB,
    PLAYER_CB,
    ENUM_CB
};
typedef struct Peer {
    Cpu cpu;
    NativeCall native;
    GuestMem mem;
    PlayableRuntime rt;
    const char *dll;
    struct Peer *other, *third;
    uint32_t id, dp, pid, size, opened, sessions, seen, end, last, channel, target, now;
    int delay, hide, preview;
    uint8_t ack[3];
} Peer;
static uint32_t invoke(Peer *p, const char *sym, const uint32_t args[6]) {
    Cpu *c = &p->cpu;
    uint32_t old = c->r[SP];
    c->r[SP] = old - 64;
    g_put_u32(&p->mem, old - 64, 0x12345678);
    for (int i = 0; i < 6; i++)
        g_put_u32(&p->mem, old - 60 + i * 4, args[i]);
    uint32_t token = playable_iat_token_for(p->rt.dispatch, p->dll, sym);
    assert(token && playable_dispatch_invoke(p->rt.dispatch, c, &p->rt, 0, token));
    assert(c->r[SP] == old - 60);
    c->r[SP] = old;
    return c->r[AX];
}
#define call(p, s, ...) invoke(p, #s, (uint32_t[6]){__VA_ARGS__})
static void check(Peer *p, uint32_t addr, const void *bytes, unsigned n) {
    uint8_t actual[512];
    assert(n <= sizeof actual);
    g_read(&p->mem, addr, actual, n);
    assert(!memcmp(actual, bytes, n));
}
static void guest(Cpu *c, uint32_t fn) {
    Peer *p = (Peer *)c;
    GuestMem *g = &p->mem;
    uint32_t x = playable_arg(c, 0), y = playable_arg(c, 1), z = playable_arg(c, 2);
    assert(g_u32(g, c->r[SP]) == PLAYABLE_CALLBACK_RET);
    if (fn == TRANSPORT_CB) {
        assert(z == TRANSPORT);
        uint32_t name = y + (p->size == 95 ? 12 : 13);
        check(p, name, "WebRTC Internet (P2P)", 22);
        assert((g_u16(g, name + 34) & 5) == 5 && !(g_u16(g, name + 36) & 128));
        uint8_t b[128];
        g_read(g, x, b, 128);
        g_write(g, z, b, 128);
        playable_ret_stdcall(c, 1, 3);
        return;
    }
    assert(playable_arg(c, 3) == CTX);
    switch (fn) {
    case SESSION_CB:
        if (x) {
            assert(g_u8(g, x) == p->size && g_u16(g, x + 13) == 123 && g_u16(g, x + 17) == 8 &&
                   !(g_u16(g, x + 21) & 1));
            check(p, x + 23, "Desert", 7);
            uint8_t d[95];
            g_read(g, x, d, p->size);
            g_write(g, SESSION, d, p->size);
            p->sessions++;
        } else
            p->end++;
        break;
    case OPEN_CB:
        assert(x && g_u8(g, x) == p->size);
        p->opened++;
        break;
    case PLAYER_CB:
        assert(x && x < 64000 && y == NAME && z == 1);
        p->pid = x;
        break;
    case ENUM_CB:
        if (x == 0xfa01) {
            assert(!y);
            p->end++;
        } else {
            assert(y && (z == 1 || z == 2));
            p->seen++;
            p->last = x;
            if (p->preview) {
                g_put_u32(g, SIZE, 80);
                assert(!call(p, dpGetPlayerData, p->dp, x, 1, BUF, SIZE, 0));
                check(p, BUF, "Host", 5);
            }
        }
        break;
    default:
        assert(0);
    }
    playable_ret_stdcall(c, 1, 4);
}
static void send_frame(void *user, PlayableAnetChannel ch, uint32_t target, PlayableAnetWireType kind,
                       const uint8_t *b, uint32_t n) {
    Peer *p = user, *other = p->other;
    if (kind == ANET_WIRE_SESSION_ADV && p->hide) return;
    if (p->third && (!target || target == p->third->id)) {
        playable_anet_rx(p->third->rt.anet, p->id, kind, b, n, p->third->now);
        if (target) return;
    }
    assert(other && (!target || target == other->id));
    if (kind == ANET_WIRE_GAME_DATA) {
        p->channel = ch;
        p->target = target;
    } else
        assert(ch == PLAYABLE_ANET_CH_RELIABLE);
    if (kind == ANET_WIRE_JOIN_ACK && other->delay) {
        assert(n == 3);
        memcpy(other->ack, b, n);
        return;
    }
    playable_anet_rx(other->rt.anet, p->id, kind, b, n, other->now);
}
static void init(Peer *p, uint32_t id, unsigned size) {
    memset(p, 0, sizeof *p);
    p->id = id;
    p->size = size;
    p->dll = size == 95 ? "ANET2.DLL" : "anetdll.dll";
    GuestMem *g = &p->mem;
    g_init(g);
    p->native.g = g;
    p->cpu.call = &p->native;
    p->cpu.r[SP] = STACK;
    p->rt = (PlayableRuntime){.cpu = &p->cpu,
                              .g = g,
                              .dispatch = playable_dispatch_create(g),
                              .call_guest = guest,
                              .heap = playable_heap_create_arena(g, PLAYABLE_HEAP_BASE, 1 << 20)};
    p->rt.anet = playable_anet_create(&p->rt);
    assert(p->rt.heap && p->rt.anet && p->rt.dispatch);
    playable_anet_register(&p->rt);
    playable_anet_set_tx_cb(p->rt.anet, send_frame, p);
    assert(!call(p, dpEnumTransports, 0, TRANSPORT_CB, TRANSPORT));
    check(p, TRANSPORT, size == 95 ? "WINETS2.DLL" : "WINETS.DLL", size == 95 ? 12 : 11);
    g_put_u32(g, INIT, 44);
    assert(!call(p, dpCreate, OUT, TRANSPORT, INIT, 0));
    p->dp = g_u32(g, OUT);
    assert(p->dp);
    g_write(g, NAME, id == 1 ? "Host" : "Peer", 5);
    g_write(g, FILE_NAME, "lobby.dat", 10);
    g_put_u8(g, SESSION, size);
    g_put_u16(g, SESSION + 13, 123);
    g_put_u16(g, SESSION + 17, 8);
    g_put_u16(g, SESSION + 21, size == 95 ? 0x41 : 1);
    g_write(g, SESSION + 23, "Desert", 7);
}
static void dispose(Peer *p) {
    playable_anet_destroy(p->rt.anet);
    uint32_t blocks = 99;
    playable_heap_stats(p->rt.heap, &blocks, NULL, NULL);
    assert(!blocks);
    playable_heap_destroy_arena(p->rt.heap);
    playable_dispatch_destroy(p->rt.dispatch);
    g_destroy(&p->mem);
}
static uint32_t recv_packet(Peer *p, unsigned cap) {
    g_put_u32(&p->mem, SIZE, cap);
    return call(p, dpReceive, p->dp, FROM, TO, FLAGS, BUF, SIZE);
}
static void event(Peer *p, char tag, uint16_t id, unsigned n) {
    assert(!recv_packet(p, 512));
    GuestMem *g = &p->mem;
    assert(!g_u16(g, FROM) && g_u32(g, SIZE) == n && g_u8(g, BUF) == 'd' && g_u8(g, BUF + 1) == tag);
    if (id) assert(g_u16(g, BUF + 2) == id);
}
static void data_packet(Peer *p, uint16_t pid, const uint8_t *blob) {
    event(p, '8', 0, 14);
    GuestMem *g = &p->mem;
    assert(g_u32(g, BUF + 2) == 512 && g_u16(g, BUF + 6) == pid && g_u16(g, BUF + 8) == 7);
    check(p, g_u32(g, BUF + 10), blob, 512);
}
static void mesh(unsigned size) {
    Peer peers[2], *h = peers, *c = peers + 1;
    init(h, 1, size);
    init(c, 65537, size);
    h->other = c;
    c->other = h;
    unsigned pn = size == 95 ? 57 : 40;
    uint8_t blob[512];
    for (unsigned i = 0; i < 512; i++)
        blob[i] = i * 37;
    g_write(&h->mem, DATA, blob, 512);
    /* A solo host can start before signaling assigns a room. */
    assert(!call(h, dpOpen, h->dp, SESSION, OPEN_CB, CTX) && h->opened == 1);
    h->hide = 1;
    playable_anet_set_link(h->rt.anet, 1, h->id, 1);
    playable_anet_set_link(c->rt.anet, 1, c->id, 0);
    playable_anet_peer_event(h->rt.anet, c->id, 1);
    playable_anet_peer_event(c->rt.anet, h->id, 1);
    for (int round = 0; round < 2; round++) {
        c->sessions = c->end = 0;
        assert(!call(c, dpEnumSessions, c->dp, SESSION, 0, 2000, SESSION_CB, CTX));
        if (!round) {
            assert(!c->sessions && !c->end);
            h->hide = 0;
            playable_anet_tick(h->rt.anet, 2000);
            assert(recv_packet(c, 512) == 2);
        } else {
            c->preview = 1;
            c->seen = 0;
            assert(!call(c, dpEnumPlayers, c->dp, SESSION, ENUM_CB, CTX, 1000) && c->seen == 1);
            c->preview = 0;
        }
        assert(c->sessions == 1 && c->end == (unsigned)(1 + round) &&
               g_u16(&c->mem, SESSION + 19) == (round ? 1 : 0));
        c->delay = round;
        assert(!call(c, dpOpen, c->dp, SESSION, OPEN_CB, CTX));
        if (round) {
            assert(c->opened == 1);
            playable_anet_rx(c->rt.anet, h->id, ANET_WIRE_JOIN_ACK, c->ack, 3, 500);
            event(c, '1', h->pid, pn);
            assert(c->opened == 2);
            event(c, '8', 0, 14);
            assert(g_u16(&c->mem, BUF + 8) == 1);
            data_packet(c, h->pid, blob);
            event(c, '3', g_u16(&h->mem, GROUP), 32);
            assert(recv_packet(c, 512) == 2);
            break;
        }
        assert(c->opened == 1);
        assert(!call(h, dpCreatePlayer, h->dp, PLAYER_CB, CTX, NAME));
        assert(!call(c, dpCreatePlayer, c->dp, PLAYER_CB, CTX, NAME));
        assert(h->pid != c->pid);
        for (int i = 0; i < 2; i++) {
            Peer *p = peers + i;
            event(p, '1', h->pid, pn);
            check(p, BUF + 16, "Host", 5);
            event(p, '1', c->pid, pn);
            check(p, BUF + 16, "Peer", 5);
            assert(!call(p, dpGetPlayerName, p->dp, h->pid, BUF, 24));
            check(p, BUF, "Host", 5);
            g_put_u32(&p->mem, SIZE, size);
            g_put_u8(&p->mem, BUF + size, 0xa5);
            assert(!call(p, dpGetSessionDesc, p->dp, BUF, size == 95 ? SIZE : 1));
            assert(g_u8(&p->mem, BUF + size) == 0xa5 && g_u16(&p->mem, BUF + 19) == 2);
            p->seen = p->end = 0;
            assert(!call(p, dpEnumPlayers, p->dp, 0, ENUM_CB, CTX, 1000));
            assert(p->seen == 2 && p->end == 1);
        }
        assert(!call(h, dpSetPlayerData, h->dp, h->pid, 1, NAME, 5, 0));
        event(c, '8', 0, 14);
        assert(!call(h, dpSetPlayerData, h->dp, h->pid, 7, DATA, 512, 0));
        data_packet(c, h->pid, blob);
        g_put_u32(&c->mem, SIZE, 10);
        assert(call(c, dpGetPlayerData, c->dp, h->pid, 7, BUF, SIZE, 0) == 3 && g_u32(&c->mem, SIZE) == 512);
        assert(!call(c, dpGetPlayerData, c->dp, h->pid, 7, BUF, SIZE, 0));
        check(c, BUF, blob, 512);
        assert(!call(h, dpCreateGroup, h->dp, GROUP, NAME));
        uint16_t gid = g_u16(&h->mem, GROUP);
        assert(!call(c, dpAddPlayerToGroup, c->dp, gid, c->pid));
        for (int i = 0; i < 2; i++) {
            Peer *p = peers + i;
            event(p, '3', gid, 32);
            event(p, '5', gid, 8);
            assert(g_u16(&p->mem, BUF + 4) == c->pid);
            p->seen = p->end = 0;
            assert(!call(p, dpEnumGroups, p->dp, 0, ENUM_CB, CTX, 0));
            assert(p->seen == 1 && p->last == gid && p->end == 1);
            assert(!call(p, dpEnumGroupPlayers, p->dp, gid, 0, ENUM_CB, CTX, 1000));
            assert(p->seen == 2 && p->last == c->pid && p->end == 2);
        }
        for (unsigned i = 0; i < 4; i++) {
            unsigned to = i & 2 ? c->pid : 0;
            assert(!call(h, dpSend, h->dp, h->pid, to, i & 1, DATA, 512));
            assert(h->target == (to ? c->id : 0) && h->channel == !(i & 1));
            assert(recv_packet(c, 1) == 3 && g_u32(&c->mem, SIZE) == 512);
            assert(!recv_packet(c, 512));
            check(c, BUF, blob, 512);
            assert(g_u16(&c->mem, FROM) == h->pid && g_u16(&c->mem, TO) == to &&
                   g_u32(&c->mem, FLAGS) == (i & 1));
            assert(recv_packet(h, 512) == 2);
        }
        assert(!call(h, dpSend, h->dp, h->pid, h->pid, 1, DATA, 8));
        assert(!recv_packet(h, 8));
        check(h, BUF, blob, 8);
        assert(!call(h, dpSend, h->dp, h->pid, 0, 0, DATA, 7));
        assert(!call(h, dpSend, h->dp, h->pid, c->pid, 1, DATA, 9));
        g_put_u16(&c->mem, TO, c->pid);
        g_put_u32(&c->mem, SIZE, 512);
        assert(!call(c, dpReceive, c->dp, FROM, TO, 2, BUF, SIZE) && g_u32(&c->mem, SIZE) == 9);
        assert(!recv_packet(c, 512) && g_u32(&c->mem, SIZE) == 7);
        assert(!call(h, dpFreeze, h->dp, FILE_NAME));
        assert(!call(h, dpDestroy, h->dp, 1));
        assert(!call(h, dpCreate, OUT, 0, 0, FILE_NAME));
        h->dp = g_u32(&h->mem, OUT);
        assert(!call(h, dpGetPlayerName, h->dp, c->pid, BUF, 24));
        check(h, BUF, "Peer", 5);
        assert(!call(c, dpDestroyPlayer, c->dp, c->pid));
        event(h, '2', c->pid, pn);
        event(c, '2', c->pid, pn);
        assert(!call(c, dpClose, c->dp));
    }
    h->now = 1010;
    c->now = 1025;
    playable_anet_tick(c->rt.anet, 1000);
    PlayableAnetStats s;
    playable_anet_stats(c->rt.anet, &s);
    assert(s.rtt_ms == 25 && s.tx_bytes && s.rx_bytes && s.peer_count == 1);
    playable_anet_peer_event(c->rt.anet, h->id, 0);
    event(c, '2', h->pid, pn);
    event(c, '7', 0, 2);
    playable_anet_stats(c->rt.anet, &s);
    assert(s.is_host && !s.player_count && !s.peer_count);
    assert(call(c, dpGetSessionDesc, c->dp, 0, 0) == 5);
    dispose(h);
    dispose(c);
}
static void concurrent_join(void) {
    Peer peers[3], *h = peers, *c = peers + 1, *d = peers + 2;
    for (int i = 0; i < 3; i++) {
        Peer *p = peers + i;
        init(p, i + 1, 95);
        p->other = peers + (i + 1) % 3;
        p->third = peers + (i + 2) % 3;
        playable_anet_set_link(p->rt.anet, 1, p->id, !i);
    }
    g_put_u16(&h->mem, SESSION + 17, 2);
    assert(!call(h, dpOpen, h->dp, SESSION, 0, 0));
    assert(!call(h, dpCreatePlayer, h->dp, PLAYER_CB, CTX, NAME));
    uint8_t desc[95];
    assert(!call(h, dpGetSessionDesc, h->dp, SESSION, 0));
    g_read(&h->mem, SESSION, desc, sizeof desc);
    g_write(&c->mem, SESSION, desc, sizeof desc);
    g_write(&d->mem, SESSION, desc, sizeof desc);

    /* The second request arrives before the first ACK has been delivered. */
    c->delay = 1;
    assert(!call(c, dpOpen, c->dp, SESSION, OPEN_CB, CTX) && !c->opened);
    assert(call(d, dpOpen, d->dp, SESSION, 0, 0) == 3); /* FULL */
    assert(call(h, dpCreatePlayer, h->dp, PLAYER_CB, CTX, NAME) == 3);
    playable_anet_rx(c->rt.anet, h->id, ANET_WIRE_JOIN_ACK, c->ack, 3, 0);
    event(c, '1', h->pid, 57);
    assert(c->opened && !call(c, dpCreatePlayer, c->dp, PLAYER_CB, CTX, NAME));
    event(h, '1', h->pid, 57);
    event(h, '1', c->pid, 57);
    /* A second, otherwise valid ID in peer 2's range must also be refused. */
    uint8_t extra[7 + 24] = {0xff, 0x07, 2};
    playable_anet_rx(h->rt.anet, c->id, ANET_WIRE_PLAYER_ADD, extra, sizeof extra, 0);
    PlayableAnetStats stats;
    playable_anet_stats(h->rt.anet, &stats);
    assert(stats.player_count == 2);
    assert(!call(c, dpClose, c->dp));
    assert(!call(d, dpOpen, d->dp, SESSION, OPEN_CB, CTX) && d->opened);
    /* Closing before player creation releases the reservation too. */
    assert(!call(d, dpClose, d->dp));
    c->delay = 0;
    assert(!call(c, dpOpen, c->dp, SESSION, OPEN_CB, CTX) && c->opened == 2);
    playable_anet_peer_event(h->rt.anet, c->id, 0);
    assert(!call(d, dpOpen, d->dp, SESSION, OPEN_CB, CTX) && d->opened == 2);
    for (int i = 0; i < 3; i++) dispose(peers + i);
}
static void migration(void) {
    Peer peers[3], *h = peers, *c = peers + 1, *d = peers + 2;
    for (int i = 0; i < 3; i++) {
        Peer *p = peers + i;
        init(p, 9 - i, 95);
        p->other = peers + (i + 1) % 3;
        p->third = peers + (i + 2) % 3;
        playable_anet_set_link(p->rt.anet, 1, p->id, !i);
    }
    assert(!call(h, dpOpen, h->dp, SESSION, 0, 0));
    for (int i = 1; i <= 2; i++) {
        Peer *p = peers + i;
        assert(!call(p, dpEnumSessions, p->dp, 0, 0, 1000, SESSION_CB, CTX));
        assert(!call(p, dpOpen, p->dp, SESSION, OPEN_CB, CTX) && p->opened);
    }
    for (int i = 0; i < 3; i++) {
        Peer *p = peers + i;
        assert(!call(p, dpCreatePlayer, p->dp, PLAYER_CB, CTX, NAME));
    }
    for (int i = 0; i < 3; i++)
        for (int j = 0; j < 3; j++)
            event(peers + i, '1', peers[j].pid, 57);
    assert(!call(c, dpSetPlayerData, c->dp, c->pid, 2, NAME, 5, 0));
    event(d, '8', 0, 14);
    playable_anet_peer_event(c->rt.anet, h->id, 0);
    playable_anet_peer_event(d->rt.anet, h->id, 0);
    event(c, '2', h->pid, 57);
    event(d, '2', h->pid, 57);
    assert(recv_packet(c, 512) == 2);
    event(d, '7', 0, 2);
    assert(!call(d, dpSend, d->dp, d->pid, c->pid, 1, NAME, 5));
    assert(!recv_packet(c, 512));
    check(c, BUF, "Peer", 5);
    for (int i = 0; i < 3; i++)
        dispose(peers + i);
}
int main(void) {
    concurrent_join();
    migration();
    mesh(95);
    mesh(83);
    puts("ActiveNet Nitro + Base virtual meshes passed");
    return 0;
}
