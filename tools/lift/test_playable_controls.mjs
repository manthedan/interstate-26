import assert from 'node:assert/strict';
import { createAutoReverse, createControlsController } from '../../web/native_worker/playable_controls.mts';

const storage = new Map();
Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
  getItem: key => storage.get(key),
  setItem: (key, value) => storage.set(key, value),
} });
const storageKey = 'i76-controls-v1';
const hudKeysEl = {};
const controls = createControlsController({ hudKeysEl });
const resolve = code => controls.resolveKey(code, { active3d: true });
const legend = ' · Space fire · 1-5 wpn · E wep · L link · T lock · F/RMB sec · Q spec · V cam · [ ] instruments · \\ HD · Esc menu';
assert.equal(hudKeysEl.textContent, 'WASD/Arrows drive·rev' + legend);
assert.equal(resolve('Backquote').hdAction, '__HD_PREV__');
assert.equal(resolve('F7').hdAction, '__HD_STYLE__');
assert.equal(resolve('Backslash').hdAction, '__HD_CLASSIC__');
assert.equal(controls.getState().autoReverse, true);
for (const [key, action, target] of [
  ['KeyW', 'throttle', 'Numpad8'], ['ArrowUp', 'throttle', 'Numpad8'],
  ['KeyS', 'brake', 'Numpad2'], ['ArrowDown', 'brake', 'Numpad2'],
  ['KeyE', 'cycleWeapon', 'Enter'], ['Enter', 'cycleWeapon', 'Enter'],
  ['KeyL', 'linkWeapons', 'KeyL'], ['KeyT', 'targetEnemy', 'KeyT'],
  ['MouseRight', 'fireSecondary', 'Digit2'], ['KeyQ', 'dropSpecial', 'Digit6'], ['KeyG', 'horn', 'KeyG'],
]) {
  assert.equal(resolve(key).actionId, action);
  assert.equal(resolve(key).targetCode, target);
  assert.equal(controls.resolveKey(key).targetCode, key);
}
for (const dropSlot of [0, 1, 4]) {
  const context = { active3d: true, dropSlot };
  assert.equal(controls.resolveKey('KeyQ', context).targetCode, 'Digit' + (dropSlot + 1));
  assert.equal(controls.resolveKey('Digit6', context).targetCode, 'Digit6');
}
controls.setDrivingLegend(false);
assert.match(hudKeysEl.textContent, /Rename.*Backspace.*Enter.*Done/);
controls.setBinding('menu', 'KeyW');
assert.equal(resolve('KeyW').isMenu, true);
assert.equal(controls.resolveKey('KeyW').targetCode, 'KeyW');
assert.equal(controls.resolveKey('KeyW').isMenu, false);
assert.equal(controls.resolveKey('Escape').isMenu, true);
controls.setPreset('wasd');
controls.setDrivingLegend(true);
assert.equal(hudKeysEl.textContent, 'WASD/Arrows drive·rev' + legend);
controls.setAutoReverse(false);
assert.equal(hudKeysEl.textContent, 'WASD/Arrows drive · Tab rev' + legend);
controls.setBinding('frontalTarget', 'KeyB');
assert.equal(resolve('KeyB').targetCode, 'KeyQ');
controls.setBinding('cycleWeapon', 'KeyL');
assert.equal(resolve('KeyL').actionId, 'cycleWeapon');
assert.equal(controls.getState().bindings.linkWeapons, '');
assert.deepEqual(createControlsController().getState(), controls.getState());
assert.equal(JSON.parse(storage.get(storageKey)).autoReverse, false);
controls.setPreset('classic');
assert.equal(controls.getState().autoReverse, false);
assert.equal(resolve('KeyW').targetCode, 'KeyW');
assert.equal(resolve('KeyQ').targetCode, 'KeyQ');
assert.equal(resolve('MouseRight').actionId, null);
assert(!hudKeysEl.textContent.includes('RMB'));
assert.equal(resolve('Numpad2').remapped, false);
controls.setAutoReverse(true);
assert.equal(createControlsController().getState().autoReverse, true);
controls.setPreset('classic');
controls.setPreset('wasd');
assert.equal(controls.getState().autoReverse, true);
assert.equal(resolve('KeyL').actionId, 'linkWeapons');
assert.equal(resolve('KeyE').actionId, 'cycleWeapon');
storage.set(storageKey, JSON.stringify({ preset: 'classic' }));
assert.equal(createControlsController().getState().autoReverse, false);
storage.set(storageKey, JSON.stringify({ preset: 'wasd', bindings: { horn: 'KeyL' } }));
assert.equal(createControlsController().getState().bindings.linkWeapons, '');
storage.set(storageKey, '{');
assert.equal(createControlsController().getState().autoReverse, true);

