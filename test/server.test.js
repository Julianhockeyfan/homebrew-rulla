import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { test } from 'node:test';
import { createServer } from '../src/server.js';
import { fakeServer, tempDir, until } from '../test-support/helpers.js';

async function start(t, options = {}) {
  const dir = await tempDir(t);
  const publicDir = path.join(dir, 'public');
  await mkdir(publicDir);
  await writeFile(path.join(publicDir, 'index.html'), '<h1>ok</h1>');
  await writeFile(path.join(dir, 'secret.txt'), 'TOPSECRET');
  const app = await createServer({ port: 0, configDir: path.join(dir, 'config'), publicDir, ...options });
  t.after(() => app.close());
  app.dir = dir;
  return app;
}

function call(app, method, url, { body, headers = {}, raw } = {}) {
  return new Promise((resolve, reject) => {
    const payload = raw ?? (body === undefined ? undefined : JSON.stringify(body));
    const req = http.request(
      {
        host: '127.0.0.1', port: app.port, method, path: url,
        headers: { ...(payload !== undefined && { 'content-type': 'application/json' }), ...headers },
      },
      (res) => {
        let text = '';
        res.on('data', (chunk) => (text += chunk));
        res.on('end', () => {
          let data = text;
          try {
            data = JSON.parse(text);
          } catch {}
          resolve({ status: res.statusCode, headers: res.headers, data, text });
        });
      },
    );
    req.on('error', reject);
    req.end(payload);
  });
}

test('demo state on first run', async (t) => {
  const app = await start(t);
  const { data } = await call(app, 'GET', '/api/state');
  assert.equal(data.demo, true);
  assert.equal(data.devices.length, 17);
  assert.equal(data.scenes.length, 4);
  assert.equal(data.automations.length, 2);
  assert.equal(data.suggestions.length, 1);
  assert.deepEqual(data.sources, []);
  assert.ok(!('demo' in data.scenes[0]));
  assert.equal(new Set(data.devices.map((d) => d.type)).size, 6);
});

test('foreign host and origin are rejected', async (t) => {
  const app = await start(t);
  const own = `127.0.0.1:${app.port}`;
  assert.equal((await call(app, 'GET', '/api/state', { headers: { host: `evil.example:${app.port}` } })).status, 403);
  assert.equal((await call(app, 'GET', '/', { headers: { host: 'evil.example' } })).status, 403);
  assert.equal((await call(app, 'GET', '/api/state', { headers: { origin: 'http://evil.example' } })).status, 403);
  assert.equal((await call(app, 'GET', '/api/state', { headers: { origin: 'null' } })).status, 403);
  assert.equal((await call(app, 'GET', '/api/state', { headers: { origin: `http://${own}` } })).status, 200);
  assert.equal((await call(app, 'GET', '/api/state', { headers: { host: `localhost:${app.port}` } })).status, 200);
});

test('static files are safe and cached', async (t) => {
  const app = await start(t);
  const home = await call(app, 'GET', '/');
  assert.equal(home.status, 200);
  assert.match(home.headers['content-type'], /text\/html/);
  assert.match(home.headers['content-security-policy'], /frame-ancestors 'none'/);
  assert.equal(home.headers['x-content-type-options'], 'nosniff');
  assert.equal(home.headers['referrer-policy'], 'no-referrer');
  assert.equal((await call(app, 'GET', '/', { headers: { 'if-none-match': home.headers.etag } })).status, 304);
  for (const url of ['/../secret.txt', '/%2e%2e/secret.txt', '/..%2fsecret.txt', '/..%5csecret.txt', '/%00', '//..//secret.txt']) {
    const res = await call(app, 'GET', url);
    assert.ok(res.status >= 400, url);
    assert.ok(!res.text.includes('TOPSECRET'), url);
  }
});

test('body limit, content type and JSON errors', async (t) => {
  const app = await start(t);
  const url = '/api/command';
  assert.equal((await call(app, 'POST', url, { raw: JSON.stringify({ text: 'x'.repeat(70000) }) })).status, 413);
  assert.equal((await call(app, 'POST', url, { raw: '{"text":"Licht an"}', headers: { 'content-type': 'text/plain' } })).status, 415);
  assert.equal((await call(app, 'POST', url, { raw: '{' })).status, 400);
  assert.equal((await call(app, 'GET', '/api/nope')).status, 404);
});

