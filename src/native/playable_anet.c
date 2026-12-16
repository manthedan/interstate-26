/* ActiveNet guest adapter. All guest and wire records are little endian.
 * The channel wrapper owns the four-byte frame header. No host pointers or
 * guest pointers cross the link. */
#include "playable_anet.h"
#include <stdlib.h>
#include <string.h>

enum {
    OK = 0,
    NOMEM = 1,
    EMPTY = 2,
    FULL = 3,
    BADSIZE = 4,
    BAD = 5,
    BUSY = 6,
    HOST_DOWN = 16,
    CLOSED = 18,
    NONE = 0xfa01,
    BROADCAST_ALIAS = 0xfa02,
    BASE = 83,
    NITRO = 95,
    TYPE = 13,
    KARMA = 15,
    MAXPLAYERS = 17,
    CURRENT = 19,
    FLAGS = 21,
    NAME = 23,
    SLOTS = 32,
    GROUPS = 16,
    KEYS = 16,
    LIMIT = 16384,
    QUEUE = 256,
    PN = 24,
    /* Session advertisements carry the slot owners and a lobby preview
     * (player name and variables 1 and 2, read before dpOpen). */
    PREVIEW = 2 + PN + 2 + 80 + 32,
    HEADER = NITRO + 4 * SLOTS,
    ADV = HEADER + SLOTS * PREVIEW
};
typedef struct {
    uint32_t key, len;
    uint8_t *bytes;
} Var;
typedef struct {
    uint16_t id;
    uint32_t owner;
    uint8_t name[PN];
    Var vars[KEYS];
} Player;
typedef struct {
    uint16_t id;
    uint8_t name[PN];
    uint32_t members;
} Group;
typedef struct {
    uint32_t host;
    uint8_t bytes[ADV];
} Listing;
typedef struct Packet {
    struct Packet *next;
    uint16_t from, to;
    uint32_t flags, len, extra;
    uint8_t bytes[];
} Packet;
struct PlayableAnet {
    PlayableRuntime *rt;
    PlayableAnetTxCb send;
    void *user;
    PlayableAnetStats stats;
    uint32_t peers[SLOTS], owners[SLOTS], disconnected[SLOTS], host, handle, scratch;
    uint32_t now, last_adv, last_ping, seq, serial, next_id;
    uint32_t join_cb, join_ctx, join_time, join_result;
    int joining, ready;
    uint32_t query_cb, query_ctx, query_start, query_timeout;
    uint16_t query_type;
    int query_size;
    char frozen[260];
    uint8_t desc[NITRO];
    Listing listings[SLOTS];
    const uint8_t *preview;
    Player players[SLOTS];
    Group groups[GROUPS];
    Packet *head, *tail;
    unsigned queued;
};
static uint16_t u16(const uint8_t *b) { return b[0] | (b[1] << 8); }
static uint32_t u32(const uint8_t *b) { return u16(b) | ((uint32_t)u16(b + 2) << 16); }
static void put16(uint8_t *b, uint16_t v) {
    b[0] = v;
    b[1] = v >> 8;
}
static void put32(uint8_t *b, uint32_t v) {
    put16(b, v);
    put16(b + 2, v >> 16);
}
static int span(uint32_t p, uint32_t n) { return p >= 0x10000 && n <= UINT32_MAX - p; }
static int string(GuestMem *g, uint32_t p, void *out, unsigned cap) {
    if (!span(p, cap)) return 0;
    uint8_t *s = out;
    for (unsigned i = 0; i < cap - 1; i++)
        if (!(s[i] = g_u8(g, p + i))) return 1;
    s[cap - 1] = 0;
    return 1;
}
static uint32_t alloc_guest(PlayableAnet *a, unsigned n) {
    PlayableHeap *h = a->rt->heap;
    return h ? playable_heap_alloc(h, playable_heap_process_handle(h), PLAYABLE_HEAP_ZERO_MEMORY, n) : 0;
}
static void release(PlayableAnet *a, uint32_t p) {
    PlayableHeap *h = a->rt->heap;
    if (p) playable_heap_free(h, playable_heap_process_handle(h), 0, p);
}
static uint32_t callback(PlayableAnet *a, uint32_t fn, unsigned count, uint32_t x, uint32_t y, uint32_t z,
                         uint32_t ctx) {
    Cpu *c = a->rt->cpu;
    uint32_t args[] = {x, y, z, ctx}, sp = c->r[SP];
    uint32_t result = playable_invoke_guest_callback(c, a->rt, fn, args, count, 1);
    c->r[SP] = sp;
    return result;
}
static void tx(PlayableAnet *a, uint32_t target, PlayableAnetWireType kind, const uint8_t *b, uint32_t n) {
    if (!a->stats.connected || !a->send) return;
    /* Serialize roster changes through the host. This orders new player
     * records after their slot assignment on every reliable channel. */
    if (!target && kind >= ANET_WIRE_PLAYER_ADD && kind <= ANET_WIRE_GROUP_SYNC &&
        a->host != a->stats.local_peer_id)
        target = a->host;
    a->stats.tx_packets++;
    a->stats.tx_bytes += n;
    int unreliable = kind == ANET_WIRE_GAME_DATA && !(u32(b + 4) & 1);
    a->send(a->user, unreliable ? PLAYABLE_ANET_CH_UNRELIABLE : PLAYABLE_ANET_CH_RELIABLE, target, kind, b,
            n);
}
static int enqueue(PlayableAnet *a, uint16_t from, uint16_t to, uint32_t flags, const uint8_t *bytes,
                   uint32_t len, const Var *v) {
    if (a->queued >= QUEUE) return FULL;
    uint32_t extra = v ? v->len : 0;
    Packet *p = malloc(sizeof *p + len + extra);
    if (!p) return NOMEM;
    *p = (Packet){NULL, from, to, flags, len, extra};
    memcpy(p->bytes, bytes, len);
    if (extra) memcpy(p->bytes + len, v->bytes, extra);
    if (a->tail)
        a->tail->next = p;
    else
        a->head = p;
    a->tail = p;
    a->queued++;
    return OK;
}
static void dequeue(PlayableAnet *a, Packet *prev) {
    Packet *p = prev ? prev->next : a->head;
    if (prev)
        prev->next = p->next;
    else
        a->head = p->next;
    if (a->tail == p) a->tail = prev;
    free(p);
    a->queued--;
}
static int receive(PlayableAnet *a, uint32_t from, uint32_t to, uint32_t flags, uint32_t buf, uint32_t size) {
    GuestMem *g = a->rt->g;
    Packet *p = a->head;
    if (!p) return EMPTY;
    if (!span(size, 4) || (from && !span(from, 2)) || (to && !span(to, 2))) return BAD;
    /* Zero means unfiltered, with uninitialized output IDs. For explicit
     * scalar filters, bit 0 matches the sender and bit 1 the destination. */
    Packet *prev = NULL;
    if (flags && flags <= 3) {
        if (((flags & 1) && !from) || ((flags & 2) && !to)) return BAD;
        while (p && (((flags & 1) && p->from != g_u16(g, from)) || ((flags & 2) && p->to != g_u16(g, to)))) {
            prev = p;
            p = p->next;
        }
        if (!p) return EMPTY;
    }
    uint32_t cap = g_u32(g, size);
    g_put_u32(g, size, p->len);
    if (cap < p->len) return FULL;
    if (!span(buf, p->len)) return BAD;
    if (p->extra) {
        if (!a->scratch) a->scratch = alloc_guest(a, LIMIT);
        if (!a->scratch) return NOMEM;
        g_write(g, a->scratch, p->bytes + p->len, p->extra);
        put32(p->bytes + 10, a->scratch);
    }
    if (from) g_put_u16(g, from, p->from);
    if (to) g_put_u16(g, to, p->to);
    /* The games pass scalar zero. Also support a guest flags output. */
    if (span(flags, 4)) g_put_u32(g, flags, p->flags);
    g_write(g, buf, p->bytes, p->len);
    dequeue(a, prev);
    return OK;
}
static int slot(const uint32_t *ids, uint32_t id) {
    for (int i = 0; i < SLOTS; i++)
        if (ids[i] == id) return i;
    return -1;
}
static Player *player(PlayableAnet *a, uint16_t id) {
    for (int i = 0; i < SLOTS; i++)
        if (a->players[i].id == id) return &a->players[i];
    return NULL;
}
static Group *group(PlayableAnet *a, uint16_t id) {
    for (int i = 0; i < GROUPS; i++)
        if (a->groups[i].id == id) return &a->groups[i];
    return NULL;
}
static Var *variable(Player *p, uint32_t key, int create) {
    Var *empty = NULL;
    for (int i = 0; i < KEYS; i++) {
        Var *v = p->vars + i;
        if (!v->bytes)
            empty = empty ? empty : v;
        else if (v->key == key)
            return v;
    }
    return create ? empty : NULL;
}
static void clear_player(Player *p) {
    for (int i = 0; i < KEYS; i++)
        free(p->vars[i].bytes);
    memset(p, 0, sizeof *p);
}
static void reset(PlayableAnet *a) {
    for (int i = 0; i < SLOTS; i++)
        clear_player(a->players + i);
    memset(a->owners, 0, sizeof a->owners);
    memset(a->disconnected, 0, sizeof a->disconnected);
    memset(a->groups, 0, sizeof a->groups);
    memset(a->desc, 0, sizeof a->desc);
    while (a->head)
        dequeue(a, NULL);
    a->host = a->stats.player_count = a->stats.session_open = a->stats.local_dpid = 0;
    a->joining = a->ready = 0;
    a->query_cb = 0;
    a->preview = NULL;
    a->next_id = 0;
}
static void leave(PlayableAnet *a) {
    if (a->host) {
        /* Route non-host departures through the host so roster updates stay
         * ordered against same-transport rejoins on every reliable channel. */
        uint32_t dest = a->host == a->stats.local_peer_id ? 0 : a->host;
        tx(a, dest, ANET_WIRE_SESSION_CLOSE, a->desc + KARMA, 2);
    }
    reset(a);
    a->frozen[0] = 0;
}
static void player_event(PlayableAnet *a, Player *p, int add) {
    uint8_t b[57] = {'d', add ? '1' : '2'};
    put16(b + 2, p->id);
    put16(b + 4, p->id);
    put32(b + 6, p->owner);
    memcpy(b + 16, p->name, PN);
    enqueue(a, 0, 0, 0, b, a->desc[0] == NITRO ? 57 : 40, NULL);
}
static Player *add_player(PlayableAnet *a, uint16_t id, uint32_t owner, const uint8_t *name) {
    Player *p = player(a, 0);
    if (!p || !id || player(a, id)) return NULL;
    p->id = id;
    p->owner = owner;
    memcpy(p->name, name, PN);
    p->name[PN - 1] = 0;
    if (owner == a->stats.local_peer_id && !a->stats.local_dpid) a->stats.local_dpid = id;
    put16(a->desc + CURRENT, ++a->stats.player_count);
    player_event(a, p, 1);
    return p;
}
static void remove_player(PlayableAnet *a, Player *p) {
    player_event(a, p, 0);
    for (int i = 0; i < GROUPS; i++)
        a->groups[i].members &= ~(1u << (p - a->players));
    if (a->stats.local_dpid == p->id) a->stats.local_dpid = 0;
    clear_player(p);
    put16(a->desc + CURRENT, --a->stats.player_count);
    for (int i = 0; i < SLOTS && !a->stats.local_dpid; i++)
        if (a->players[i].owner == a->stats.local_peer_id) a->stats.local_dpid = a->players[i].id;
}
static void send_player(PlayableAnet *a, uint32_t target, Player *p, int add) {
    uint8_t b[7 + PN] = {0};
    put16(b, p->id);
    put32(b + 2, p->owner);
    memcpy(b + 7, p->name, PN);
    tx(a, target, add ? ANET_WIRE_PLAYER_ADD : ANET_WIRE_PLAYER_DEL, b, add ? sizeof b : 6);
}
static int store_var(PlayableAnet *a, Player *p, uint32_t key, const uint8_t *bytes, uint32_t n, int remote) {
    Var *v = variable(p, key, 1);
    if (!v) return FULL;
    uint8_t *copy = malloc(n ? n : 1);
    if (!copy) return NOMEM;
    memcpy(copy, bytes, n);
    free(v->bytes);
    *v = (Var){key, n, copy};
    if (remote) {
        uint8_t b[14] = {'d', '8'};
        put32(b + 2, n);
        put16(b + 6, p->id);
        put16(b + 8, key);
        return enqueue(a, 0, 0, 0, b, sizeof b, v);
    }
    return OK;
}
static void send_var(PlayableAnet *a, uint32_t target, Player *p, Var *v) {
    uint8_t b[10 + LIMIT];
    put16(b, p->id);
    put32(b + 2, v->key);
    put32(b + 6, v->len);
    memcpy(b + 10, v->bytes, v->len);
    tx(a, target, ANET_WIRE_PLAYER_DATA, b, 10 + v->len);
}
/* Group sync is a create (member zero) or an idempotent membership add. */
static void send_group(PlayableAnet *a, uint32_t target, Group *g, uint16_t member) {
    uint8_t b[4 + PN];
    put16(b, g->id);
    put16(b + 2, member);
    memcpy(b + 4, g->name, PN);
    tx(a, target, ANET_WIRE_GROUP_SYNC, b, sizeof b);
}
static Group *sync_group(PlayableAnet *a, uint16_t id, const uint8_t *name, Player *p) {
    Group *g = group(a, id);
    uint8_t b[32] = {'d', '3'};
    put16(b + 2, id);
    if (!g) {
        if (p || !(g = group(a, 0))) return NULL;
        g->id = id;
        memcpy(g->name, name, PN);
        g->name[PN - 1] = 0;
        put16(b + 4, id);
        memcpy(b + 6, g->name, PN);
        put16(b + 30, u16(a->desc + KARMA));
        enqueue(a, 0, 0, 0, b, sizeof b, NULL);
    } else if (p) {
        uint32_t bit = 1u << (p - a->players);
        if (!(g->members & bit)) {
            g->members |= bit;
            b[1] = '5';
            put16(b + 4, p->id);
            put16(b + 6, u16(a->desc + KARMA));
            enqueue(a, 0, 0, 0, b, 8, NULL);
        }
    }
    return g;
}
static void advertise(PlayableAnet *a, uint32_t target) {
    if (!a->stats.session_open || a->host != a->stats.local_peer_id) return;
    uint8_t b[ADV] = {0};
    memcpy(b, a->desc, NITRO);
    for (int i = 0; i < SLOTS; i++) {
        put32(b + NITRO + 4 * i, a->owners[i]);
        Player *p = a->players + i;
        if (!p->id) continue;
        uint8_t *row = b + HEADER + i * PREVIEW;
        put16(row, p->id);
        memcpy(row + 2, p->name, PN);
        for (int j = 0; j < 2; j++) {
            Var *v = variable(p, j + 1, 0);
            if (v && v->len <= (j ? 32u : 80u)) {
                row[2 + PN + j] = v->len;
                memcpy(row + 4 + PN + j * 80, v->bytes, v->len);
            }
        }
    }
    tx(a, target, ANET_WIRE_SESSION_ADV, b, sizeof b);
}
static Listing *listing(PlayableAnet *a, uint32_t host) {
    Listing *empty = NULL;
    for (int i = 0; i < SLOTS; i++) {
        Listing *l = a->listings + i;
        if (l->host == host) return l;
        if (!l->host) empty = l;
    }
    return empty;
}
static void drop(PlayableAnet *a, uint32_t peer, int local_notice) {
    Listing *l = listing(a, peer);
    if (l) l->host = 0;
    int i = slot(a->owners, peer);
    if (a->joining && peer == a->host) {
        a->join_result = HOST_DOWN;
        a->ready = 1;
        return;
    }
    if (i < 0) return;
    if (local_notice) a->disconnected[i] = peer;
    a->owners[i] = 0;
    for (int j = 0; j < SLOTS; j++)
        if (a->players[j].owner == peer) remove_player(a, a->players + j);
    if (a->host == peer) {
        a->host = a->stats.local_peer_id;
        for (int j = 0; j < SLOTS; j++)
            if (a->owners[j] && a->owners[j] < a->host) a->host = a->owners[j];
        put32(a->desc + 1, a->host);
        a->stats.is_host = a->host == a->stats.local_peer_id;
        if (a->stats.is_host) enqueue(a, 0, 0, 0, (const uint8_t *)"d7", 2, NULL);
    }
    advertise(a, 0);
}
/* Each owner reserves one seat until its first player arrives. A player
 * being created can consume its owner's reservation, never another peer's. */