function fixture() {
  const events = [];
  const drive = createAutoReverse((code, down) => events.push((down ? '+' : '-') + code));
  return {
    key(code, down, now = 0, enabled = true) {
      const target = code.startsWith('pad:') ? code.slice(4) : resolve(code).targetCode;
      return drive.input(code, target, down, enabled, now);
    },
    tick(now, gear, speedMph, expected = [], enabled = true) {
      drive.update(enabled, { gear, speedMph }, now);
      assert.deepEqual(events.splice(0), expected, `t=${now} gear=${gear} mph=${speedMph}`);
    },
    reset: drive.reset,
  };
}

const shift = ['+Tab', '-Tab'];
{
  const { key, tick } = fixture();
  assert(key('KeyW', true));
  tick(0, 'D', 0, ['+Numpad8']);
  key('KeyW', false);
  key('KeyS', true);
  tick(100, 'D', 50, ['-Numpad8', '+Numpad2']);
  tick(300, 'D', 2.51);
  tick(320, 'D', 2.5);
  tick(321, 'D', 1.5, ['-Numpad2', ...shift]);
  tick(340, 'D', 0);
  tick(360, 'R', 0, ['+Numpad8']);
  tick(600, 'R', 15);
  key('KeyS', false);
  key('KeyW', true);
  tick(620, 'R', 15, ['-Numpad8', '+Numpad2']);
  tick(669, 'R', 0, ['-Numpad2', ...shift]);
  tick(670, 'R', 0);
  tick(690, 'D', 0, ['+Numpad8']);
  tick(710, '2', 12);
  tick(750, '1', 18);
  key('KeyW', false);
  tick(800, 'D', 20, ['-Numpad8']);
}
{
  // Stale gear readings must never pulse Tab at the worker polling rate.
  const { key, tick } = fixture();
  key('ArrowDown', true);
  tick(0, 'D', 0, shift);
  tick(179, 'D', 0);
  tick(180, 'D', 0, ['+Numpad8']);
  tick(349, 'D', 0);
  tick(350, 'D', 0, ['-Numpad8', ...shift]);
  tick(351, 'R', 0, ['+Numpad8']);
}
{
  const { key, tick } = fixture();
  assert.equal(key('Tab', true, 100), false);
  key('KeyS', true);
  tick(449, 'D', 0);
  tick(500, 'D', 0);
  assert.equal(key('Tab', false, 501), false);
  tick(502, 'D', 0, shift);
  key('KeyR', true, 600);
  key('KeyR', false, 610);
  tick(949, 'D', 0);
  tick(950, 'D', 0, shift);
}
{
  const { key, tick } = fixture();
  key('ArrowUp', true);
  key('pad:Numpad8', true);
  tick(0, 'D', 0, ['+Numpad8']);
  key('ArrowUp', false);
  tick(20, 'D', 1);
  key('pad:Numpad2', true);
  tick(40, 'D', 0, ['-Numpad8', '+Numpad2']);
  key('pad:Numpad8', false);
  tick(60, 'D', 0, ['-Numpad2', ...shift]);
  tick(80, 'R', 0, ['+Numpad8']);
  key('pad:Numpad2', false);
  tick(100, 'R', 10, ['-Numpad8']);
}
{
  const { key, tick } = fixture();
  key('KeyS', true);
  tick(0, 'D', 2.6, ['+Numpad2']);
  tick(50, 'D', 2.1);
  tick(100, 'D', 1.9);
  tick(150, 'D', 2.2);
  key('KeyS', false, 151);
  key('KeyW', true, 152);
  key('KeyW', false, 161);
  tick(200, 'D', 2, ['-Numpad2', '+Numpad8']);
  tick(250, 'D', 2, ['-Numpad8']);
}
{
  const { key, tick } = fixture();
  key('KeyS', true);
  tick(0, 'D', 1.4, ['+Numpad2']);
  tick(50, 'D', 1.6);
  tick(100, 'D', 1.5, ['-Numpad2', ...shift]);
  key('KeyS', false, 105);
  key('KeyW', true, 110);
  key('KeyW', false, 120);
  tick(150, 'D', 0);
  tick(200, 'R', 0, shift);
  tick(250, 'N', 0);
  tick(300, 'D', 0, ['+Numpad8']);
  tick(350, 'D', 0, ['-Numpad8']);
}
// Manual Tab followed immediately by W at rest in Reverse must not send a second auto-Tab.
{
  const { key, tick } = fixture();
  assert.equal(key('Tab', true, 0), false);
  assert.equal(key('Tab', false, 15), false);
  assert.equal(key('KeyW', true, 20), true);
  tick(50, 'R', 0, []);
  tick(100, 'D', 0, ['+Numpad8']);
  tick(150, 'D', 8, []);
}
for (const code of ['KeyW', 'KeyS']) {
  const pedal = resolve(code).targetCode;
  const { key, tick, reset } = fixture();
  key(code, true);
  tick(0, 'D', 50, ['+' + pedal]);
  reset(); // blur, Esc, pause or modal open
  tick(20, 'D', 50, ['-' + pedal]);
  key(code, true);
  tick(40, 'D', 50, ['+' + pedal]);
  tick(60, 'D', 50, ['-' + pedal], false); // leave 3D or disable
  tick(80, 'D', 50);
}
controls.setPreset('classic');
for (const code of ['Numpad8', 'Numpad2', 'Tab']) {
  const { key, tick } = fixture();
  assert.equal(key(code, true, 0, controls.getState().autoReverse), false);
  tick(0, 'D', 0, [], false);
}
storage.set(storageKey, JSON.stringify({
  preset: 'wasd', bindings: { hdMode: 'BracketLeft', hdLight: 'Backslash', throttle: 'KeyB' },
}));
const migrated = createControlsController();
assert.equal(migrated.getState().bindings.throttle, 'KeyB');
assert.equal(migrated.resolveKey('BracketLeft', { active3d: true }).targetCode, 'BracketLeft');
migrated.setPreset('classic');
assert.equal(migrated.resolveKey('Backslash', { active3d: true }).hdAction, '__HD_CLASSIC__');
for (const preset of ['classic', 'wasd']) {
  for (const bindings of [{}, { hdPrevious: 'BracketLeft', hdStyle: 'BracketRight' }]) {
    storage.set(storageKey, JSON.stringify({ preset, bindings }));
    const controller = createControlsController();
    for (const code of ['BracketLeft', 'BracketRight']) {
      for (const active3d of [true, false]) {
        const result = controller.resolveKey(code, { active3d });
        assert.equal(result.targetCode, code);
        assert.equal(result.remapped, false);
        assert.equal(result.hdAction, undefined);
      }
    }
    assert.equal(controller.resolveKey('Backquote', { active3d: true }).hdAction, '__HD_PREV__');
    assert.equal(controller.resolveKey('F7', { active3d: true }).hdAction, '__HD_STYLE__');
  }
}
console.log('PASS playable controls, presets, persistence and arcade auto-reverse');