test('validation of patches, scenes, automations and settings', async (t) => {
  const app = await start(t);
  const set = (id, body) => call(app, 'POST', `/api/devices/${encodeURIComponent(id)}/set`, { body });
  for (const [id, body] of [
    ['demo:wz-decke', { brightness: 101 }], ['demo:wz-decke', { brightness: '5' }], ['demo:wz-decke', { temp: 1000 }],
    ['demo:wz-decke', { colour: 'red' }], ['demo:wz-decke', {}], ['demo:wz-decke', []], ['demo:ku-kaffee', { brightness: 5 }],
    ['demo:wz-heizung', { target: 99 }], ['demo:wz-heizung', { mode: 'cool' }], ['demo:flur-tuer', { locked: 'no' }],
    ['demo:flur-bewegung', { value: true }], ['demo:bad-licht', { temp: 3000 }],
  ]) {
    const res = await set(id, body);
    assert.equal(res.status, 400, `${id} ${JSON.stringify(body)}`);
    assert.ok(res.data.error.message);
  }
  assert.equal((await call(app, 'POST', '/api/devices/demo%3Awz-decke/set', { raw: '{"brightness":1e999}' })).status, 400);
  assert.equal((await set('demo:none', { on: true })).status, 404);
  assert.equal((await call(app, 'POST', '/api/scenes/none/run')).status, 404);
  const post = (url, body) => call(app, 'POST', url, { body });
  assert.equal((await post('/api/scenes', { name: 'x', icon: 'bomb', actions: [] })).status, 400);
  assert.equal((await post('/api/automations', { name: 'x', trigger: { type: 'time', at: '25:00', days: [1] }, actions: [] })).status, 400);
  assert.equal((await call(app, 'PATCH', '/api/settings', { body: { lat: 200 } })).status, 400);
  assert.equal((await call(app, 'PATCH', '/api/settings', { body: { accessKey: 'a' } })).status, 400);
  assert.equal((await post('/api/sources', { type: 'shelly', url: 'file:///etc/passwd' })).status, 400);
});

test('set, override, scenes, automations, suggestions and command', async (t) => {
  const app = await start(t);
  const api = (method, url, body) => call(app, method, url, { body });
  let res = await api('POST', '/api/devices/demo%3Awz-decke/set', { brightness: 55 });
  assert.deepEqual([res.data.device.state.on, res.data.device.state.brightness], [true, 55]);
  res = await api('PATCH', '/api/devices/demo%3Awz-decke', { name: 'Lüster', room: 'Salon' });
  assert.equal(res.data.device.name, 'Lüster');
  res = await api('POST', '/api/command', { text: 'Licht im Salon aus' });
  assert.equal(res.data.ok, true);
  assert.equal(res.data.actions.length, 1);
  res = await api('POST', '/api/scenes', { name: 'Test', icon: 'cup', actions: [{ id: 'demo:ku-kaffee', patch: { on: true } }] });
  const { scene } = res.data;
  assert.deepEqual((await api('POST', `/api/scenes/${scene.id}/run`)).data, { ok: true, failed: [] });
  res = await api('POST', '/api/automations', {
    name: 'A', trigger: { type: 'time', at: '03:00', days: [1] }, actions: [{ type: 'scene', id: scene.id }],
  });
  const { id } = res.data.automation;
  assert.equal((await api('PUT', `/api/automations/${id}`, { enabled: false })).data.automation.enabled, false);
  assert.equal((await api('POST', `/api/automations/${id}/run`)).data.ok, true);
  assert.equal((await api('DELETE', `/api/automations/${id}`)).data.ok, true);
  assert.equal((await api('DELETE', `/api/scenes/${scene.id}`)).data.ok, true);
  const [suggestion] = (await api('GET', '/api/state')).data.suggestions;
  assert.equal((await api('POST', `/api/suggestions/${suggestion.id}/accept`)).status, 200);
  const state = (await api('GET', '/api/state')).data;
  assert.equal(state.suggestions.length, 0);
  assert.ok(state.activity.some((entry) => entry.origin === 'command'));
});

test('SSE sends state, device and activity', async (t) => {
  const app = await start(t);
  let text = '';
  const req = http.get(`${app.url}/api/events`, (res) => res.on('data', (chunk) => (text += chunk)));
  req.on('error', () => {});
  t.after(() => req.destroy());
  await until(() => text.includes('event: state'));
  await call(app, 'POST', '/api/devices/demo%3Awz-decke/set', { body: { on: true } });
  await until(() => text.includes('event: device') && text.includes('event: activity'));
});

