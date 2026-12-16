interface Peer {
  id: number
  pc?: RTCPeerConnection
  timer?: number
  channels: RTCDataChannel[]
  candidates: RTCIceCandidateInit[]
  queue: Promise<void>
  mode?: 'ws-relay' | 'webrtc-p2p'
  seq: number
  rtt: number
  sent?: number
}
type Negotiation = Partial<RTCSessionDescriptionInit> & { fallback?: boolean, candidate?: RTCIceCandidateInit }
import type { NetBridge, NetState, BridgeOptions, SignalRequest, SignalResponse } from '../../types/net';
const defaultIce = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun.cloudflare.com:3478' },
];
const labels = ['anet-rel', 'anet-unrel'];
const bytes = (s: string) => Uint8Array.from(atob(s), c => c.charCodeAt(0));
function base64(data: Uint8Array) {
  let s = '';
  for (let i = 0; i < data.length; i += 8192) s += String.fromCharCode(...data.subarray(i, i + 8192));
  return btoa(s);
}

async function transform(data: Uint8Array, stream: CompressionStream | DecompressionStream) {
  const reader = new Blob([data]).stream().pipeThrough(stream).getReader();
  const chunks = [];
  let length = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    length += value.length;
    if (length > 131072) {
      await reader.cancel();
      throw new Error('Invite too large');
    }
    chunks.push(value);
  }
  return new Uint8Array(await new Blob(chunks).arrayBuffer());
}

async function encodeInvite(prefix: string, sdp: string) {
  let data = new TextEncoder().encode(JSON.stringify({ v: 1, sdp }));
  try {
    const compressed = await transform(data, new CompressionStream('deflate-raw'));
    if (compressed[0] !== 123) data = compressed;
  }
  catch { /* Older engines can still exchange raw JSON. */ }
  return prefix + base64(data).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
}

async function decodeInvite(prefix: string, input: string) {
  const code = input.trim();
  if (!code.startsWith(prefix) || code.length > 180000) throw new Error('Expected ' + prefix + ' invite');
  let data = bytes(code.slice(prefix.length).replaceAll('-', '+').replaceAll('_', '/'));
  // The encoder reserves a leading '{' for raw JSON.
  if (data[0] !== 123) data = await transform(data, new DecompressionStream('deflate-raw'));
  const { v, sdp } = JSON.parse(new TextDecoder().decode(data));
  if (v !== 1 || typeof sdp !== 'string') throw new Error('Invalid invite');
  return sdp;
}

async function gather(pc: RTCPeerConnection) {
  if (pc.iceGatheringState === 'complete') return;
  await new Promise(resolve => {
    const finish = () => {
      clearTimeout(timer);
      pc.removeEventListener('icegatheringstatechange', check);
      resolve(undefined);
    };
    const check = () => { if (pc.iceGatheringState === 'complete') finish(); };
    const timer = setTimeout(finish, 2500);
    pc.addEventListener('icegatheringstatechange', check);
  });
}

