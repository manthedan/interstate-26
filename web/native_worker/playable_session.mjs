/** @import { Session, SessionEvent, InputMode, EscapeStage, EscapeEvent } from '../../types/worker' */
// The worker owns boot/run/exit. Only the page can pause the clock or
// acknowledge a yield. A yield already in flight can arrive during pause.
/** @param {Session} state @param {SessionEvent} event @returns {Session} */
export function nextSession(state, event) {
  if (event === 'end') return 'shutdown';
  switch (state) {
    case 'idle': return event === 'start' ? 'booting' : state;
    case 'booting':
      if (event === 'ready') return 'running';
      return event === 'pause' ? 'boot-paused' : state;
    case 'boot-paused':
      if (event === 'ready') return 'paused';
      return event === 'resume' ? 'booting' : state;
    case 'running':
      if (event === 'yield') return 'waiting';
      return event === 'pause' ? 'paused' : state;
    case 'paused':
      if (event === 'yield') return 'paused-waiting';
      return event === 'resume' ? 'running' : state;
    case 'waiting':
      if (event === 'flush') return 'running';
      return event === 'pause' ? 'paused-waiting' : state;
    case 'paused-waiting': return event === 'resume' ? 'waiting' : state;
    case 'shutdown': return state;
    default: throw new Error('Unknown session ' + state);
  }
}

/** @param {Session} session */
export function isPaused(session) {
  return session === 'paused' || session === 'paused-waiting' || session === 'boot-paused';
}

// Sample modal ownership at dispatch time. The guest's shell editors
// require the same unmapped, ordered key stream as the other 2D menus.
/**
 * @param {Session} session
 * @param {boolean} controls
 * @param {boolean} net
 * @param {boolean | undefined} driving
 * @returns {InputMode}
 */
export function inputMode(session, controls, net, driving, settings = false) {
  if (controls) return 'modal-controls';
  if (net) return 'modal-net';
  if (settings) return 'modal-settings';
  if (session !== 'running' && session !== 'waiting') return 'blocked';
  return driving ? 'driving-3d' : 'menu-2d';
}

// Flush down and up on separate polls. Fast simulation must first restore
// a software back buffer underneath the first GDI menu.
/** @param {EscapeStage} stage @param {EscapeEvent} event */
export function nextEscape(stage, event) {
  if (event === 'cancel') return 'idle';
  switch (stage) {
    case 'idle':
      if (event === 'fast') return 'redraw';
      return event === 'request' ? 'down' : stage;
    case 'redraw': return event === 'present' ? 'down' : stage;
    case 'down': return event === 'flush' ? 'up' : stage;
    case 'up': return event === 'flush' ? 'idle' : stage;
    default: throw new Error('Unknown escape stage ' + stage);
  }
}