test('sources: demo goes away, credentials never leak, adapter failures are 502', async (t) => {
  let broken = false;
  const hue = await fakeServer(t, ({ method }) => {
    if (broken) return [500, {}];
    if (method === 'PUT') return [200, [{ success: {} }]];
    return [200, { 1: { name: 'Lampe', type: 'Dimmable light', state: { on: false, bri: 100, reachable: true } } }];
  });
  const app = await start(t, { pollMs: 60000 });
  const logged = [];
  t.mock.method(console, 'error', (...args) => logged.push(args.join(' ')));
  const token = 'SECRET-HUE-TOKEN';
  const res = await call(app, 'POST', '/api/sources', { body: { type: 'hue', url: `${hue.url}/`, token } });
  assert.equal(res.status, 200);
  assert.equal(res.data.source.url, hue.url);
  const state = await call(app, 'GET', '/api/state');
  assert.equal(state.data.demo, false);
  assert.deepEqual(state.data.scenes, []);
  assert.deepEqual(state.data.automations, []);
  broken = true;
  const id = state.data.devices.find((d) => d.id.endsWith('light-1')).id;
  const failed = await call(app, 'POST', `/api/devices/${encodeURIComponent(id)}/set`, { body: { on: true } });
  assert.equal(failed.status, 502);
  const bad = await call(app, 'POST', '/api/sources', {
    body: { type: 'homebridge', url: 'http://127.0.0.1:1', username: 'u', password: 'SECRET-PASSWORD' },
  });
  assert.equal(bad.status, 502);
  for (const text of [res.text, state.text, failed.text, bad.text, logged.join()]) assert.ok(!text.includes('SECRET'));
  assert.ok((await readFile(path.join(app.dir, 'config', 'config.json'), 'utf8')).includes(token));
  assert.equal((await call(app, 'DELETE', `/api/sources/${res.data.source.id}`)).status, 200);
});

test('hue pairing needs the link button', async (t) => {
  const hue = await fakeServer(t, () => [200, [{ error: { type: 101 } }]]);
  const app = await start(t);
  const res = await call(app, 'POST', '/api/sources/hue/pair', { body: { url: hue.url } });
  assert.equal(res.status, 409);
  assert.equal(res.data.error.code, 'link_button');
});

test('non-loopback host requires the access key', async (t) => {
  const app = await start(t, { host: '0.0.0.0' });
  assert.ok(app.accessKey.length > 20);
  assert.equal((await call(app, 'GET', '/api/state')).status, 401);
  assert.equal((await call(app, 'GET', '/api/state', { headers: { authorization: 'Bearer wrong' } })).status, 401);
  assert.equal((await call(app, 'GET', '/api/state', { headers: { authorization: `Bearer ${app.accessKey}` } })).status, 200);
  const login = await call(app, 'GET', `/?key=${app.accessKey}`);
  assert.equal(login.status, 302);
  assert.match(login.headers['set-cookie'][0], /HttpOnly; SameSite=Strict/);
  const cookie = login.headers['set-cookie'][0].split(';')[0];
  const state = await call(app, 'GET', '/api/state', { headers: { cookie } });
  assert.equal(state.status, 200);
  assert.ok(!state.text.includes(app.accessKey));
});

test('port in use gives a German message', async (t) => {
  const app = await start(t);
  await assert.rejects(createServer({ port: app.port, configDir: await tempDir(t) }), /anderen Programm belegt/);
});

test('persisted sources reconnect on start and demo stays off', async (t) => {
  const shelly = await fakeServer(t, ({ url }) => {
    if (url === '/shelly') return [200, { type: 'SHPLG-S' }];
    return [200, { relays: [{ ison: false }] }];
  });
  const first = await start(t, { pollMs: 60000 });
  await call(first, 'POST', '/api/sources', { body: { type: 'shelly', url: shelly.url } });
  await first.close();
  const second = await createServer({ port: 0, configDir: path.join(first.dir, 'config'), pollMs: 60000 });
  t.after(() => second.close());
  await until(() => second.hub.devices().length === 1 && second.hub.state().sources[0].status === 'ok');
  assert.equal(second.hub.state().demo, false);
});