static int seat_available(const PlayableAnet *a, uint32_t owner) {
    unsigned used = a->stats.player_count;
    for (int i = 0; i < SLOTS; i++) {
        uint32_t peer = a->owners[i];
        if (!peer || peer == owner) continue;
        int j = 0;
        while (j < SLOTS && a->players[j].owner != peer) j++;
        if (j == SLOTS) used++;
    }
    return used < u16(a->desc + MAXPLAYERS);
}
static void accept_join(PlayableAnet *a, uint32_t peer) {
    int i = slot(a->owners, peer);
    if (i < 0 && seat_available(a, peer)) i = slot(a->owners, 0);
    uint8_t ack[3];
    put16(ack, u16(a->desc + KARMA));
    ack[2] = i < 0 ? FULL : OK;
    if (!ack[2]) {
        a->owners[i] = peer;
        advertise(a, 0);
        for (int j = 0; j < SLOTS; j++) {
            Player *p = a->players + j;
            if (!p->id) continue;
            send_player(a, peer, p, 1);
            for (int k = 0; k < KEYS; k++)
                if (p->vars[k].bytes) send_var(a, peer, p, p->vars + k);
        }
        for (int j = 0; j < GROUPS; j++) {
            Group *g = a->groups + j;
            if (!g->id) continue;
            send_group(a, peer, g, 0);
            for (int k = 0; k < SLOTS; k++)
                if (g->members & (1u << k)) send_group(a, peer, g, a->players[k].id);
        }
    }
    /* Ordered channel: ack commits the preceding slot map and snapshot. */
    tx(a, peer, ANET_WIRE_JOIN_ACK, ack, sizeof ack);
}
static void forward(PlayableAnet *a, uint32_t sender, PlayableAnetWireType kind, const uint8_t *b,
                    uint32_t n) {
    if (a->host != a->stats.local_peer_id) return;
    for (int i = 0; i < SLOTS; i++) {
        uint32_t peer = a->owners[i];
        if (peer && peer != sender && peer != a->host) tx(a, peer, kind, b, n);
    }
}
static int addressed(PlayableAnet *a, uint16_t id) {
    if (!id || id == BROADCAST_ALIAS) return 1;
    Player *p = player(a, id);
    if (p) return p->owner == a->stats.local_peer_id;
    Group *g = group(a, id);
    if (g)
        for (int i = 0; i < SLOTS; i++)
            if ((g->members & (1u << i)) && a->players[i].owner == a->stats.local_peer_id) return 1;
    return 0;
}
void playable_anet_rx(PlayableAnet *a, uint32_t peer, PlayableAnetWireType kind, const uint8_t *b, uint32_t n,
                      uint32_t now) {
    if (!a || !a->stats.connected || !peer || peer == a->stats.local_peer_id || (!b && n) || n > LIMIT + 10)
        return;
    a->stats.rx_packets++;
    a->stats.rx_bytes += n;
    a->now = now;
    uint32_t self = a->stats.local_peer_id;
    int hosting = a->host == self;
    switch (kind) {
    case ANET_WIRE_PING:
        if (n == 8) {
            uint8_t reply[12];
            memcpy(reply, b, 8);
            put32(reply + 8, now);
            tx(a, peer, ANET_WIRE_PONG, reply, 12);
        }
        return;
    case ANET_WIRE_PONG:
        if (n == 12 && u32(b) == a->seq && u32(b + 4) == a->last_ping) {
            uint32_t dt = now - a->last_ping, old = a->stats.rtt_ms;
            if (dt < 60000) a->stats.rtt_ms = old ? (7 * old + dt + 4) / 8 : dt;
        }
        return;
    case ANET_WIRE_SESSION_QUERY:
        advertise(a, peer);
        return;
    case ANET_WIRE_SESSION_ADV: {
        if (n != ADV || (b[0] != BASE && b[0] != NITRO) || u32(b + 1) != peer) return;
        Listing *l = listing(a, peer);
        if (!l) return;
        l->host = peer;
        memcpy(l->bytes, b, n);
        l->bytes[NAME + 31] = 0;
        if (peer == a->host && u16(b + KARMA) == u16(a->desc + KARMA)) {
            for (int i = 0; i < SLOTS; i++) {
                uint32_t next = u32(b + NITRO + 4 * i);
                /* A stale host advertisement can also arrive after the local
                 * disconnect. Do not re-elect that peer from its old slot.
                 * New owners may legitimately precede their mesh links. */
                if (next == a->disconnected[i]) next = 0;
                else a->disconnected[i] = 0;
                /* The updated membership can beat the local disconnect event. */
                if (a->owners[i] && a->owners[i] != next && a->owners[i] != self && a->owners[i] != peer)
                    drop(a, a->owners[i], 0);
                a->owners[i] = next;
            }
        }
        return;
    }
    case ANET_WIRE_SESSION_CLOSE:
        if (n == 2) {
            Listing *l = listing(a, peer);
            if (l && u16(l->bytes + KARMA) == u16(b)) l->host = 0;
            if (u16(a->desc + KARMA) == u16(b) && (hosting || peer == a->host))
                drop(a, peer, peer == a->host);
        }
        return;
    case ANET_WIRE_JOIN_REQ:
        if (hosting && n == 2 && u16(b) == u16(a->desc + KARMA)) accept_join(a, peer);
        return;
    case ANET_WIRE_JOIN_ACK:
        if (a->joining && peer == a->host && n == 3 && u16(b) == u16(a->desc + KARMA)) {
            a->join_result = b[2] ? b[2] : (slot(a->owners, self) < 0 ? BAD : OK);
            a->ready = 1;
        }
        return;
    default:
        break;
    }
    if (!a->host || slot(a->owners, peer) < 0 || n < 2) return;
    uint16_t id = u16(b);
    if (!id) return;
    Player *p = player(a, id);
    switch (kind) {
    case ANET_WIRE_PLAYER_ADD:
        if (n == 7 + PN && !p) {
            uint32_t owner = u32(b + 2);
            int i = slot(a->owners, owner);
            if (i >= 0 && owner && (peer == owner || peer == a->host) && ((id - 1) / 1024) == i) {
                if (hosting && !seat_available(a, owner)) return;
                if (add_player(a, id, owner, b + 7)) forward(a, peer, kind, b, n);
                if (hosting) advertise(a, 0);
            }
        }
        break;
    case ANET_WIRE_PLAYER_DEL:
        if (n == 6 && p && (p->owner == peer || peer == a->host) && u32(b + 2) == p->owner) {
            forward(a, peer, kind, b, n);
            remove_player(a, p);
            advertise(a, 0);
        }
        break;
    case ANET_WIRE_PLAYER_DATA:
        if (n >= 10 && p && (p->owner == peer || peer == a->host) && u32(b + 6) == n - 10) {
            store_var(a, p, u32(b + 2), b + 10, n - 10, 1);
            forward(a, peer, kind, b, n);
            if (hosting && u32(b + 2) <= 2) advertise(a, 0);
        }
        break;
    case ANET_WIRE_GROUP_SYNC:
        if (n == 4 + PN && id >= 60000 && id < 60000 + GROUPS) {
            uint16_t member = u16(b + 2);
            Player *m = member ? player(a, member) : NULL;
            if ((!member && peer == a->host) || (m && (peer == a->host || m->owner == peer)))
                if (sync_group(a, id, b + 4, m)) forward(a, peer, kind, b, n);
        }
        break;
    case ANET_WIRE_GAME_DATA:
        if (n >= 8 && n <= LIMIT + 8 && p && p->owner == peer && addressed(a, u16(b + 2)))
            enqueue(a, id, u16(b + 2), u32(b + 4), b + 8, n - 8, NULL);
        break;
    default:
        break;
    }
}
PlayableAnet *playable_anet_create(PlayableRuntime *rt) {
    PlayableAnet *a = calloc(1, sizeof *a);
    if (a) {
        a->rt = rt;
        a->stats.local_peer_id = 1;
    }
    return a;
}
void playable_anet_destroy(PlayableAnet *a) {
    if (!a) return;
    reset(a);
    release(a, a->scratch);
    release(a, a->handle);
    free(a);
}
void playable_anet_set_tx_cb(PlayableAnet *a, PlayableAnetTxCb cb, void *user) {
    a->send = cb;
    a->user = user;
}
void playable_anet_set_link(PlayableAnet *a, int connected, uint32_t id, int host) {
    if (!a) return;
    uint32_t old = a->stats.local_peer_id;
    if (!id) id = old;
    if (!connected || id != old) {
        memset(a->peers, 0, sizeof a->peers);
        memset(a->listings, 0, sizeof a->listings);
        a->stats.peer_count = a->stats.rtt_ms = 0;
        if (a->stats.connected && a->host) {
            uint8_t lost[NITRO + 2] = {'d', '9'};
            memcpy(lost + 2, a->desc, NITRO);
            reset(a);
            enqueue(a, 0, 0, 0, lost, 2 + lost[2], NULL);
        } else if (a->host == old) {
            a->host = a->owners[0] = id;
            put32(a->desc + 1, id);
            for (int i = 0; i < SLOTS; i++)
                if (a->players[i].owner == old) a->players[i].owner = id;
        }
    }
    a->stats.local_peer_id = id;
    a->stats.connected = !!connected;
    a->stats.is_host = a->host ? a->host == id : !!host;
    if (connected) advertise(a, 0);
}
void playable_anet_peer_event(PlayableAnet *a, uint32_t peer, int joined) {
    if (!a || !peer || peer == a->stats.local_peer_id) return;
    int i = slot(a->peers, peer);
    if (joined) {
        for (int j = 0; j < SLOTS; j++)
            if (a->disconnected[j] == peer) a->disconnected[j] = 0;
        if (i < 0 && (i = slot(a->peers, 0)) >= 0) {
            a->peers[i] = peer;
            a->stats.peer_count++;
        }
        advertise(a, peer);
    } else {
        if (i >= 0) {
            a->peers[i] = 0;
            a->stats.peer_count--;
        }
        drop(a, peer, 1);
    }
}
void playable_anet_tick(PlayableAnet *a, uint32_t now) {
    if (!a) return;
    a->now = now;
    if (!a->stats.connected) return;
    if (a->joining && !a->ready && now - a->join_time >= 10000) {
        a->join_result = HOST_DOWN;
        a->ready = 1;
    }
    if (now - a->last_adv >= 2000) {
        a->last_adv = now;
        advertise(a, 0);
    }
    if (now - a->last_ping >= 1000) {
        uint8_t b[8];
        a->last_ping = now;
        put32(b, ++a->seq);
        put32(b + 4, now);
        tx(a, 0, ANET_WIRE_PING, b, 8);
    }
}
void playable_anet_stats(const PlayableAnet *a, PlayableAnetStats *out) {
    if (out) *out = a ? a->stats : (PlayableAnetStats){0};
}

