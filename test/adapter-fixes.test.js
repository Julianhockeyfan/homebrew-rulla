import assert from 'node:assert/strict';
import { test } from 'node:test';
import { HomeAssistantAdapter } from '../src/adapters/homeassistant.js';
import { HomebridgeAdapter } from '../src/adapters/homebridge.js';
import { ShellyAdapter } from '../src/adapters/shelly.js';
import { fakeServer, keepAlive, until } from '../test-support/helpers.js';

const make = async (t, Adapter, url, extra = {}, deps = {}) => {
  keepAlive(t);
  const adapter = new Adapter({ id: 's', url, ...extra }, { pollMs: 60000, ...deps });
  t.after(() => adapter.close());
  await adapter.connect();
  return adapter;
};
const byId = (adapter) => Object.fromEntries(adapter.devices().map((d) => [d.id.slice(2), d]));

function fakeHa(states, behaviour = {}) {
  const ha = { sent: [], sockets: 0, socket: null, states, pong: true, ...behaviour };
  ha.WebSocket = class extends EventTarget {
    constructor() {
      super();
      ha.sockets++;
      ha.socket = this;
      queueMicrotask(() => this.push({ type: 'auth_required' }));
    }
    push(data) {
      this.dispatchEvent(Object.assign(new Event('message'), { data: JSON.stringify(data) }));
    }
    send(text) {
      const message = JSON.parse(text);
      ha.sent.push(message);
      queueMicrotask(() => {
        if (message.type === 'auth') return this.push({ type: 'auth_ok' });
        if (message.type === 'ping') return ha.pong && this.push({ id: message.id, type: 'pong' });
        if (message.type === 'call_service' && ha.hang) return;
        const result = message.type === 'get_states' ? ha.states : message.type.startsWith('config/') ? [] : null;
        this.push({ id: message.id, type: 'result', success: true, result });
      });
    }
    close() {}
  };
  return ha;
}
const services = (ha) => ha.sent.filter((m) => m.type === 'call_service').map((m) => m.service);

test('HA climate: heat never overrides a running mode', async (t) => {
  const ha = fakeHa([
    { entity_id: 'climate.ac', state: 'cool', attributes: { hvac_modes: ['off', 'heat', 'cool'] } },
    { entity_id: 'climate.auto', state: 'heat_cool', attributes: { hvac_modes: ['off', 'heat_cool'] } },
    { entity_id: 'climate.cold', state: 'off', attributes: { hvac_modes: ['off', 'cool', 'fan_only'] } },
    { entity_id: 'climate.both', state: 'off', attributes: { hvac_modes: ['off', 'cool', 'heat'] } },
  ]);
  const adapter = await make(t, HomeAssistantAdapter, 'http://ha.test', { token: 'x' }, { WebSocket: ha.WebSocket });
  await adapter.set('s:climate.ac', { mode: 'heat' });
  await adapter.set('s:climate.auto', { mode: 'heat' });
  assert.deepEqual(services(ha), []);
  const mode = () => ha.sent.at(-1).service_data.hvac_mode;
  await adapter.set('s:climate.cold', { mode: 'heat' });
  assert.equal(mode(), 'cool');
  await adapter.set('s:climate.both', { mode: 'heat' });
  assert.equal(mode(), 'heat');
  await adapter.set('s:climate.ac', { mode: 'off' });
  assert.equal(mode(), 'off');
});

test('Homebridge climate: heat respects the running mode and valid values', async (t) => {
  const thermostat = (uniqueId, mode, validValues) => ({
    uniqueId, type: 'Thermostat', serviceName: uniqueId, values: { TargetHeatingCoolingState: mode },
    serviceCharacteristics: [{ type: 'TargetHeatingCoolingState', validValues }],
  });
  const bridge = await fakeServer(t, ({ method, url }) => {
    if (url === '/api/auth/login') return [201, { access_token: 't' }];
    if (url === '/api/accessories') return [200, [thermostat('cool', 2, [0, 1, 2]), thermostat('off', 0, [0, 2])]];
    if (method === 'PUT') return [200, {}];
  });
  const adapter = await make(t, HomebridgeAdapter, bridge.url, { username: 'a', password: 'b' });
  const puts = () => bridge.calls.filter((c) => c.method === 'PUT').map((c) => c.body.value);
  await adapter.set('s:cool', { mode: 'heat' });
  assert.deepEqual(puts(), []);
  await adapter.set('s:off', { mode: 'heat' });
  assert.deepEqual(puts(), [2]);
});

test('HA keepalive: a silent socket is replaced', async (t) => {
  const ha = fakeHa([{ entity_id: 'switch.a', state: 'on', attributes: {} }]);
  const deps = { WebSocket: ha.WebSocket, pingMs: 10, pongMs: 40, backoffMs: 5 };
  const adapter = await make(t, HomeAssistantAdapter, 'http://ha.test', { token: 'x' }, deps);
  await until(() => ha.sent.filter((m) => m.type === 'ping').length >= 3);
  assert.equal(adapter.status, 'ok');
  assert.equal(ha.sockets, 1);
  ha.pong = false;
  await until(() => adapter.status === 'error');
  ha.pong = true;
  await until(() => ha.sockets >= 2 && adapter.status === 'ok');
  await adapter.close();
  const count = ha.sent.length;
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(ha.sent.length, count, 'no pings after close');
});

