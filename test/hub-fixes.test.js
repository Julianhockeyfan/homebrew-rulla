import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { test } from 'node:test';
import { createServer } from '../src/server.js';
import { Store } from '../src/store.js';
import { fakeServer, tempDir, until } from '../test-support/helpers.js';

async function start(t, options = {}) {
  const dir = await tempDir(t);
  const app = await createServer({ port: 0, configDir: dir, ...options });
  t.after(() => app.close());
  app.dir = dir;
  app.api = async (method, url, body) => {
    const res = await fetch(app.url + url, {
      method,
      headers: body === undefined ? {} : { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, data: await res.json() };
  };
  return app;
}
const saved = async (app) => JSON.parse(await readFile(path.join(app.dir, 'config.json'), 'utf8'));

async function withLock(t, options) {
  const bridge = { locked: 0, puts: 0, fail: false };
  const server = await fakeServer(t, ({ method, url }) => {
    if (url === '/api/auth/login') return [201, { access_token: 't' }];
    if (method === 'PUT') return bridge.fail ? [500, {}] : (bridge.puts++, [200, {}]);
    if (url === '/api/accessories') {
      bridge.polls = (bridge.polls ?? 0) + 1;
      return [200, [{ uniqueId: 'd', type: 'LockMechanism', serviceName: 'Tor', values: { LockCurrentState: bridge.locked } }]];
    }
  });
  const app = await start(t, { pollMs: 20, ...options });
  const added = await app.api('POST', '/api/sources', { type: 'homebridge', url: server.url, username: 'a', password: 'b' });
  assert.equal(added.status, 200);
  const id = `${added.data.source.id}:d`;
  const url = `/api/devices/${encodeURIComponent(id)}/set`;
  return { app, bridge, id, url, device: () => app.hub.device(id) };
}

test('lock: requests are pending; triggers and log follow the report exactly once', async (t) => {
  const { app, bridge, id, url, device } = await withLock(t);
  const created = await app.api('POST', '/api/automations', {
    name: 'Abgeschlossen', trigger: { type: 'state', device: id, key: 'locked', op: 'eq', value: true },
    actions: [{ type: 'device', id, patch: { locked: true } }],
  });
  assert.equal(created.status, 200);
  let runs = 0;
  const run = app.hub.runAutomation.bind(app.hub);
  app.hub.runAutomation = (automation) => (runs++, run(automation));

  const res = await app.api('POST', url, { locked: true });
  assert.deepEqual(res.data.device.pending, { locked: true });
  assert.equal(res.data.device.state.locked, false);
  assert.match((await app.api('GET', '/api/state')).data.activity[0].text, /wird abgeschlossen/);
  const polls = bridge.polls;
  await until(() => bridge.polls >= polls + 3);
  assert.equal(device().state.locked, false, 'still the reported state');
  assert.equal(runs, 0);

  bridge.locked = 1;
  await until(() => device().state.locked && !device().pending);
  const after = bridge.polls;
  await until(() => bridge.polls >= after + 3);
  assert.equal(runs, 1);
  const texts = app.hub.activity.map((entry) => entry.text);
  assert.ok(texts.includes('Tor abgeschlossen'), texts.join());
});

test('lock: pending is cleared on failure and after the timeout', async (t) => {
  const { app, bridge, url, device } = await withLock(t, { adapterOptions: { pendingMs: 60 } });
  bridge.fail = true;
  assert.equal((await app.api('POST', url, { locked: true })).status, 502);
  assert.equal(device().pending, undefined);
  bridge.fail = false;
  assert.ok((await app.api('POST', url, { locked: true })).data.device.pending);
  await until(() => !device().pending);
  assert.equal(device().state.locked, false);
});

test('command reply does not claim an unconfirmed lock', async (t) => {
  const { app } = await withLock(t);
  const { data } = await app.api('POST', '/api/command', { text: 'Schließ die Tür ab' });
  assert.equal(data.reply, 'Tor wird abgeschlossen.');
});

test('slider drags: one habit, one merged activity, debounced writes', async (t) => {
  const app = await start(t);
  const events = [];
  let text = '';
  const req = http.get(`${app.url}/api/events`, (res) => res.on('data', (chunk) => (text += chunk)));
  req.on('error', () => {});
  t.after(() => req.destroy());
  await until(() => text.includes('event: state'));
  const writes = t.mock.method(app.hub.store, 'save');
  const habits = () => app.hub.data.habits.events.filter((event) => event.device === 'demo:wz-decke').length;
  for (let brightness = 10; brightness <= 80; brightness += 10) {
    await app.api('POST', '/api/devices/demo%3Awz-decke/set', { brightness });
  }
  assert.equal(habits(), 1, 'only the switch-on counts');
  assert.equal(app.hub.activity.length, 1);
  assert.match(app.hub.activity[0].text, /80 %/);
  await until(() => /"text":"Deckenlicht auf 80 %/.test(text.split('event: state').at(-1)));
  events.push(...text.matchAll(/^event: activity$/gm));
  assert.equal(events.length, 1);
  await until(() => writes.mock.callCount() === 1);
  await writes.mock.calls[0].result; // called is not yet written
  assert.equal((await saved(app)).habits.events.filter((event) => event.device === 'demo:wz-decke').length, 1);

  await app.api('POST', '/api/scenes', { name: 'Neu', icon: 'cup', actions: [{ id: 'demo:wz-decke', patch: { on: true } }] });
  assert.ok((await saved(app)).scenes.some((scene) => scene.name === 'Neu'), 'persisted before the response');

  await app.api('POST', '/api/devices/demo%3Awz-decke/set', { on: false });
  await app.close();
  assert.equal((await saved(app)).habits.events.filter((event) => event.device === 'demo:wz-decke').length, 2, 'flushed on shutdown');
});

test('store: saveSoon coalesces, and an unread store is never written', async (t) => {
  const store = new Store(await tempDir(t));
  await store.load();
  store.data.home.name = 'X';
  store.saveSoon(30);
  store.saveSoon(30);
  await assert.rejects(readFile(store.file));
  await until(() => existsSync(store.file));
  assert.match(await readFile(store.file, 'utf8'), /"X"/);
});
