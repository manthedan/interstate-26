// Shared by the local server and folder launcher. Install before either boot path awaits data.
const style = document.createElement('style');
style.textContent = `
  #player { height:100dvh; display:flex; flex-direction:column; font:13px/1.4 system-ui,sans-serif }
  #toolbar { display:flex; flex:none; flex-wrap:wrap; align-items:center; justify-content:center;
    padding:6px; gap:5px; background:var(--ink); border-bottom:1px solid var(--line) }
  #toolbar button, #settings button { font-weight:600; padding:5px 10px; min-height:32px;
    background:#282420; border-color:#514638 }
  #toolbar button:hover, #settings button:hover, #toolbar button.active, #settings button.active,
  #toolbar:has(+ #settings:popover-open) #btn-settings { border-color:var(--amber); color:var(--amber) }
  #toolbar label { display:flex; align-items:center; gap:5px; padding-inline:5px; color:#d2c6b5 }
  #vol { width:84px; margin:0 }
  #status { color:var(--amber); overflow-wrap:anywhere; background:var(--ink); padding:4px 8px }
  #player > #status { position:fixed; z-index:1; top:var(--bar-height); left:0; max-width:100%; pointer-events:none }
  #settings #status { grid-column:1/-1; height:3.5em; overflow:auto; position:sticky; top:0; z-index:1 }
  #settings #status:empty { display:block; visibility:hidden }
  #btn-view-mode { width:10em }
  #btn-fullscreen { width:8em }
  #btn-audio { width:9em }
  #btn-controls { width:10em }
  #btn-multiplayer { width:13em }
  .style-picker { width:17em }
  #btn-hd-style { flex:1 }
  #status:empty { display:none }
  #settings { position:fixed; inset:var(--bar-height) 6px auto auto; margin:0;
    width:min(370px,100vw - 12px); max-height:calc(100dvh - var(--bar-height) - 6px);
    overflow:auto; scroll-padding-top:4em; padding:14px; background:var(--ink); color:inherit; border:1px solid var(--line);
    border-radius:8px; box-shadow:0 12px 32px #0009 }
  #settings:popover-open + #viewport { margin-right:382px }
  #settings:popover-open { display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:6px }
  #settings h2, #settings details { grid-column:1/-1; margin:8px 0 2px; font-size:14px; color:var(--amber) }
  #settings h2:first-child { margin-top:0 }
  #settings label { align-self:center; padding-left:10px }
  #settings summary { cursor:pointer; font-size:13px; color:#d2c6b5 }
  #settings details span { display:block; margin-top:6px; font:12px/1.5 monospace; color:#d2c6b5 }
  #settings button { overflow-wrap:anywhere; padding-inline:4px; min-height:38px }
  #settings:has(#btn-hd-labs[hidden]) #btn-hd-pack { grid-column:1/-1 }
  #btn-hd-labs[aria-pressed=true]::before { content:'✓ ' }
  #hud { text-align:center; color:#c3b79f; font-size:12px; padding:3px 6px }
  #log { display:none; white-space:pre-wrap; max-height:120px; overflow:auto; color:#ff946b }
  #viewport { flex:1; min-height:0; container-type:size; display:grid; place-items:center }
  #stage { position:relative; aspect-ratio:4/3; width:min(100cqw, 100cqh * 4 / 3); background:black; overflow:hidden }
  #stage.hd-active { aspect-ratio:16/9; width:min(100cqw, 100cqh * 16 / 9) }
  #screen, #hd-screen, #hd-hud, #hd-movie { position:absolute; inset:0; display:block; width:100%; height:100% }
  #screen { image-rendering:pixelated; cursor:crosshair }
  #hd-screen { object-fit:cover }
  #hd-hud { cursor:crosshair }
  #hd-movie { object-fit:contain; background:black; pointer-events:none }
  #btn-restart { position:absolute; inset:0; margin:auto; width:max-content; height:max-content;
    padding:12px 24px; font-size:16px; font-weight:600; color:var(--amber) }
  #drive-toast { position:fixed; z-index:960; top:10px; left:50%; transform:translateX(-50%);
    background:var(--ink); color:var(--amber); border:1px solid var(--amber); border-radius:4px;
    font-weight:bold; padding:6px 14px; pointer-events:none }
  #player:not([inert]) #drive-toast { top:calc(var(--bar-height) + 6px) }
  .style-picker { display:inline-flex; align-items:stretch; gap:2px }
  .style-picker:has(#btn-hd-style[hidden]) { visibility:hidden }
  #hd-style-select { width:24px; cursor:pointer; color:transparent;
    border:1px solid #74644e; border-radius:4px; background:#302b25 }
  #hd-style-select option { color:#f8ebcf; background:#302b25 }
  #hd-style-select option:disabled { color:#998c77 }
  #hd-style-select { appearance:none; background:#302b25 url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='8'%3E%3Cpath d='M1 1l5 5 5-5' stroke='%23ffbd55' stroke-width='2' fill='none'/%3E%3C/svg%3E") center no-repeat }
  @media (max-width:1140px) {
    #toolbar { font-size:12px; gap:4px }
    #toolbar button { padding-inline:6px }
    #vol { width:60px }
  }
  @media (max-width:760px) {
    #settings { inset-inline:0; margin-inline:auto; max-height:min(46dvh,100dvh - var(--bar-height) - 6px) }
    #settings:popover-open + #viewport { margin:var(--panel-height) 0 0 }
  }
  @media (max-width:600px) {
    #toolbar > :not(#status) { flex-grow:1; justify-content:center }
    #toolbar button { min-height:36px }
    .style-picker { order:1 }
    #hd-style-select { width:34px }
    #hud { text-wrap:balance; padding:8px }
  }
`;
document.head.append(style);

const toolbar = (document.querySelector('#toolbar') as HTMLElement);
const settings = (document.querySelector('#settings') as HTMLElement);
// Reserve space beside the game, or above it on portrait screens, even
// when the toolbar wraps or the live diagnostics are expanded.
const player = (document.querySelector('#player') as HTMLElement);
const observer = new ResizeObserver(() => {
  player.style.setProperty('--bar-height', toolbar.offsetHeight + 'px');
  player.style.setProperty('--panel-height', settings.offsetHeight + 'px');
});
observer.observe(toolbar);
observer.observe(settings);
