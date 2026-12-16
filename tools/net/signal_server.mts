// Attach to an existing HTTP(S) server or run with node signal_server.mts --port 8769.
import { createServer } from 'node:http';
import { createHash, randomInt } from 'node:crypto';
import { isUtf8 } from 'node:buffer';
import { pathToFileURL } from 'node:url';

const LIMIT = 128 * 1024;
const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const newCode = () => Array.from({ length: 4 }, () => alphabet[randomInt(alphabet.length)]).join('');

// RFC 6455, text messages only. No extensions negotiated. Bound fragmented
// messages as well as individual frames and disconnect slow consumers.
function websocket(socket: import('node:http').Socket, onText: (text: string) => void, onLeave: () => void) {
  let buffer = Buffer.alloc(0), fragments: Buffer | null = null, size = 0, ended = false;
  function leave() {
    if (ended) return;
    ended = true;
    onLeave();
  }
  socket.on('error', () => socket.destroy());
  socket.on('end', () => socket.end());
  socket.on('close', leave);

  function write(opcode: number, body: Buffer) {
    if (ended || !socket.writable) return;
    if (socket.writableLength > 16 * LIMIT) return socket.destroy();
    const n = body.length;
    const header = Buffer.alloc(n < 126 ? 2 : n <= 65535 ? 4 : 10);
    header[0] = 128 | opcode;
    header[1] = n < 126 ? n : n <= 65535 ? 126 : 127;
    if (header.length === 4) header.writeUInt16BE(n, 2);
    if (header.length === 10) header.writeUInt32BE(n, 6);
    socket.write(Buffer.concat([header, body]));
  }
  function close(code: number, body = Buffer.from([code >> 8, code & 255])) {
    write(8, body);
    leave();
    socket.end();
    socket.setTimeout(1000, () => socket.destroy());
  }
  const client = {
    alive: true, relays: new Set<number>(),
    ping: () => write(9, Buffer.alloc(0)),
    send(message: unknown) {
      let data;
      try { data = Buffer.from(JSON.stringify(message)); }
      catch { return; } // A peer may send JSON too deeply nested to re-serialize.
      if (data.length <= LIMIT) write(1, data);
    },
    destroy: () => socket.destroy(),
    close: () => close(1001),
  };
  socket.on('data', chunk => {
    buffer = buffer.length ? Buffer.concat([buffer, chunk]) : chunk;
    while (!ended && buffer.length >= 2) {
      const fin = buffer[0] & 128, op = buffer[0] & 15;
      if ((buffer[0] & 112) || !(buffer[1] & 128)) return close(1002);
      let n = buffer[1] & 127;
      if (op >= 8 && (!fin || n > 125)) return close(1002);
      const start = n === 127 ? 10 : n === 126 ? 4 : 2;
      if (buffer.length < start + 4) return;
      if (start === 10) {
        if (buffer[2] & 128) return close(1002);
        if (buffer.readUInt32BE(2)) return close(1009);
        n = buffer.readUInt32BE(6);
        if (n <= 65535) return close(1002);
      } else if (start === 4) {
        n = buffer.readUInt16BE(2);
        if (n < 126) return close(1002);
      }
      if (n > LIMIT || (op < 8 && size + n > LIMIT)) return close(1009);
      const end = start + 4 + n;
      if (buffer.length < end) return;
      const body = buffer.subarray(start + 4, end);
      for (let i = 0; i < n; i++) body[i] ^= buffer[start + (i & 3)];
      buffer = buffer.subarray(end);
      if (op === 8) {
        if (n === 1) return close(1002);
        if (n >= 2) {
          const code = body.readUInt16BE();
          if (code < 1000 || [1004,1005,1006].includes(code) ||
              (code > 1014 && code < 3000) || code >= 5000) return close(1002);
          if (!isUtf8(body.subarray(2))) return close(1007);
        }
        return close(1000, body);
      }
      if (op === 9) { write(10, body); continue; }
      if (op === 10) { client.alive = true; continue; }
      if (op === 2) return close(1003);
      if (op !== (fragments ? 0 : 1)) return close(1002);
      if (!fin || fragments) {
        fragments ??= Buffer.allocUnsafe(LIMIT);
        body.copy(fragments, size);
        size += n;
      }
      if (!fin) continue;
      const message = fragments ? fragments.subarray(0, size) : body;
      fragments = null;
      size = 0;
      if (!isUtf8(message)) return close(1007);
      onText(message.toString());
    }
  });
  return client;
}

