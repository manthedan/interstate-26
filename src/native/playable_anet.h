#ifndef I76_PLAYABLE_ANET_H
#define I76_PLAYABLE_ANET_H
/* Locked Phase 5 ABI — Clean-Room ActiveNet (anet2.dll / anetdll.dll) Bridge.
 * Implemented by:
 *   - src/native/playable_anet.c        (Slice 5A)
 *   - web/net/playable_net.mjs          (Slice 5B)
 *   - tools/lift/test_playable_anet.c   (Slice 5A)
 *
 * Bridges all ActiveNet imports used by Nitro Pack (anet2.dll: nitro.exe +
 * nitshell.dll) and Base Interstate '76 (anetdll.dll: i76.exe + i76shell.dll)
 * onto an asynchronous message-passing transport (WebRTC P2P DataChannels in
 * the browser, or in-process / loopback channels in native tests).
 *
 * ZERO blocking sockets inside C; ZERO Activision binary code.
 */
#include "playable_dispatch.h"
#include <stddef.h>
#include <stdint.h>

/* Wire channel delivery classes */
typedef enum PlayableAnetChannel {
    PLAYABLE_ANET_CH_RELIABLE = 0,   /* Ordered, reliable (lobby, roster, chat, damage, VCF) */
    PLAYABLE_ANET_CH_UNRELIABLE = 1, /* Unordered, maxRetransmits=0 UDP-like (car state) */
} PlayableAnetChannel;

/* Wire protocol message types shared identically between playable_anet.c and
 * web/net/playable_net.mjs (binary framing: [u8 msg_type][u8 flags][u16 reserved] + body). */
typedef enum PlayableAnetWireType {
    ANET_WIRE_GAME_DATA     = 1,  /* dpSend payload: [u16 from_dpid][u16 to_dpid][u32 flags][raw bytes] */
    ANET_WIRE_SESSION_ADV   = 2,  /* Host session advertisement (dp_session_t metadata + host peer) */
    ANET_WIRE_JOIN_REQ      = 3,  /* Peer requests to join active session */
    ANET_WIRE_JOIN_ACK      = 4,  /* Host accepts join + assigns peer dpid range + full snapshot */
    ANET_WIRE_PLAYER_ADD    = 5,  /* Player created: [u16 dpid][u32 peer_id][u8 flags][name...] */
    ANET_WIRE_PLAYER_DEL    = 6,  /* Player destroyed: [u16 dpid][u32 peer_id] */
    ANET_WIRE_PLAYER_DATA   = 7,  /* dpSetPlayerData sync: [u16 dpid][u32 key][u32 len][bytes...] */
    ANET_WIRE_GROUP_SYNC    = 8,  /* Group create / membership sync */
    ANET_WIRE_PING          = 9,  /* Clock/RTT probe: [u32 seq][u32 sender_ms] */
    ANET_WIRE_PONG          = 10, /* Clock/RTT reply: [u32 seq][u32 echo_ms][u32 responder_ms] */
    ANET_WIRE_SESSION_CLOSE = 11, /* Host closes session or migrates host to new peer_id */
    ANET_WIRE_SESSION_QUERY = 12, /* Peer asks room peers to re-advertise any open session */
} PlayableAnetWireType;

/* Outbound frame callback invoked by playable_anet.c whenever the guest or
 * ActiveNet state machine sends a wire message.
 * target_peer_id == 0 means broadcast to every connected peer in the room. */
typedef void (*PlayableAnetTxCb)(
    void *user,
    PlayableAnetChannel channel,
    uint32_t target_peer_id,
    PlayableAnetWireType msg_type,
    const uint8_t *payload,
    uint32_t payload_len);

PlayableAnet *playable_anet_create(PlayableRuntime *rt);
void playable_anet_destroy(PlayableAnet *anet);

/* Register all anet2.dll and anetdll.dll imports on rt->dispatch
 * (overrides the Phase 1 unavailable stubs in playable_win32.c). */
void playable_anet_register(PlayableRuntime *rt);

/* Set outbound wire callback (browser Worker forwards to WebRTC mesh). */
void playable_anet_set_tx_cb(PlayableAnet *anet, PlayableAnetTxCb cb, void *user);

/* Update local room membership state from WebRTC/signaling layer.
 * local_peer_id: stable positive integer (>0) assigned by room (1 = initial room creator).
 * connected: 1 when joined to a room (even solo host), 0 when offline.
 * is_room_host: 1 if this browser created the room / is designated host. */
void playable_anet_set_link(
    PlayableAnet *anet,
    int connected,
    uint32_t local_peer_id,
    int is_room_host);

/* Notify ActiveNet when a remote WebRTC peer connects (joined=1) or drops (joined=0). */
void playable_anet_peer_event(PlayableAnet *anet, uint32_t peer_id, int joined);

/* Deliver an inbound wire message received from remote peer `from_peer_id`. */
void playable_anet_rx(
    PlayableAnet *anet,
    uint32_t from_peer_id,
    PlayableAnetWireType msg_type,
    const uint8_t *payload,
    uint32_t payload_len,
    uint32_t now_ms);

/* Periodic pump (called on frame yields with current game clock now_ms) for
 * session re-advertisement, RTT pings, and deferred callback hygiene. */
void playable_anet_tick(PlayableAnet *anet, uint32_t now_ms);

/* Diagnostics & telemetry snapshot (matches browser HUD/status bar). */
typedef struct PlayableAnetStats {
    uint32_t connected;
    uint32_t local_peer_id;
    uint32_t is_host;
    uint32_t session_open;
    uint32_t peer_count;
    uint32_t player_count;
    uint32_t local_dpid;
    uint32_t tx_packets;
    uint32_t rx_packets;
    uint32_t tx_bytes;
    uint32_t rx_bytes;
    uint32_t rtt_ms;
} PlayableAnetStats;

void playable_anet_stats(const PlayableAnet *anet, PlayableAnetStats *out);

#endif /* I76_PLAYABLE_ANET_H */
