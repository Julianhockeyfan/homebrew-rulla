import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { HomeAssistantAdapter } from '../src/adapters/homeassistant.js';
import { HomebridgeAdapter } from '../src/adapters/homebridge.js';
import { HueAdapter, pairHue } from '../src/adapters/hue.js';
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

const HA_STATES = [
  { entity_id: 'light.a', state: 'on', attributes: { friendly_name: 'Lampe', brightness: 128, supported_color_modes: ['color_temp'], color_temp_kelvin: 3000 } },
  { entity_id: 'cover.c', state: 'open', attributes: { current_position: 40, supported_features: 15 } },
  { entity_id: 'lock.d', state: 'locked', attributes: {} },
  { entity_id: 'climate.h', state: 'heat', attributes: { temperature: 21, current_temperature: 19.5 } },
  { entity_id: 'sensor.t', state: '20.5', attributes: { device_class: 'temperature', unit_of_measurement: '°C' } },
  { entity_id: 'binary_sensor.w', state: 'off', attributes: { device_class: 'window' } },
  { entity_id: 'sensor.other', state: '5', attributes: { device_class: 'battery' } },
  { entity_id: 'switch.gone', state: 'unavailable', attributes: {} },
];

function haReply(message) {
  if (message.type === 'config/area_registry/list') return [{ area_id: 'k', name: 'Küche' }];
  if (message.type === 'config/device_registry/list') return [{ id: 'dev', area_id: 'k' }];
  if (message.type === 'config/entity_registry/list') return [{ entity_id: 'light.a', device_id: 'dev' }];
  if (message.type === 'get_states') return HA_STATES;
  return null;
}

function checkHa(adapter) {
  const d = byId(adapter);
  assert.deepEqual(Object.keys(d).sort(), ['binary_sensor.w', 'climate.h', 'cover.c', 'light.a', 'lock.d', 'sensor.t']);
  assert.equal(d['light.a'].room, 'Küche');
  assert.deepEqual(d['light.a'].state, { on: true, brightness: 50, temp: 3000 });
  assert.deepEqual(d['light.a'].caps, ['brightness', 'temp']);
  assert.deepEqual(d['climate.h'].state, { target: 21, current: 19.5, mode: 'heat' });
}

test('Home Assistant over an injected WebSocket, with reconnect', async (t) => {
  const sent = [];
  let sockets = 0;
  let socket;
  class FakeSocket extends EventTarget {
    constructor(url) {
      super();
      assert.equal(url, 'ws://ha.test/api/websocket');
      sockets++;
      socket = this;
      queueMicrotask(() => this.push({ type: 'auth_required' }));
    }
    push(data) {
      this.dispatchEvent(Object.assign(new Event('message'), { data: JSON.stringify(data) }));
    }
    send(text) {
      const message = JSON.parse(text);
      sent.push(message);
      queueMicrotask(() => {
        if (message.type === 'auth') this.push({ type: message.access_token === 'good' ? 'auth_ok' : 'auth_invalid' });
        else this.push({ id: message.id, type: 'result', success: true, result: haReply(message) });
      });
    }
    close() {}
  }
  const deps = { WebSocket: FakeSocket, backoffMs: 5 };
  const adapter = await make(t, HomeAssistantAdapter, 'http://ha.test', { token: 'good' }, deps);
  checkHa(adapter);
  await adapter.set('s:light.a', { on: true, brightness: 100 });
  assert.deepEqual(sent.at(-1).service_data, { entity_id: 'light.a', brightness: 255 });
  await adapter.set('s:lock.d', { locked: false });
  assert.equal(sent.at(-1).service, 'unlock');
  socket.push({ type: 'event', event: { event_type: 'state_changed', data: { entity_id: 'light.a', new_state: { ...HA_STATES[0], state: 'off', attributes: { friendly_name: 'Lampe', supported_color_modes: ['color_temp'] } } } } });
  assert.equal(byId(adapter)['light.a'].state.on, false);
  socket.dispatchEvent(new Event('close'));
  assert.equal(adapter.status, 'error');
  await until(() => sockets === 2 && adapter.status === 'ok');
  await assert.rejects(make(t, HomeAssistantAdapter, 'http://ha.test', { token: 'bad' }, deps), /Token/);
});