export function createNetBridge({
  iceServers = defaultIce, signalUrl = '/signal', allowRelay = true, fallbackMs = 10000,
  onLinkChange, onPeerEvent, onMessage, onStatus,
}: BridgeOptions = {}): NetBridge {
  const peers = new Map<number, Peer>();
  let socket: WebSocket | null, heartbeat: number | null, pending: ((reason: Error) => void) | null, relayEnabled: boolean, generation = 0;
  let localPeerId = 0, isHost = false, roomCode = '', error = '';
  let txPackets = 0, rxPackets = 0, txBytes = 0, rxBytes = 0;
  const current = (p: Peer) => peers.get(p.id) === p;
  function getState(): NetState {
    const active = [...peers.values()].filter(p => p.mode);
    const transportMode = active.some(p => p.mode === 'ws-relay') ? 'ws-relay'
      : active.length ? 'webrtc-p2p' : 'offline';
    const invite = new URL(location.href);
    invite.searchParams.set('room', roomCode);
    return {
      connected: !!localPeerId, localPeerId, isHost, roomCode, inviteUrl: roomCode ? invite.href : '',
      peerCount: active.length, peers: active.map(p => p.id), transportMode,
      txPackets, rxPackets, txBytes, rxBytes, rttMs: Math.max(0, ...active.map(p => p.rtt)), error,
    };
  }
  const status = () => onStatus?.(getState());
  function link(id: number, host: boolean, code = '') {
    localPeerId = id;
    isHost = host;
    roomCode = code;
    onLinkChange?.(+!!id, id, +host);
    status();
  }
  function remove(p: Peer) {
    if (!current(p)) return;
    peers.delete(p.id);
    clearTimeout(p.timer);
    p.pc?.close();
    if (p.mode) onPeerEvent?.(p.id, 0);
    status();
  }
  function disconnect() {
    generation++;
    clearInterval(heartbeat!);
    heartbeat = null;
    pending?.(new Error('Disconnected'));
    pending = null;
    socket?.close();
    socket = null;
    error = '';
    for (const p of peers.values()) remove(p);
    txPackets = rxPackets = txBytes = rxBytes = 0;
    if (localPeerId) link(0, false);
    else status();
  }
  function post(message: SignalRequest) {
    if (socket?.readyState !== 1) return false;
    const text = JSON.stringify(message);
    if (text.length > 131072) return false;
    socket.send(text);
    return true;
  }

  function transmit(p: Peer, channel: number, msgType: number, data: Uint8Array) {
    if (!p.mode) return false;
    if (p.mode === 'ws-relay') {
      return post({ type: 'relay', to: p.id, channel, msgType, dataB64: base64(data) });
    }
    const dc = p.channels[channel];
    if (dc.readyState !== 'open') return false;
    const frame = new Uint8Array(data.length + 4);
    frame[0] = msgType;
    frame.set(data, 4);
    try { dc.send(frame); return true; }
    catch { return false; }
  }
  function send(channel: number, targetPeerId: number, msgType: number, payload: Uint8Array | ArrayBuffer) {
    if (![0, 1].includes(channel) || !Number.isInteger(msgType) || msgType < 1 || msgType > 12) return 0;
    const data = payload instanceof Uint8Array ? payload : new Uint8Array(payload);
    let sent = 0;
    for (const p of peers.values()) {
      if (targetPeerId !== 0 && p.id !== targetPeerId) continue;
      if (transmit(p, channel, msgType, data)) {
        txPackets++;
        txBytes += data.length;
        sent++;
      }
    }
    return sent;
  }
  // Type zero is transport-only. Leave ActiveNet's own clock probes (9/10)
  // untouched, and exclude transport probes from game packet counters.
  function ping(p: Peer) {
    if (!p.mode) return;
    p.sent = performance.now();
    transmit(p, 0, 0, Uint8Array.of(0, ++p.seq & 255));
  }
  function receive(p: Peer, channel: number, type: number, data: Uint8Array) {
    if (type === 0) {
      if (data.length !== 2) return;
      if (!data[0]) transmit(p, 0, 0, Uint8Array.of(1, data[1]));
      else if (data[1] === (p.seq & 255)) {
        p.rtt = Math.max(1, Math.round(performance.now() - p.sent!));
        status();
      }
      return;
    }
    if (type > 12) return;
    rxPackets++;
    rxBytes += data.length;
    onMessage?.(p.id, type, data, channel);
  }
  function activate(p: Peer, mode: Peer["mode"]) {
    clearTimeout(p.timer);
    const joined = !p.mode;
    p.mode = mode;
    if (joined) onPeerEvent?.(p.id, 1);
    if (!heartbeat) heartbeat = setInterval(() => peers.forEach(ping), 2000);
    ping(p);
    status();
  }
  function fail(p: Peer, remote = false) {
    if (!current(p) || p.mode === 'ws-relay') return;
    if (roomCode && relayEnabled) {
      // Coordinate over the same ordered socket before forwarding any data.
      if (!remote) post({ type: 'signal', to: p.id, payload: { fallback: true } });
      p.pc?.close();
      activate(p, 'ws-relay');
    } else {
      if (roomCode) remove(p);
      else disconnect();
      error = 'Peer disconnected or unreachable';
      status();
    }
  }
  function bind(p: Peer, dc: RTCDataChannel) {
    const ch = labels.indexOf(dc.label);
    if (ch < 0 || p.channels[ch]) return dc.close();
    p.channels[ch] = dc;
    dc.binaryType = 'arraybuffer';
    dc.onopen = () => {
      if (current(p) && !p.mode && labels.every((_, i) => p.channels[i]?.readyState === 'open')) {
        activate(p, 'webrtc-p2p');
      }
    };
    dc.onclose = () => fail(p);
    dc.onmessage = ({ data }) => {
      if (!current(p) || p.mode === 'ws-relay' || !(data instanceof ArrayBuffer) || data.byteLength < 4) return;
      receive(p, ch, new Uint8Array(data)[0], new Uint8Array(data, 4));
    };
  }
  function add(id: number, initiator: boolean) {
    const p: Peer = { id, channels: [], candidates: [], queue: Promise.resolve(), seq: 0, rtt: 0 };
    peers.set(id, p);
    try {
      const pc = p.pc = new RTCPeerConnection({ iceServers });
      pc.onconnectionstatechange = () => { if (pc.connectionState === 'failed') fail(p); };
      pc.ondatachannel = e => bind(p, e.channel);
      if (initiator) {
        bind(p, pc.createDataChannel(labels[0], { ordered: true }));
        bind(p, pc.createDataChannel(labels[1], { ordered: false, maxRetransmits: 0 }));
      }
      if (roomCode) {
        pc.onicecandidate = ({ candidate }) => {
          if (candidate && current(p) && !p.mode) post({ type: 'signal', to: id, payload: { candidate } });
        };
        p.timer = setTimeout(() => fail(p), fallbackMs);
        if (initiator) negotiate(p, null);
      }
    } catch (err) {
      if (!roomCode) throw err;
      fail(p);
    }
    return p;
  }
  function negotiate(p: Peer, payload: Negotiation | null) {
    if (payload?.fallback) return fail(p, true);
    if (p.mode) return;
    p.queue = p.queue.then(async () => {
      if (!current(p) || p.mode) return;
      const pc = p.pc!;
      if (payload?.candidate) {
        if (pc.remoteDescription) await pc.addIceCandidate(payload.candidate);
        else p.candidates.push(payload.candidate);
        return;
      }
      if (payload) {
        const expected = localPeerId > p.id ? 'answer' : 'offer';
        if (payload.type !== expected) return;
        await pc.setRemoteDescription(payload as RTCSessionDescriptionInit);
        for (const c of p.candidates.splice(0)) await pc.addIceCandidate(c);
        if (expected === 'answer') return;
      }
      await pc.setLocalDescription();
      if (current(p) && !p.mode) post({ type: 'signal', to: p.id, payload: pc.localDescription! });
    }).catch(() => fail(p));
  }
  function connect(request: SignalRequest, url?: string): Promise<string> {
    disconnect();
    const ws = socket = new WebSocket(url || signalUrl);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => stop('Signaling timeout'), 12000);
      pending = reason => { clearTimeout(timer); reject(reason); };
      function stop(message: string) {
        if (socket !== ws) return;
        pending?.(new Error(message));
        pending = null;
        disconnect();
        error = message;
        status();
      }
      ws.onopen = () => { if (socket === ws) post(request); };
      ws.onclose = () => stop('Signaling disconnected');
      ws.onmessage = ({ data }) => {
        if (socket !== ws) return;
        let m: SignalResponse;
        try { m = JSON.parse(data); } catch { return; }
        if (!m || typeof m !== 'object') return;
        const p = 'from' in m ? peers.get(m.from) : undefined;
        switch (m.type) {
          case 'error':
            if (pending) stop(m.message);
            break;
          case 'created': case 'joined':
            clearTimeout(timer);
            pending = null;
            relayEnabled = allowRelay && m.allowRelay !== false;
            link(m.peerId, m.isHost, m.room);
            for (const id of m.peers) add(id, localPeerId > id);
            resolve(roomCode);
            break;
          case 'peer-joined':
            add(m.peerId, localPeerId > m.peerId);
            break;
          case 'peer-left':
            if (peers.has(m.peerId)) remove(peers.get(m.peerId)!);
            if (!isHost && localPeerId === m.newHostPeerId) link(localPeerId, true, roomCode);
            break;
          case 'signal':
            if (p && m.payload) negotiate(p, m.payload as Negotiation);
            break;
          case 'relay':
            if (p?.mode === 'ws-relay') {
              let body;
              try { body = bytes(m.dataB64); } catch { return; }
              receive(p, m.channel, m.msgType, body);
            }
            break;
        }
      };
    });
  }

  async function direct(offer?: string) {
    disconnect();
    const token = generation;
    const host = offer === undefined;
    try {
      const sdp = host ? null : await decodeInvite('I76O-', offer);
      if (token !== generation) throw new Error('Disconnected');
      link(host ? 1 : 2, host);
      const p = add(host ? 2 : 1, host);
      if (!host) await p.pc!.setRemoteDescription({ type: 'offer', sdp: sdp! });
      await p.pc!.setLocalDescription();
      await gather(p.pc!);
      const code = await encodeInvite(host ? 'I76O-' : 'I76A-', p.pc!.localDescription!.sdp);
      if (!current(p)) throw new Error('Disconnected');
      return code;
    } catch (err) {
      if (generation === token) disconnect();
      throw err;
    }
  }
  async function completeDirectOffer(answer: string) {
    const p = peers.get(2);
    if (roomCode || !isHost || !p) throw new Error('Create an offer first');
    const sdp = await decodeInvite('I76A-', answer);
    if (!current(p)) throw new Error('Disconnected');
    await p.pc!.setRemoteDescription({ type: 'answer', sdp });
    if (!current(p)) throw new Error('Disconnected');
  }

  return {
    hostRoom: url => connect({ type: 'create' }, url),
    joinRoom: (room, url) => connect({ type: 'join', room: room.trim().toUpperCase() }, url),
    createDirectOffer: () => direct(), acceptDirectOffer: code => direct(code), completeDirectOffer,
    send, disconnect, getState, getStats: getState,
    get roomCode() { return roomCode; },
    get inviteUrl() { return getState().inviteUrl; },
    get transportMode() { return getState().transportMode; },
  };
}

