import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { discover } from '../src/client.js';
import { acquireLock, lockFile, readLiveLock } from '../src/lock.js';
import { createServer } from '../src/server.js';
import { ensureKey, readServerSettings, serverFile, updateServerSettings } from '../src/settings.js';
import { tempDir } from '../test-support/helpers.js';

const bin = fileURLToPath(new URL('../bin/rulla.js', import.meta.url));
const cli = (dir, args, env = {}) =>
  new Promise((resolve) => {
    const base = { ...process.env, RULLA_CONFIG_DIR: dir, RULLA_URL: '', RULLA_KEY: '', ...env };
    execFile(process.execPath, [bin, ...args], { env: base }, (error, stdout, stderr) =>
      resolve({ code: error?.code ?? 0, stdout, stderr }),
    );
  });

test('a second server on the same config dir is refused, and the lock is released', async (t) => {
  const dir = await tempDir(t);
  const first = await createServer({ port: 0, configDir: dir });
  t.after(() => first.close());
  await assert.rejects(createServer({ port: 0, configDir: dir }), /läuft bereits/);
  await first.close();
  assert.equal(await readLiveLock(dir), null);
  await (await createServer({ port: 0, configDir: dir })).close();
});

test('stale locks are taken over: dead PID, reused PID, garbage', async (t) => {
  const dir = await tempDir(t);
  const gone = await new Promise((resolve) => {
    const child = spawn(process.execPath, ['-e', '']);
    child.on('exit', () => resolve(child.pid));
  });
  // A live PID whose guard port answers nobody stands for a reused PID after a crash.
  for (const content of [{ pid: gone, guard: 1, token: 'a' }, { pid: process.pid, guard: 1, token: 'a' }, 'garbage']) {
    await writeFile(lockFile(dir), JSON.stringify(content));
    const lock = await acquireLock(dir);
    assert.equal((await readLiveLock(dir)).pid, process.pid);
    await lock.release();
  }
});

test('racing starters: exactly one wins', async (t) => {
  const dir = await tempDir(t);
  await writeFile(lockFile(dir), '{"pid":1,"guard":1,"token":"old"}');
  const results = await Promise.allSettled(Array.from({ length: 6 }, () => acquireLock(dir)));
  const won = results.filter((result) => result.status === 'fulfilled');
  assert.equal(won.length, 1);
  await won[0].value.release();
});

test('concurrent setting writes keep every value and a single key', async (t) => {
  const dir = await tempDir(t);
  const [a, b, c] = await Promise.all([
    ensureKey(dir),
    ensureKey(dir),
    ensureKey(dir),
    updateServerSettings(dir, (s) => (s.port = 5000)),
    updateServerSettings(dir, (s) => (s.host = '0.0.0.0')),
  ]);
  assert.ok(a === b && b === c);
  assert.deepEqual(await readServerSettings(dir), { key: a, port: 5000, host: '0.0.0.0' });
  if (process.platform !== 'win32') assert.equal((await stat(serverFile(dir))).mode & 0o777, 0o600);
});

test('CLI: config host/port and key', async (t) => {
  const dir = await tempDir(t);
  assert.match((await cli(dir, ['config'])).stdout, /config\.json/);
  const loop = await cli(dir, ['key']);
  assert.match(loop.stdout, /kein Zugangsschlüssel/);
  assert.equal((await readServerSettings(dir)).key, undefined);
  assert.match((await cli(dir, ['config', 'port', '5111'])).stdout, /neu starten/);
  assert.equal((await cli(dir, ['config', 'host', '0.0.0.0'])).code, 0);
  for (const bad of [['port', '0'], ['port', 'x'], ['host', 'a b'], ['nope', '1']]) {
    assert.equal((await cli(dir, ['config', ...bad])).code, 1, bad.join(' '));
  }
  const shown = await cli(dir, ['key']);
  const { key } = await readServerSettings(dir);
  assert.match(shown.stdout, /:5111\/\?key=/);
  assert.ok(shown.stdout.includes(key));
});

test('CLI finds port and key by itself and keeps the key at home', async (t) => {
  const dir = await tempDir(t);
  const app = await createServer({ port: 0, host: '0.0.0.0', configDir: dir });
  t.after(() => app.close());
  const status = await cli(dir, ['status']);
  assert.equal(status.code, 0, status.stderr);
  assert.match(status.stdout, /Geräte/);
  const found = await discover(dir, {});
  assert.deepEqual(found, { url: `http://127.0.0.1:${app.port}`, key: app.accessKey });
  for (const url of [`http://192.0.2.7:${app.port}`, `http://example.com:${app.port}`, `http://127.0.0.1:${app.port + 1}`, `https://127.0.0.1:${app.port}`]) {
    assert.equal((await discover(dir, { RULLA_URL: url })).key, undefined, url);
  }
  assert.equal((await discover(dir, { RULLA_KEY: 'mine' })).key, 'mine');
  assert.equal((await cli(dir, ['status'], { RULLA_KEY: 'wrong' })).code, 1);
  assert.ok(!(await readFile(path.join(dir, 'config.json'), 'utf8').catch(() => '')).includes(app.accessKey));
  await app.close();
  // Without a running server the port may belong to anybody.
  assert.equal((await discover(dir, {})).key, undefined);
});

test('a key stored by the previous version moves to server.json', async (t) => {
  const dir = await tempDir(t);
  await writeFile(path.join(dir, 'config.json'), JSON.stringify({ accessKey: 'old-key-from-config' }));
  const app = await createServer({ port: 0, host: '0.0.0.0', configDir: dir });
  t.after(() => app.close());
  assert.equal(app.accessKey, 'old-key-from-config');
  assert.ok(!(await readFile(path.join(dir, 'config.json'), 'utf8')).includes('accessKey'));
});