test('Home Assistant over the built-in WebSocket', { skip: !globalThis.WebSocket }, async (t) => {
  const { server, url } = await fakeServer(t, () => [404, {}]);
  const sockets = [];
  t.after(() => sockets.forEach((s) => s.destroy()));
  server.on('upgrade', (req, socket) => {
    sockets.push(socket);
    const accept = createHash('sha1').update(`${req.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64');
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    const push = (data) => {
      const body = Buffer.from(JSON.stringify(data));
      const head = body.length < 126 ? Buffer.from([0x81, body.length]) : Buffer.from([0x81, 126, body.length >> 8, body.length & 255]);
      socket.write(Buffer.concat([head, body]));
    };
    let buffer = Buffer.alloc(0);
    socket.on('data', (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      while (buffer.length >= 6) {
        let length = buffer[1] & 127;
        let offset = 2;
        if (length === 126) [length, offset] = [buffer.readUInt16BE(2), 4];
        if (buffer.length < offset + 4 + length) return;
        const mask = buffer.subarray(offset, offset + 4);
        const data = Buffer.from(buffer.subarray(offset + 4, offset + 4 + length)).map((byte, i) => byte ^ mask[i % 4]);
        const opcode = buffer[0] & 15;
        buffer = buffer.subarray(offset + 4 + length);
        if (opcode !== 1) continue;
        const message = JSON.parse(Buffer.from(data).toString());
        if (message.type === 'auth') push({ type: 'auth_ok' });
        else push({ id: message.id, type: 'result', success: true, result: haReply(message) });
      }
    });
    socket.on('error', () => {});
    push({ type: 'auth_required' });
  });
  checkHa(await make(t, HomeAssistantAdapter, url, { token: 'x' }));
});

test('Home Assistant REST fallback', async (t) => {
  const ha = await fakeServer(t, ({ method, url, headers }) => {
    if (headers.authorization !== 'Bearer good') return [401, {}];
    if (url === '/api/template') return [200, 'light.a\tKüche\n'];
    if (url === '/api/states') return [200, HA_STATES];
    if (method === 'POST') return [200, []];
  });
  const deps = { WebSocket: undefined };
  const adapter = await make(t, HomeAssistantAdapter, ha.url, { token: 'good' }, deps);
  checkHa(adapter);
  await adapter.set('s:cover.c', { position: 70 });
  assert.equal(ha.calls.at(-1).url, '/api/services/cover/set_cover_position');
  assert.deepEqual(ha.calls.at(-1).body, { entity_id: 'cover.c', position: 70 });
  await assert.rejects(make(t, HomeAssistantAdapter, ha.url, { token: 'bad' }, deps), /Token/);
});

test('Homebridge: login, mapping, re-login and insecure mode', async (t) => {
  let logins = 0;
  let expired = false;
  let insecure = true;
  const bridge = await fakeServer(t, ({ method, url }) => {
    if (url === '/api/auth/login') return [201, { access_token: `t${++logins}` }];
    if (url === '/api/accessories/layout') return [200, [{ name: 'Bad', services: [{ uniqueId: 'l1' }] }]];
    if (expired) return (expired = false), [401, {}];
    if (!insecure) return [400, { message: 'Homebridge must be running in insecure mode' }];
    if (method === 'PUT') return [200, {}];
    return [200, [
      { uniqueId: 'l1', type: 'Lightbulb', serviceName: 'Spot', values: { On: 1, Brightness: 40, ColorTemperature: 250 } },
      { uniqueId: 'k1', type: 'LockMechanism', serviceName: 'Tor', values: { LockCurrentState: 1 } },
      { uniqueId: 'x', type: 'ProtocolInformation', values: {} },
    ]];
  });
  const creds = { username: 'admin', password: 'pw' };
  const adapter = await make(t, HomebridgeAdapter, bridge.url, creds);
  const d = byId(adapter);
  assert.deepEqual(d.l1.state, { on: true, brightness: 40, temp: 4000 });
  assert.equal(d.l1.room, 'Bad');
  assert.equal(d.k1.state.locked, true);
  assert.equal(adapter.devices().length, 2);
  expired = true;
  await adapter.set('s:l1', { temp: 2500 });
  assert.equal(logins, 2);
  assert.deepEqual(bridge.calls.at(-1).body, { characteristicType: 'ColorTemperature', value: 400 });
  insecure = false;
  await assert.rejects(make(t, HomebridgeAdapter, bridge.url, creds), /Insecure Mode/);
});

test('Hue: pairing, mapping and conversion', async (t) => {
  const hue = await fakeServer(t, ({ method, url }) => {
    if (url === '/api') return [200, [{ success: { username: 'abc' } }]];
    if (method === 'PUT') return [200, [{ success: {} }]];
    if (url.endsWith('/lights')) return [200, { 1: { name: 'Decke', type: 'Extended color light', state: { on: true, bri: 254, ct: 500, reachable: true } } }];
    if (url.endsWith('/groups')) return [200, { 1: { type: 'Room', name: 'Flur', lights: ['1'] } }];
    return [200, {
      2: { type: 'ZLLPresence', name: 'Flursensor', uniqueid: 'aa-02', state: { presence: true } },
      3: { type: 'ZLLTemperature', name: 'x', uniqueid: 'aa-03', state: { temperature: 2150 } },
    }];
  });
  assert.equal(await pairHue(hue.url, fetch), 'abc');
  const adapter = await make(t, HueAdapter, hue.url, { token: 'abc' });
  const d = byId(adapter);
  assert.deepEqual(d['light-1'].state, { on: true, brightness: 100, temp: 2200 });
  assert.equal(d['light-1'].room, 'Flur');
  assert.equal(d['sensor-3'].state.value, 21.5);
  assert.equal(d['sensor-3'].name, 'Temperatur Flursensor');
  await adapter.set('s:light-1', { on: true, brightness: 50, temp: 4000 });
  assert.deepEqual(hue.calls.at(-1).body, { on: true, bri: 127, ct: 250 });
});

test('Shelly Gen2', async (t) => {
  const shelly = await fakeServer(t, ({ url }) => {
    if (url === '/shelly') return [200, { gen: 2, app: 'Plus2PM', auth_en: false }];
    if (url === '/rpc/Shelly.GetConfig') return [200, { 'switch:0': { name: 'Boiler' } }];
    if (url === '/rpc/Shelly.GetStatus') {
      return [200, { 'switch:0': { output: false, apower: 0 }, 'light:0': { output: true, brightness: 30 }, 'cover:0': { current_pos: 80 } }];
    }
    return [200, {}];
  });
  const adapter = await make(t, ShellyAdapter, shelly.url);
  const d = byId(adapter);
  assert.equal(d['switch-0'].name, 'Boiler');
  assert.equal(d['cover-0'].state.position, 80);
  await adapter.set('s:light-0', { on: true, brightness: 60 });
  assert.equal(shelly.calls.at(-1).url, '/rpc/Light.Set?id=0&on=true&brightness=60');
  await adapter.set('s:cover-0', { position: 10 });
  assert.equal(shelly.calls.at(-1).url, '/rpc/Cover.GoToPosition?id=0&pos=10');
});

test('Shelly Gen1', async (t) => {
  const shelly = await fakeServer(t, ({ url }) => {
    if (url === '/shelly') return [200, { type: 'SHSW-25', auth: false }];
    if (url === '/settings') return [200, { name: 'Keller', relays: [{ name: 'Pumpe' }] }];
    if (url === '/status') return [200, { relays: [{ ison: true }], meters: [{ power: 12 }] }];
    return [200, {}];
  });
  const adapter = await make(t, ShellyAdapter, shelly.url);
  assert.deepEqual(byId(adapter)['relay-0'].state, { on: true, power: 12 });
  await adapter.set('s:relay-0', { on: false });
  assert.equal(shelly.calls.at(-1).url, '/relay/0?turn=off');
});

test('polling marks devices offline when the device disappears', async (t) => {
  let down = false;
  const shelly = await fakeServer(t, ({ url }) => {
    if (down) return [500, {}];
    if (url === '/shelly') return [200, { type: 'SHPLG-S' }];
    return [200, { relays: [{ ison: false }] }];
  });
  const adapter = await make(t, ShellyAdapter, shelly.url, {}, { pollMs: 10 });
  down = true;
  await until(() => adapter.status === 'error' && !adapter.devices()[0].online);
  down = false;
  await until(() => adapter.status === 'ok' && adapter.devices()[0].online);
});
