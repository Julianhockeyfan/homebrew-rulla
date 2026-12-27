import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, readFile } from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { dropCarKey, ensureCarKey } from '../src/car.js';
import { lanAddresses } from '../src/client.js';
import { AppError } from '../src/errors.js';
import { createServer } from '../src/server.js';
import { updateServerSettings } from '../src/settings.js';
import { tempDir } from '../test-support/helpers.js';

const cli = fileURLToPath(new URL('../bin/rulla.js', import.meta.url));

function call(app, key, method, url, body) {
  return new Promise((resolve, reject) => {
    const payload = body && JSON.stringify(body);
    const headers = { host: `127.0.0.1:${app.port}`, authorization: `Bearer ${key}`, ...(payload && { 'content-type': 'application/json' }) };
    const req = http.request({ host: '127.0.0.1', port: app.port, method, path: url, headers }, (res) => {
      let text = '';
      res.on('data', (chunk) => (text += chunk));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, data: JSON.parse(text) }));
    });
    req.on('error', reject);
    req.end(payload);
  });
}

async function start(t) {
  const dir = await tempDir(t);
  const app = await createServer({ port: 0, host: '0.0.0.0', configDir: dir });
  t.after(() => app.close());
  return { app, dir, key: await ensureCarKey(dir) };
}

test('the car key opens only the car routes, until it is dropped', async (t) => {
  const { app, dir, key } = await start(t);
  const ok = await call(app, key, 'GET', '/api/car');
  assert.equal(ok.status, 200);
  assert.ok(Number(ok.headers['content-length']) > 0);
  assert.equal(ok.headers['transfer-encoding'], undefined);
  assert.equal(ok.data.devices.length, 17);
  for (const [method, url] of [['GET', '/api/state'], ['GET', '/'], ['GET', '/api/carx'], ['POST', '/api/devices/demo%3Awz-steh/set'], ['PATCH', '/api/settings']]) {
    assert.equal((await call(app, key, method, url)).status, 401, url);
  }
  assert.equal((await call(app, 'wrong', 'GET', '/api/car')).status, 401);
  await dropCarKey(dir);
  assert.equal((await call(app, key, 'GET', '/api/car')).status, 401);
  assert.equal((await call(app, 'null', 'GET', '/api/car')).status, 401);
});

test('the car switches and locks, but never unlocks', async (t) => {
  const { app, key } = await start(t);
  const find = (data, id) => data.devices.find((device) => device.id === id);
  const on = await call(app, key, 'POST', '/api/car/devices/demo%3Awz-decke/set', { on: true, brightness: 55 });
  assert.equal(find(on.data, 'demo:wz-decke').state.brightness, 55);
  const door = '/api/car/devices/demo%3Aflur-tuer/set';
  for (const locked of [false, 0, null, 'false']) assert.equal((await call(app, key, 'POST', door, { locked })).status, 403);
  assert.equal((await call(app, key, 'POST', door, { locked: true })).status, 200);

  const scene = await app.hub.createScene({ name: 'Auf', icon: 'door', actions: [{ id: 'demo:flur-tuer', patch: { locked: false } }] });
  const state = await call(app, key, 'GET', '/api/car');
  assert.ok(!state.data.scenes.some((entry) => entry.id === scene.id));
  assert.equal((await call(app, key, 'POST', `/api/car/scenes/${scene.id}/run`)).status, 403);
  assert.equal(app.hub.device('demo:flur-tuer').state.locked, true);
  assert.equal((await call(app, key, 'POST', `/api/car/scenes/${state.data.scenes[0].id}/run`)).status, 200);
});

test('rulla auto writes the stick', async (t) => {
  const dir = await tempDir(t);
  const stick = path.join(dir, 'stick');
  await mkdir(stick);
  const run = (...args) => new Promise((resolve) => {
    execFile(process.execPath, [cli, 'auto', ...args], { env: { ...process.env, RULLA_CONFIG_DIR: dir } }, (error, stdout, stderr) => resolve({ code: error?.code ?? 0, text: stdout + stderr }));
  });
  assert.match((await run(stick)).text, /config host 0\.0\.0\.0/);
  await updateServerSettings(dir, (settings) => Object.assign(settings, { host: '192.168.7.8', port: 4700 }));
  assert.equal((await run(stick)).code, 0);
  const text = await readFile(path.join(stick, 'Rulla', 'settings.txt'), 'utf8');
  assert.match(text, /^address = 192\.168\.7\.8\r\nport = 4700\r\nkey = [\w-]{32}\r\n$/);
  assert.equal((await run('aus')).code, 0);
  assert.equal(JSON.parse(await readFile(path.join(dir, 'server.json'), 'utf8')).carKey, undefined);
  assert.equal((await run(path.join(dir, 'fehlt'))).code, 1);
});

test('a slow device does not hold the car up, and its failure is told later', async (t) => {
  const { app, key } = await start(t);
  let fail;
  t.mock.method(app.hub, 'set', () => new Promise((_, reject) => (fail = () => reject(new AppError(502, 'jammed', 'Das Schloss klemmt.')))));
  const began = Date.now();
  const answer = await call(app, key, 'POST', '/api/car/devices/demo%3Aflur-tuer/set', { locked: true });
  assert.equal(answer.status, 200);
  assert.ok(Date.now() - began >= 900);
  assert.equal(answer.data.late, null);
  fail();
  let state;
  for (let i = 0; i < 50 && !state?.late; i++) state = (await call(app, key, 'GET', '/api/car')).data;
  assert.equal(state.late.text, 'Haustür: Das Schloss klemmt.');
});

test('the address at home comes before those of virtual networks', () => {
  const at = (address) => [{ address, family: 'IPv4', internal: false }];
  const found = lanAddresses('0.0.0.0', {
    'vEthernet (WSL)': at('172.20.0.1'), docker0: at('172.17.0.1'), 'br-1': at('172.18.0.1'), utun3: at('10.8.0.2'), WLAN: at('192.168.178.20'),
  });
  assert.equal(found[0], '192.168.178.20');
  assert.equal(found.length, 5);
});