test('HA service timeout reports the true state', async (t) => {
  const lock = (state) => ({ entity_id: 'lock.a', state, attributes: {} });
  const ha = fakeHa([lock('unlocked')], { hang: true });
  const deps = { WebSocket: ha.WebSocket, serviceMs: 30 };
  const adapter = await make(t, HomeAssistantAdapter, 'http://ha.test', { token: 'x' }, deps);
  await assert.rejects(adapter.set('s:lock.a', { locked: true }), /rechtzeitig/);
  assert.equal(byId(adapter)['lock.a'].state.locked, false);
  assert.equal(byId(adapter)['lock.a'].pending, undefined);
  // The lock moved although the call never returned: that is a success.
  ha.states = [lock('locked')];
  await adapter.set('s:lock.a', { locked: true });
  assert.equal(byId(adapter)['lock.a'].state.locked, true);
  const slow = new HomeAssistantAdapter({ id: 's', url: 'http://ha.test' }, {});
  assert.equal(slow.serviceMs, 30000);
});

test('HA unknown states stay listed and controllable', async (t) => {
  const entity = (entity_id, state = 'unknown') => ({ entity_id, state, attributes: {} });
  const ha = fakeHa([
    entity('light.a'), entity('switch.b'), entity('cover.c'), entity('lock.d'), entity('climate.e'),
    entity('sensor.f'), entity('lock.gone', 'unavailable'),
  ]);
  const adapter = await make(t, HomeAssistantAdapter, 'http://ha.test', { token: 'x' }, { WebSocket: ha.WebSocket });
  const d = byId(adapter);
  assert.deepEqual(Object.keys(d).sort(), ['climate.e', 'cover.c', 'light.a', 'lock.d', 'switch.b']);
  assert.equal(d['lock.d'].state.locked, null);
  assert.ok(Object.values(d).every((device) => device.online));
  await adapter.set('s:lock.d', { locked: true });
  assert.equal(byId(adapter)['lock.d'].state.locked, null, 'not applied before the report');
  assert.deepEqual(byId(adapter)['lock.d'].pending, { locked: true });
  await adapter.set('s:light.a', { on: true });
  assert.deepEqual(services(ha), ['lock', 'turn_on']);
});

test('Homebridge: an empty list is an error, not an empty home', async (t) => {
  let list = [{ uniqueId: 'k', type: 'Switch', serviceName: 'K', values: { On: 1 } }];
  const bridge = await fakeServer(t, ({ url }) => (url === '/api/auth/login' ? [201, { access_token: 't' }] : [200, list]));
  const creds = { username: 'a', password: 'b' };
  const adapter = await make(t, HomebridgeAdapter, bridge.url, creds, { pollMs: 10 });
  list = [];
  await until(() => adapter.status === 'error');
  assert.equal(adapter.devices().length, 1);
  assert.equal(adapter.devices()[0].online, false);
  await assert.rejects(make(t, HomebridgeAdapter, bridge.url, creds), /Insecure Mode/);
});

for (const gen of [1, 2]) {
  test(`Shelly Gen${gen} cover: end stops use open/close, uncalibrated refuses positions`, async (t) => {
    let calibrated = true;
    const shelly = await fakeServer(t, ({ url }) => {
      if (url === '/shelly') return [200, gen === 1 ? { type: 'SHSW-25' } : { gen: 2 }];
      if (url === '/status') {
        const roller = calibrated ? { current_pos: 40 } : { current_pos: -1, positioning: false, state: 'stop', last_direction: 'close' };
        return [200, { rollers: [roller] }];
      }
      if (url === '/rpc/Shelly.GetStatus') {
        return [200, { 'cover:0': calibrated ? { current_pos: 40, state: 'stopped' } : { state: 'closed', pos_control: false } }];
      }
      return [200, {}];
    });
    const adapter = await make(t, ShellyAdapter, shelly.url);
    const id = adapter.devices()[0].id;
    const last = () => shelly.calls.at(-1).url;
    await adapter.set(id, { position: 0 });
    assert.equal(last(), gen === 1 ? '/roller/0?go=close' : '/rpc/Cover.Close?id=0');
    await adapter.set(id, { position: 100 });
    assert.equal(last(), gen === 1 ? '/roller/0?go=open' : '/rpc/Cover.Open?id=0');
    await adapter.set(id, { position: 30 });
    assert.match(last(), gen === 1 ? /to_pos&roller_pos=30/ : /GoToPosition\?id=0&pos=30/);
    calibrated = false;
    const other = await make(t, ShellyAdapter, shelly.url);
    assert.equal(other.devices()[0].state.position, 0);
    const calls = shelly.calls.length;
    await assert.rejects(other.set(id, { position: 30 }), /nicht kalibriert/);
    assert.equal(shelly.calls.length, calls);
    assert.equal(other.devices()[0].pending, undefined);
    await other.set(id, { position: 100 });
  });
}

for (const [mode, local, path] of [
  ['color', 'color-0', '/color/0?turn=on&gain=60'],
  ['white', 'white-1', '/white/1?turn=on&brightness=60'],
]) {
  test(`Shelly RGBW2 in ${mode} mode`, async (t) => {
    const shelly = await fakeServer(t, ({ url }) => {
      if (url === '/shelly') return [200, { type: 'SHRGBW2' }];
      if (url === '/status') {
        const lights = mode === 'color' ? [{ ison: true, gain: 35, brightness: 0 }] : [0, 1, 2, 3].map(() => ({ ison: true, brightness: 35 }));
        return [200, { mode, lights }];
      }
      return [200, {}];
    });
    const adapter = await make(t, ShellyAdapter, shelly.url);
    assert.equal(adapter.devices().length, mode === 'color' ? 1 : 4);
    assert.equal(byId(adapter)[local].state.brightness, 35);
    await adapter.set(`s:${local}`, { on: true, brightness: 60 });
    assert.equal(shelly.calls.at(-1).url, path);
  });
}