// Lock-free SPSC SharedArrayBuffer ring for main-thread -> Worker network
// delivery while the Worker blocks inside Atomics.wait() / synchronous WASM.
// Layout: header 64 bytes (Int32[0]=writePos, Int32[1]=readPos, Int32[2]=cap,
// Int32[3]=dropped) followed by `cap` bytes of 4-byte-aligned records:
//   [u32 kind (1=link, 2=peer, 3=rx)][u32 a][u32 b][u32 c][payload bytes...]
const CONTROL_RESERVE = 4096;
export function createNetRxRing(capacity = 262144) {
  const cap = 1 << Math.ceil(Math.log2(Math.max(CONTROL_RESERVE * 2, capacity)));
  const sab = new SharedArrayBuffer(64 + cap);
  new Int32Array(sab, 0, 16)[2] = cap;
  return sab;
}

export function pushNetRxEvent(sab: SharedArrayBuffer | null, kind: 1 | 2 | 3, a: number, b: number, c: number, payload: Uint8Array | null = null) {
  if (!sab) return false;
  const hdr = new Int32Array(sab, 0, 16);
  const cap = hdr[2];
  const mask = cap - 1;
  const len = payload ? payload.byteLength : 0;
  const recBytes = 16 + ((len + 3) & ~3);
  if (recBytes >= cap) {
    Atomics.add(hdr, 3, 1);
    return false;
  }
  const w = Atomics.load(hdr, 0);
  const r = Atomics.load(hdr, 1);
  const used = (w - r + cap) & mask;
  // Leave room for link and peer changes even when the worker stalls.
  const freeBytes = cap - 1 - used;
  if (freeBytes < recBytes + (kind === 3 ? CONTROL_RESERVE : 0)) {
    Atomics.add(hdr, 3, 1);
    return false;
  }
  const data = new Uint8Array(sab, 64, cap);
  const rec = new ArrayBuffer(16);
  const dv = new DataView(rec);
  dv.setUint32(0, kind >>> 0, true);
  dv.setUint32(4, a >>> 0, true);
  dv.setUint32(8, b >>> 0, true);
  dv.setUint32(12, kind === 3 ? (len >>> 0) : (c >>> 0), true);
  const hdrBytes = new Uint8Array(rec);
  const first = Math.min(16, cap - w);
  data.set(hdrBytes.subarray(0, first), w);
  if (first < 16) data.set(hdrBytes.subarray(first), 0);
  if (len > 0 && payload) {
    const pOff = (w + 16) & mask;
    const pFirst = Math.min(len, cap - pOff);
    data.set(payload.subarray(0, pFirst), pOff);
    if (pFirst < len) data.set(payload.subarray(pFirst, len), 0);
  }
  Atomics.store(hdr, 0, (w + recBytes) & mask);
  return true;
}