static int transport(PlayableAnet *a, int size, uint32_t fn, uint32_t ctx) {
    if (!fn) return BAD;
    uint32_t mem = alloc_guest(a, 192);
    if (!mem) return NOMEM;
    GuestMem *g = a->rt->g;
    int nitro = size == NITRO;
    uint32_t info = mem + 128, name = info + (nitro ? 12 : 13);
    g_write(g, mem, nitro ? "WINETS2.DLL" : "WINETS.DLL", nitro ? 12 : 11);
    g_write(g, info, nitro ? "AVKEGL8" : "AVKEGL7", 8);
    g_put_u32(g, name - 4, nitro ? 50 : 51);
    static const char title[] = "WebRTC Internet (P2P)";
    g_write(g, name, title, sizeof title);
    g_put_u16(g, name + 32, 0x100);
    g_put_u16(g, name + 34, 0x4d);
    /* Internet selection uses the name. Bit 0x80 in needs selects a modem. */
    callback(a, fn, 3, mem, info, ctx, 0);
    release(a, mem);
    return OK;
}
static int session_cb(PlayableAnet *a, uint32_t fn, uint32_t ctx, const uint8_t *desc, uint32_t timeout) {
    if (!fn) return OK;
    uint32_t mem = alloc_guest(a, 100);
    if (!mem) return NOMEM;
    if (desc) g_write(a->rt->g, mem, desc, desc[0]);
    g_put_u32(a->rt->g, mem + 96, timeout);
    callback(a, fn, 4, desc ? mem : 0, mem + 96, 0, ctx);
    release(a, mem);
    return OK;
}
/* Only enter the guest from the guest thread, never from WebRTC ingress.
 * A cold cache stays pending until a response arrives or the query expires. */
