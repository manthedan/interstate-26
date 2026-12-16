import type { NetUiOptions } from '../../types/net';
// Keep all modal styles local so this works in both playable shells.
export function createNetUi({
  netBridge: net, toolbarEl, containerEl = document.body, initialRoomCode, onLog, onOpen, onClose,
}: NetUiOptions) {
  const button = document.createElement('button');
  button.id = 'btn-multiplayer';
  button.type = 'button';
  button.setAttribute('aria-haspopup', 'dialog');
  toolbarEl.insertBefore(button, toolbarEl.querySelector('#btn-settings'));
  const dialog = document.createElement('dialog');
  dialog.id = 'net-room';
  dialog.setAttribute('aria-labelledby', 'net-title');
  dialog.innerHTML = `
    <style>
      #net-room { color-scheme:dark; --gold:#f5b841; background:#141210; color:#faebd1;
        width:min(520px,94vw); padding:clamp(14px,4vw,24px); box-sizing:border-box;
        border:1px solid var(--gold); border-radius:9px; box-shadow:0 20px 80px #000b;
        font:14px/1.5 ui-monospace,monospace; text-align:left }
      #net-room::backdrop { background:#080706c9 }
      #net-room [hidden] { display:none!important }
      #net-room .row { display:flex; align-items:center; gap:10px; flex-wrap:wrap; margin:12px 0 }
      #net-room .stripe { flex:1; height:15px; background:linear-gradient(#f5b841 33%,#ea772d 33% 66%,#b43423 66%) }
      #net-room h2 { margin:0; font:italic 900 26px system-ui; text-transform:uppercase; letter-spacing:-.05em }
      #net-room button, #net-room input, #net-room textarea { box-sizing:border-box; min-width:0;
        border:1px solid #786248; border-radius:4px; background:#2b241c; color:inherit;
        font:inherit; padding:8px 12px }
      #net-room button { font-weight:bold; cursor:pointer }
      #net-room button:hover, #net-room :focus-visible { border-color:var(--gold); outline:1px solid var(--gold) }
      #net-room button:disabled { opacity:.5; cursor:wait }
      #net-room [aria-pressed=true], #net-room .primary { background:var(--gold); color:#141210 }
      #net-room input, #net-room textarea { background:#090806; width:100%; margin:5px 0 }
      #net-room textarea { display:block; resize:vertical; font-size:12px }
      #net-room input { flex:1; text-transform:uppercase; letter-spacing:.3em }
      #net-room .grow { flex:1 }
      #net-room output { display:block; font:bold 58px monospace; text-align:center;
        color:var(--gold); letter-spacing:.18em; padding-left:.18em }
      #net-room .panel { margin:18px 0; padding:15px 0; border-block:1px solid #59432d }
      #net-room .note { color:#d2b890; font-size:12px }
      #net-room strong, #net-room [role=status] { color:var(--gold) }
      #net-room [role=status] { overflow-wrap:anywhere; height:3em; overflow:auto }
      #net-disconnect { width:12ch }
      #net-room .panel { min-height:220px }
      #net-room #net-stats { min-height:1.5em }
    </style>
    <div class="row"><h2 id="net-title">Multiplayer</h2><div class="stripe"></div>
      <button id="net-close" aria-label="Close">×</button></div>
    <div class="row"><button class="grow" id="net-room-tab">Room Code</button>
      <button class="grow" id="net-direct-tab">Direct P2P</button></div>
    <div id="net-rooms" class="panel">
      <div id="net-create">
        <div class="row"><button class="primary grow" id="net-host">Host Room</button>
          <span class="note">Up to 8 players</span></div>
        <form class="row"><input id="net-code" placeholder="K9PX" aria-label="Room code"
          required maxlength="4" minlength="4" autocomplete="off" spellcheck="false">
          <button id="net-join">Join Room</button></form>
      </div>
      <div id="net-invite" hidden><output id="net-room-code"></output>
        <div class="row"><button class="grow" id="net-copy-link">Copy Invite Link</button></div></div>
      <div class="note">Room codes need a signaling server. For static hosting, choose Direct P2P.</div>
    </div>
    <div id="net-direct" class="panel" hidden>
      <div class="note">Two players · Zero server · Share codes privately.</div>
      <div class="row"><strong>01 / Host</strong><button id="net-offer">Create Offer</button>
        <button id="net-copy-offer" hidden>Copy Offer</button></div>
      <textarea id="net-offer-code" aria-label="Offer" placeholder="Guest · Paste offer here (I76O-…)" spellcheck="false"></textarea>
      <div class="row"><strong>02 / Guest</strong><button id="net-answer">Create Answer</button>
        <button id="net-copy-answer" hidden>Copy Answer</button></div>
      <textarea id="net-answer-code" aria-label="Answer" placeholder="Host · Paste answer here (I76A-…)" spellcheck="false"></textarea>
      <div class="row"><strong>03 / Host</strong><button id="net-finish">Connect</button></div>
    </div>
    <div role="status"></div>
    <textarea id="net-manual" aria-label="Copy manually" readonly hidden></textarea>
    <div class="row"><div class="grow"><strong id="net-mode"></strong>
      <div class="note" id="net-stats"></div></div><button id="net-disconnect">Disconnect</button></div>
    <div class="note">Once connected, open Multi-Melee → Host or Join → IPX (instant P2P) inside the game!</div>`;
  containerEl.append(dialog);
  function el(name: 'code'): HTMLInputElement;
  function el(name: 'offer-code'|'answer-code'|'manual'): HTMLTextAreaElement;
  function el(name: string): HTMLElement;
  function el(name: string) {
    return (dialog.querySelector('#net-' + name) as HTMLElement);
  }
  const notice = (dialog.querySelector('[role=status]') as HTMLElement);
  const controls = (dialog.querySelectorAll('.panel button, .panel input, .panel textarea') as NodeListOf<HTMLButtonElement | HTMLInputElement | HTMLTextAreaElement>);
  let action = 0, timer: number | undefined, pending = false, firstPeer = true;
  function busy(value: boolean) {
    pending = value;
    for (const control of controls) control.disabled = value;
    el('disconnect').textContent = value ? 'Cancel' : 'Disconnect';
    clearTimeout(timer);
    if (value) timer = setTimeout(() => cancel('Connection timed out. Try again.'), 15000);
  }
  function cancel(message = '') {
    action++;
    if (notice.textContent === 'Copying…') notice.textContent = '';
    if (!pending) return;
    net.disconnect();
    el('copy-answer').hidden = el('copy-offer').hidden = true;
    busy(false);
    notice.textContent = message;
    render();
  }
  let last = net.getState(), when = performance.now(), rates = '0/0';
  let reportedError = '';
  function render() {
    const s = net.getState();
    const now = performance.now();
    if (now - when >= 1000 || !s.connected) {
      const rate = (key: 'rxBytes' | 'txBytes' | 'txPackets' | 'rxPackets') => Math.max(0, Math.round((s[key] - last[key]) * 1000 / (now - when || 1)));
      rates = rate('txPackets') + '/' + rate('rxPackets');
      last = s;
      when = now;
    }
    const title = s.roomCode ? 'Room ' + s.roomCode : 'P2P Direct';
    const ping = s.rttMs ? s.rttMs + 'ms' : '—';
    button.textContent = s.connected
      ? title + ' · ' + (1 + s.peerCount) + 'P' + (s.rttMs ? ' · ' + ping : '') : 'Multiplayer';
    el('room-code').textContent = s.roomCode;
    el('create').hidden = !!s.roomCode;
    el('invite').hidden = !s.roomCode;
    const mode = s.transportMode === 'ws-relay' ? 'WS Relay' : s.transportMode === 'webrtc-p2p'
      ? 'Direct P2P' : s.connected ? 'Waiting' : 'Offline';
    el('mode').textContent = mode + ' · ' + s.peerCount + (s.peerCount === 1 ? ' peer' : ' peers');
    el('stats').textContent = 'Ping ' + ping + ' · Tx/Rx ' + rates + ' pkt/s';
    // The periodic stats refresh must not undo a tab change or newer feedback.
    if (s.error && s.error !== reportedError) notice.textContent = s.error;
    reportedError = s.error;
  }
  function tab(direct: boolean) {
    if (el('rooms').hidden === direct && el('room-tab').hasAttribute('aria-pressed')) return;
    cancel();
    el('rooms').hidden = direct;
    el('direct').hidden = !direct;
    el('room-tab').setAttribute('aria-pressed', String(!direct));
    el('direct-tab').setAttribute('aria-pressed', String(direct));
    notice.textContent = '';
    el('manual').hidden = true;
  }
  function open() { render(); dialog.showModal(); onOpen?.(); }
  function close() {
    cancel();
    dialog.close();
    if (onClose) onClose();
    else ((document.querySelector('#screen') as HTMLCanvasElement) || button).focus({ preventScroll: true });
  }
  button.onclick = open;
  el('close').onclick = close;
  el('room-tab').onclick = () => tab(false);
  el('direct-tab').onclick = () => tab(true);
  tab(false);
  // The game listens on window. Hold back the release even after focus moves.
  const held = new Set();
  function keys(event: KeyboardEvent) {
    if (!dialog.open && !held.has(event.code)) return;
    event.stopImmediatePropagation();
    if (event.type === 'keyup') held.delete(event.code);
    else {
      held.add(event.code);
      if (event.key === 'Escape') { event.preventDefault(); close(); }
    }
  }
  window.addEventListener('keydown', keys, true);
  window.addEventListener('keyup', keys, true);
  for (const type of ['pointerdown', 'pointermove', 'pointerup']) {
    dialog.addEventListener(type, event => event.stopPropagation());
  }
  async function copy(value: string) {
    const id = ++action;
    notice.textContent = 'Copying…';
    try {
      await navigator.clipboard.writeText(value);
      if (action === id) notice.textContent = 'Copied';
    } catch {
      if (action !== id) return;
      const field = el('manual');
      field.value = value;
      field.hidden = false;
      field.select();
      notice.textContent = 'Copy the selected text';
    }
  }
  async function run(fn: (id: number) => Promise<string | void>, message = 'Connecting…') {
    const id = ++action;
    const trigger = document.activeElement;
    busy(true);
    notice.textContent = message;
    el('manual').hidden = true;
    try {
      // Peer construction can synchronously start the WebRTC service.
      // Give the pending UI a paint opportunity before paying that cost.
      if (firstPeer && !el('direct').hidden) {
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        if (action !== id) return;
        firstPeer = false;
      }
      const result = await fn(id);
      if (action === id) notice.textContent = result || '';
    } catch (err) {
      if (action === id) {
        const message = err instanceof Error ? err.message : String(err);
        notice.textContent = message;
        if (!dialog.open) onLog?.('Multiplayer: ' + message);
      }
    } finally {
      if (id === action) busy(false);
      render();
      // Disabling the submitter blurs it. Respect focus moved during the request.
      if (id === action && dialog.open && document.activeElement === document.body) {
        (trigger instanceof HTMLElement && dialog.contains(trigger) && trigger.getClientRects().length ? trigger : el('close')).focus();
      }
    }
  }
  el('host').onclick = () => run(async () => { await net.hostRoom(); }, 'Hosting…');
  const join = () => run(async () => { await net.joinRoom(el('code').value); });
  (dialog.querySelector('form') as HTMLFormElement).onsubmit = e => { e.preventDefault(); join(); };
  el('copy-link').onclick = () => copy(net.inviteUrl);
  const offer = el('offer-code'), answer = el('answer-code');
  el('offer').onclick = () => run(async id => {
    const code = await net.createDirectOffer();
    if (id !== action) return;
    offer.value = code;
    answer.value = '';
    el('copy-offer').hidden = false;
    el('copy-answer').hidden = true;
    return 'Send your offer to the guest';
  });
  el('answer').onclick = () => run(async id => {
    const code = await net.acceptDirectOffer(offer.value);
    if (id !== action) return;
    answer.value = code;
    el('copy-offer').hidden = true;
    el('copy-answer').hidden = false;
    return 'Send your answer back to the host';
  });
  el('copy-offer').onclick = () => copy(offer.value);
  el('copy-answer').onclick = () => copy(answer.value);
  el('finish').onclick = () => run(() => net.completeDirectOffer(answer.value));
  el('disconnect').onclick = () => {
    if (pending) return cancel();
    action++;
    net.disconnect();
    offer.value = answer.value = '';
    el('copy-offer').hidden = el('copy-answer').hidden = true;
    notice.textContent = '';
    render();
  };
  render();
  const refresh = setInterval(render, 500);
  if (initialRoomCode) {
    el('code').value = initialRoomCode;
    open();
    join();
  }
  return { open, close, button, dialog, destroy() {
    cancel();
    clearInterval(refresh);
    window.removeEventListener('keydown', keys, true);
    window.removeEventListener('keyup', keys, true);
    dialog.remove();
    button.remove();
  } };
}