export function drainNetRxEvents(sab: SharedArrayBuffer, onEvent: (kind: number, a: number, b: number, c: number, payload: Uint8Array|null) => void, scratch: Uint8Array | null = null) {
  if (!sab) return 0;
  const hdr = new Int32Array(sab, 0, 16);
  const cap = hdr[2];
  const mask = cap - 1;
  const data = new Uint8Array(sab, 64, cap);
  let r = Atomics.load(hdr, 1);
  const w = Atomics.load(hdr, 0);
  const recBytes = new Uint8Array(16);
  const dv = new DataView(recBytes.buffer);
  let count = 0;
  while (r !== w) {
    const first = Math.min(16, cap - r);
    recBytes.set(data.subarray(r, r + first), 0);
    if (first < 16) recBytes.set(data.subarray(0, 16 - first), first);
    const kind = dv.getUint32(0, true);
    const a = dv.getUint32(4, true);
    const b = dv.getUint32(8, true);
    const c = dv.getUint32(12, true);
    const len = kind === 3 ? c : 0;
    const step = 16 + ((len + 3) & ~3);
    let payload = null;
    if (kind === 3) {
      payload = scratch && scratch.byteLength >= len ? scratch.subarray(0, len) : new Uint8Array(len);
      const pOff = (r + 16) & mask;
      const pFirst = Math.min(len, cap - pOff);
      payload.set(data.subarray(pOff, pOff + pFirst), 0);
      if (pFirst < len) payload.set(data.subarray(0, len - pFirst), pFirst);
    }
    r = (r + step) & mask;
    Atomics.store(hdr, 1, r);
    onEvent(kind, a, b, c, payload);
    count++;
  }
  return count;
}