export function attachSignalServer(httpServer: import('node:http').Server, { path = '/signal', allowRelay = true } = {}) {
  type Client = ReturnType<typeof websocket>;
  type Room = { code: string; peers: Map<number, Client>; next: number };
  const rooms = new Map<string, Room>(), clients = new Set<Client>();
  const upgrade: import('node:http').Upgrade = (req, socket, head) => {
    if (req.url.split('?')[0] !== path) {
      if (httpServer.listenerCount('upgrade') === 1) socket.destroy();
      return;
    }
    const h = req.headers, key = h['sec-websocket-key'];
    if (req.method !== 'GET' || h.upgrade?.toLowerCase() !== 'websocket' ||
        !/\bupgrade\b/i.test(h.connection ?? '') || h['sec-websocket-version'] !== '13' ||
        !/^[a-zA-Z0-9+/]{22}==$/.test(key ?? '')) {
      socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
      return;
    }
    const accept = createHash('sha1').update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
    socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\n' +
      'Connection: Upgrade\r\nSec-WebSocket-Accept: ' + accept + '\r\n\r\n');

    let room: Room | undefined, peerId: number;
    const client = websocket(socket, receive, () => {
      clients.delete(client);
      if (!room) return;
      room.peers.delete(peerId);
      for (const peer of room.peers.values()) peer.relays.delete(peerId);
      if (!room.peers.size) rooms.delete(room.code);
      else {
        const newHostPeerId = Math.min(...room.peers.keys());
        for (const p of room.peers.values()) p.send({ type: 'peer-left', peerId, newHostPeerId });
      }
    });
    clients.add(client);
    const error = (message: string) => client.send({ type: 'error', message });
    function receive(text: string) {
      let m;
      try { m = JSON.parse(text); } catch { return error('Invalid JSON'); }
      if (m?.type === 'create' || m?.type === 'join') {
        if (room) return error('Already in room');
        const isHost = m.type === 'create';
        if (isHost) {
          let code;
          do { code = newCode(); } while (rooms.has(code));
          room = { code, peers: new Map(), next: 1 };
          rooms.set(code, room);
        } else {
          const found = rooms.get(typeof m.room === 'string' ? m.room.trim().toUpperCase() : '');
          if (!found) return error('Room not found');
          if (found.peers.size >= 8) return error('Room full');
          room = found;
        }
        peerId = room.next++;
        const peers = [...room.peers.keys()];
        client.send({ type: isHost ? 'created' : 'joined', room: room.code, peerId, isHost,
          peers, hostPeerId: peers[0], allowRelay: allowRelay ? undefined : false });
        for (const p of room.peers.values()) p.send({ type: 'peer-joined', peerId });
        room.peers.set(peerId, client);
        return;
      }
      const dest = room?.peers.get(m?.to);
      if (!dest || dest === client) return error('Unknown peer');
      if (m.type === 'signal') {
        if (allowRelay && m.payload?.fallback === true) {
          client.relays.add(m.to);
          dest.relays.add(peerId);
        }
        dest.send({ type: 'signal', from: peerId, payload: m.payload });
      } else if (m.type === 'relay' && client.relays.has(m.to) && [0,1].includes(m.channel) &&
                 Number.isInteger(m.msgType) && m.msgType >= 0 && m.msgType <= 12 &&
                 typeof m.dataB64 === 'string' && /^[A-Za-z0-9+/]*={0,2}$/.test(m.dataB64)) {
        dest.send({ type: 'relay', from: peerId, channel: m.channel, msgType: m.msgType, dataB64: m.dataB64 });
      } else error('Unsupported message');
    }
    if (head.length) socket.unshift(head);
  }
  httpServer.on('upgrade', upgrade);
  const heartbeat = setInterval(() => {
    for (const c of clients) {
      if (!c.alive) c.destroy();
      else { c.alive = false; c.ping(); }
    }
  }, 30000);
  heartbeat.unref();
  function close() {
    clearInterval(heartbeat);
    httpServer.off('upgrade', upgrade);
    httpServer.off('close', close);
    for (const c of clients) c.close();
  }
  httpServer.once('close', close);
  return { close };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const index = process.argv.indexOf('--port');
  const port = index < 0 ? 8769 : Number(process.argv[index + 1]);
  const server = createServer((req, res) => res.writeHead(404).end());
  attachSignalServer(server);
  server.listen(port, () => console.log('Listening on ws://localhost:' + server.address().port + '/signal'));
}
