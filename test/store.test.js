import assert from 'node:assert/strict';
import { readdir, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';
import { defaultConfigDir, Store } from '../src/store.js';
import { tempDir } from '../test-support/helpers.js';

test('config directory precedence', () => {
  assert.equal(defaultConfigDir({ RULLA_CONFIG_DIR: '/a' }), path.resolve('/a'));
  assert.equal(defaultConfigDir({ XDG_CONFIG_HOME: '/x' }), path.join('/x', 'rulla'));
  assert.ok(defaultConfigDir({}).endsWith(path.join('.config', 'rulla')));
});

test('parallel writes are serialised and leave no temp files', async (t) => {
  const dir = await tempDir(t);
  const store = new Store(dir);
  await store.load();
  await Promise.all(Array.from({ length: 20 }, (_, i) => store.update((data) => data.scenes.push(i))));
  const saved = JSON.parse(await readFile(store.file, 'utf8'));
  assert.equal(saved.scenes.length, 20);
  assert.deepEqual(await readdir(dir), ['config.json']);
  if (process.platform !== 'win32') assert.equal((await stat(store.file)).mode & 0o777, 0o600);
});

for (const [label, content] of [['broken JSON', '{"sources": ['], ['wrong type', '[1,2]']]) {
  test(`corrupt file is backed up: ${label}`, async (t) => {
    const dir = await tempDir(t);
    await writeFile(path.join(dir, 'config.json'), content);
    const store = new Store(dir);
    await store.load();
    assert.equal(await readFile(store.backup, 'utf8'), content);
    assert.deepEqual(store.data.sources, []);
  });
}