static int poll_query(PlayableAnet *a) {
    if (!a->query_cb) return OK;
    uint32_t fn = a->query_cb, ctx = a->query_ctx, timeout = a->query_timeout;
    uint16_t type = a->query_type;
    int size = a->query_size, found = 0;
    a->query_cb = 0;
    for (int i = -1; i < SLOTS; i++) {
        if (i < 0 ? (!a->stats.session_open || a->host != a->stats.local_peer_id) : !a->listings[i].host)
            continue;
        const uint8_t *d = i < 0 ? a->desc : a->listings[i].bytes;
        if (d[0] != size || (type && type != u16(d + TYPE))) continue;
        found = 1;
        int r = session_cb(a, fn, ctx, d, timeout);
        if (r) return r;
    }
    if (!found && a->stats.connected && a->stats.peer_count && a->now - a->query_start < timeout) {
        a->query_cb = fn;
        return OK;
    }
    return session_cb(a, fn, ctx, NULL, 0);
}
static int sessions(PlayableAnet *a, int size, uint32_t filter, uint32_t timeout, uint32_t fn, uint32_t ctx) {
    if (!fn || (filter && !span(filter, size))) return BAD;
    if (a->query_cb) return BUSY;
    a->query_type = filter ? g_u16(a->rt->g, filter + TYPE) : 0;
    a->query_size = size;
    a->query_cb = fn;
    a->query_ctx = ctx;
    a->query_timeout = timeout;
    a->query_start = a->now;
    tx(a, 0, ANET_WIRE_SESSION_QUERY, NULL, 0);
    return poll_query(a);
}
static int finish_join(PlayableAnet *a) {
    if (!a->ready) return OK;
    uint32_t fn = a->join_cb, ctx = a->join_ctx, r = a->join_result;
    a->ready = a->joining = 0;
    if (r)
        reset(a);
    else
        a->stats.session_open = 1;
    int rc = session_cb(a, fn, ctx, r ? NULL : a->desc, 0);
    return r ? (int)r : rc;
}
static int open_session(PlayableAnet *a, int size, uint32_t addr, uint32_t fn, uint32_t ctx) {
    if (!span(addr, size)) return BAD;
    if (a->host) return BUSY;
    uint8_t d[NITRO] = {0};
    g_read(a->rt->g, addr, d, size);
    d[0] = size;
    d[NAME + 31] = 0;
    if (d[FLAGS] & 1) {
        reset(a);
        a->host = a->owners[0] = a->stats.local_peer_id;
        a->stats.is_host = a->stats.session_open = 1;
        put32(d + 1, a->host);
        put16(d + KARMA, 1 + (a->serial++ % 65535));
        put16(d + CURRENT, 0);
        if (!u16(d + MAXPLAYERS) || u16(d + MAXPLAYERS) > SLOTS) put16(d + MAXPLAYERS, SLOTS);
        d[FLAGS] = (d[FLAGS] & ~1) | 4;
        memcpy(a->desc, d, NITRO);
        advertise(a, 0);
        return session_cb(a, fn, ctx, d, 0);
    }
    uint32_t host = u32(d + 1);
    Listing *l = listing(a, host);
    if (!host || !l || l->host != host || l->bytes[0] != size || u16(l->bytes + KARMA) != u16(d + KARMA))
        return HOST_DOWN;
    reset(a);
    a->host = host;
    a->stats.is_host = 0;
    memcpy(a->desc, l->bytes, NITRO);
    put16(a->desc + CURRENT, 0);
    a->joining = 1;
    a->join_cb = fn;
    a->join_ctx = ctx;
    a->join_time = a->now;
    tx(a, host, ANET_WIRE_JOIN_REQ, d + KARMA, 2);
    return finish_join(a);
}
static int enumerate(PlayableAnet *a, int groups, uint16_t gid, uint32_t session, uint32_t fn, uint32_t ctx) {
    if (!fn || (session && !span(session, BASE))) return BAD;
    Group *filter = gid ? group(a, gid) : NULL;
    const uint8_t *preview = NULL;
    if (session && !a->host) {
        uint32_t host = g_u32(a->rt->g, session + 1);
        Listing *l = listing(a, host);
        if (host && l && l->host == host) preview = l->bytes + HEADER;
    }
    uint32_t name = alloc_guest(a, PN);
    if (!name) return NOMEM;
    for (int i = 0; i < (groups ? GROUPS : SLOTS); i++) {
        Player *p = a->players + i;
        uint16_t id = p->id;
        const uint8_t *s = p->name;
        uint32_t flags = p->owner == a->stats.local_peer_id ? 1 : 2;
        if (groups) {
            id = a->groups[i].id;
            s = a->groups[i].name;
        } else if (preview) {
            const uint8_t *row = preview + i * PREVIEW;
            id = u16(row);
            s = row + 2;
            a->preview = row;
        }
        if (!id || (gid && (!filter || !(filter->members & (1u << i))))) continue;
        g_write(a->rt->g, name, s, PN);
        g_put_u8(a->rt->g, name + PN - 1, 0);
        callback(a, fn, 4, id, name, flags, ctx);
    }
    a->preview = NULL;
    callback(a, fn, 4, NONE, 0, 0, ctx);
    release(a, name);
    return OK;
}
static int create_player(PlayableAnet *a, uint32_t fn, uint32_t ctx, uint32_t name) {
    if (!a->stats.session_open) return CLOSED;
    uint32_t self = a->stats.local_peer_id;
    if (!seat_available(a, self)) return FULL;
    int range = slot(a->owners, self);
    if (range < 0) return BAD;
    uint8_t s[PN] = {0};
    if (!string(a->rt->g, name, s, PN)) return BAD;
    uint16_t id;
    do {
        id = range * 1024 + 1 + (a->next_id++ % 1024);
    } while (player(a, id));
    Player *p = add_player(a, id, self, s);
    if (!p) return FULL;
    send_player(a, 0, p, 1);
    advertise(a, 0);
    callback(a, fn, 4, id, name, 1, ctx);
    return OK;
}
static int copy_out(GuestMem *g, uint32_t buf, uint32_t size, const uint8_t *b, uint32_t n) {
    if (size) {
        if (!span(size, 4)) return BAD;
        uint32_t cap = g_u32(g, size);
        g_put_u32(g, size, n);
        if (cap < n) return FULL;
    }
    if (!span(buf, n)) return BAD;
    g_write(g, buf, b, n);
    return OK;
}
static int game_send(PlayableAnet *a, Player *p, uint16_t to, uint32_t flags, uint32_t buf, uint32_t n) {
    if (!p || p->owner != a->stats.local_peer_id || !span(buf, n)) return BAD;
    if (n > LIMIT) return BADSIZE;
    uint8_t b[LIMIT + 8];
    put16(b, p->id);
    put16(b + 2, to);
    put32(b + 4, flags);
    g_read(a->rt->g, buf, b + 8, n);
    Player *dest = to ? player(a, to) : NULL;
    if (dest && dest->owner == a->stats.local_peer_id) return enqueue(a, p->id, to, flags, b + 8, n, NULL);
    if (!dest && to && to != BROADCAST_ALIAS && !group(a, to)) return EMPTY;
    tx(a, dest ? dest->owner : 0, ANET_WIRE_GAME_DATA, b, n + 8);
    return OK;
}
static int create(PlayableAnet *a, uint32_t out, uint32_t transport_addr, uint32_t init, uint32_t file) {
    GuestMem *g = a->rt->g;
    if (!span(out, 4) || (transport_addr && !span(transport_addr, 128)) || (init && !span(init, 44)))
        return BAD;
    if (!file && init && g_u32(g, init) && g_u32(g, init) != 44) return BADSIZE;
    char path[260] = {0};
    if (file && !string(g, file, path, sizeof path)) return BAD;
    /* Base freezes, destroys with the retain flag, then reopens in the
     * same worker. The named live session keeps receiving traffic meanwhile. */
    if (a->frozen[0] && strcmp(path, a->frozen)) {
        if (file) return EMPTY;
        leave(a);
    }
    if (!a->handle) a->handle = alloc_guest(a, 16);
    if (!a->handle) return NOMEM;
    a->frozen[0] = 0;
    g_put_u32(g, out, a->handle);
    return OK;
}
static int request(Cpu *c, PlayableAnet *a, int size, const char *sym) {
    GuestMem *g = a->rt->g;
#define ARG(i) playable_arg(c, i)
#define IS(s) (!strcmp(sym, s))
    if (IS("dpEnumTransports")) return transport(a, size, ARG(1), ARG(2));
    if (IS("dpCreate")) return create(a, ARG(0), ARG(1), ARG(2), ARG(3));
    if (IS("dp_enableDebugPrint") || IS("dprintf") || IS("dpReportCrash") || IS("dpEnumApp")) return OK;
    if (IS("dpGetAppVersion") || IS("dpDownloadUpdate")) return EMPTY;
    if (!a->handle || ARG(0) != a->handle) return BAD;
    if (IS("dpDestroy")) {
        if (!a->frozen[0] || !ARG(1)) leave(a);
        release(a, a->handle);
        a->handle = 0;
        return OK;
    }
    if (IS("dpFreeze")) {
        if (a->joining) return BUSY;
        a->query_cb = 0;
        if (!string(g, ARG(1), a->frozen, sizeof a->frozen) || !a->frozen[0]) return BAD;
        return OK;
    }
    if (IS("dpClose")) {
        leave(a);
        return OK;
    }
    if (IS("dpSetGameServer")) return OK;
    if (IS("dpEnumSessions")) return sessions(a, size, ARG(1), ARG(3), ARG(4), ARG(5));
    if (IS("dpOpen")) return open_session(a, size, ARG(1), ARG(2), ARG(3));
    if (IS("dpGetSessionDesc")) {
        if (!a->stats.session_open) return CLOSED;
        return copy_out(g, ARG(1), size == NITRO ? ARG(2) : 0, a->desc, size);
    }
    if (IS("dpReceive")) {
        int rc = poll_query(a);
        if (rc) return rc;
        rc = finish_join(a);
        if (rc) return rc;
        if (a->joining) {
            if (a->rt->on_frame_yield) {
                a->rt->on_frame_yield(a->rt->yield_user, a->now);
                rc = finish_join(a);
                if (rc) return rc;
            }
            if (a->joining) return EMPTY;
        }
        rc = receive(a, ARG(1), ARG(2), ARG(3), ARG(4), ARG(5));
        if (rc == EMPTY && a->rt->on_frame_yield) {
            a->rt->on_frame_yield(a->rt->yield_user, a->now);
            rc = receive(a, ARG(1), ARG(2), ARG(3), ARG(4), ARG(5));
        }
        return rc;
    }
    if (IS("dpCreatePlayer")) return create_player(a, ARG(1), ARG(2), ARG(3));
    if (IS("dpEnumPlayers") || IS("dpEnumGroups"))
        return enumerate(a, IS("dpEnumGroups"), 0, ARG(1), ARG(2), ARG(3));
    if (IS("dpEnumGroupPlayers")) return enumerate(a, 0, ARG(1), ARG(2), ARG(3), ARG(4));
    if (IS("dpCreateGroup")) {
        if (a->host != a->stats.local_peer_id || !span(ARG(1), 2)) return BAD;
        uint8_t name[PN] = {0};
        if (!string(g, ARG(2), name, PN)) return BAD;
        Group *free_group = group(a, 0);
        if (!free_group) return FULL;
        Group *gr = sync_group(a, 60000 + (free_group - a->groups), name, NULL);
        if (!gr) return FULL;
        g_put_u16(g, ARG(1), gr->id);
        send_group(a, 0, gr, 0);
        return OK;
    }
    uint16_t id = ARG(1);
    if (!id) return BAD;
    if (IS("dpAddPlayerToGroup")) {
        Group *gr = group(a, id);
        uint16_t pid = ARG(2);
        Player *m = pid ? player(a, pid) : NULL;
        if (!gr || !m || (m->owner != a->stats.local_peer_id && a->host != a->stats.local_peer_id))
            return BAD;
        sync_group(a, id, gr->name, m);
        send_group(a, 0, gr, pid);
        return OK;
    }
    Player *p = player(a, id);
    if (IS("dpGetPlayerData")) {
        if (!ARG(4)) return BAD;
        uint32_t key = ARG(2);
        if (a->preview && u16(a->preview) == id && (key == 1 || key == 2)) {
            uint32_t len = a->preview[1 + PN + key];
            if (!len || len > (key == 1 ? 80u : 32u)) return EMPTY;
            return copy_out(g, ARG(3), ARG(4), a->preview + 4 + PN + 80 * (key - 1), len);
        }
        Var *v = p ? variable(p, key, 0) : NULL;
        if (!v) return EMPTY;
        return copy_out(g, ARG(3), ARG(4), v->bytes, v->len);
    }
    if (!p) return EMPTY;
    if (IS("dpGetPlayerName")) {
        uint32_t buf = ARG(2), cap = ARG(3), n = strlen((char *)p->name);
        if (!cap || !span(buf, cap)) return BAD;
        if (n >= cap) n = cap - 1;
        g_write(g, buf, p->name, n);
        g_put_u8(g, buf + n, 0);
        return OK;
    }
    if (p->owner != a->stats.local_peer_id) return BAD;
    if (IS("dpDestroyPlayer")) {
        send_player(a, 0, p, 0);
        remove_player(a, p);
        advertise(a, 0);
        return OK;
    }
    if (IS("dpSetPlayerData")) {
        uint32_t key = ARG(2), buf = ARG(3), n = ARG(4);
        if (n > LIMIT) return BADSIZE;
        if (!span(buf, n)) return BAD;
        uint8_t bytes[LIMIT];
        g_read(g, buf, bytes, n);
        int r = store_var(a, p, key, bytes, n, 0);
        if (r) return r;
        send_var(a, 0, p, variable(p, key, 0));
        if (key <= 2) advertise(a, 0);
        return OK;
    }
    if (IS("dpSend")) return game_send(a, p, ARG(2), ARG(3), ARG(4), ARG(5));
    return BAD;
#undef ARG
#undef IS
}
static int dispatch(Cpu *c, PlayableRuntime *rt, const char *dll, const char *sym, uint32_t site) {
    (void)site;
    int size = !strcmp(dll, "anet2.dll") ? NITRO : BASE;
    playable_ret_cdecl(c, rt->anet ? request(c, rt->anet, size, sym) : BAD);
    return 1;
}
void playable_anet_register(PlayableRuntime *rt) {
    static const char *const symbols[] = {"dpEnumTransports",
                                          "dpCreate",
                                          "dpDestroy",
                                          "dpFreeze",
                                          "dpEnumSessions",
                                          "dpOpen",
                                          "dpClose",
                                          "dpGetSessionDesc",
                                          "dpSetGameServer",
                                          "dpCreatePlayer",
                                          "dpDestroyPlayer",
                                          "dpEnumPlayers",
                                          "dpGetPlayerName",
                                          "dpGetPlayerData",
                                          "dpSetPlayerData",
                                          "dpCreateGroup",
                                          "dpEnumGroups",
                                          "dpAddPlayerToGroup",
                                          "dpEnumGroupPlayers",
                                          "dpSend",
                                          "dpReceive",
                                          "dp_enableDebugPrint",
                                          "dprintf",
                                          "dpReportCrash",
                                          "dpEnumApp",
                                          "dpGetAppVersion",
                                          "dpDownloadUpdate"};
    for (unsigned i = 0; i < sizeof symbols / sizeof *symbols; i++) {
        playable_iat_register(rt->dispatch, "anet2.dll", symbols[i], dispatch);
        playable_iat_register(rt->dispatch, "anetdll.dll", symbols[i], dispatch);
    }
}
