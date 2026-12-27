import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';
import { beginLogin, codeFrom } from '../src/adapters/alexa.js';
import { carState } from '../src/car.js';
import { createServer } from '../src/server.js';
import { sceneUnlocks } from '../src/util.js';
import { fakeAmazon, landing } from '../test-support/amazon.js';
import { keepAlive, tempDir } from '../test-support/helpers.js';

async function start(t, amazon, dir) {
  keepAlive(t);
  dir ??= await tempDir(t);
  const app = await createServer({ port: 0, configDir: dir, fetch: amazon.fetch });
  t.after(() => app.close());
  app.dir = dir;
  app.api = async (method, url, body) => {
    const res = await fetch(`${app.url}/api${url}`, { method, headers: body ? { 'content-type': 'application/json' } : {}, body: body && JSON.stringify(body) });
    const text = await res.text();
    return { status: res.status, data: JSON.parse(text), text };
  };
  return app;
}

async function signIn(app) {
  assert.equal((await app.api('POST', '/sources/alexa/begin')).status, 200);
  return app.api('POST', '/sources/alexa/finish', { address: landing('ANcode1') });
}

test('the sign-in address proves the code belongs to this Rulla', () => {
  const { login, url } = beginLogin();
  const query = new URL(url).searchParams;
  assert.ok(url.startsWith('https://www.amazon.de/ap/signin?'));
  assert.equal(query.get('openid.oa2.code_challenge'), createHash('sha256').update(login.verifier).digest('base64url'));
  assert.ok(!url.includes(login.verifier));
  assert.equal(codeFrom(` ${landing('ANx')}\n`), 'ANx');
  for (const bad of ['', 'ANx', 'https://www.amazon.de/', landing('ANx').replace('www.amazon.de', 'www.amazon.de.example.com'), landing('')]) {
    assert.throws(() => codeFrom(bad), { status: 400 });
  }
});

test('sign in, say a sentence, sign out', async (t) => {
  const amazon = fakeAmazon();
  const app = await start(t, amazon);
  assert.equal((await app.api('POST', '/sources/alexa/finish', { address: landing('ANcode1') })).status, 400);
  const { status, data, text } = await signIn(app);
  assert.equal(status, 200, text);
  assert.deepEqual(data.source.echoes.map((echo) => echo.name), ['Echo Küche', 'Echo Flur', 'Echo Keller']);
  assert.ok(!text.includes('secret') && !(await app.api('GET', '/state')).text.includes('secret'));
  assert.equal((await app.api('POST', '/sources/alexa/begin')).status, 400);

  const scene = (await app.api('POST', '/scenes', { name: 'Garten', icon: 'spark', say: 'schalte das Gartenlicht ein', echo: 'E2' })).data.scene;
  assert.equal((await app.api('POST', '/scenes', { name: 'X', icon: 'spark', say: 'x', echo: 'TV' })).status, 400);
  assert.equal((await app.api('POST', '/scenes', { name: 'X', icon: 'spark' })).status, 400);
  assert.deepEqual((await app.api('POST', `/scenes/${scene.id}/run`)).data, { ok: true, failed: [] });
  assert.deepEqual(amazon.said, [['Alexa.TextCommand', 'E2', 'CUSTOMER', 'schalte das Gartenlicht ein']]);
  assert.equal((await app.api('POST', '/command', { text: 'Garten' })).data.ok, true);
  assert.equal(amazon.said.length, 2);
  assert.deepEqual(carState(app.hub).scenes.map((entry) => entry.name), ['Garten']);

  assert.equal((await app.api('DELETE', `/sources/${data.source.id}`)).status, 200);
  assert.equal(amazon.deregistered, true);
  assert.ok(!(await readFile(path.join(app.dir, 'config.json'), 'utf8')).includes('secret'));
  const run = (await app.api('POST', `/scenes/${scene.id}/run`)).data;
  assert.deepEqual([run.ok, run.error], [false, 'Alexa ist nicht verbunden.']);
});

test('an expired session is renewed, a refused command is not repeated', async (t) => {
  const amazon = fakeAmazon();
  const app = await start(t, amazon);
  await signIn(app);
  const say = () => app.hub.tellAlexa({ say: 'hallo' });
  amazon.session = 2;
  await say();
  assert.equal(amazon.said.length, 1);
  const sent = () => amazon.calls.filter((call) => call.endsWith('/api/behaviors/preview')).length;
  for (const [status, message] of [[429, /Zu viele/], [500, /nicht angenommen/]]) {
    amazon.status = status;
    const before = sent();
    await assert.rejects(say(), message);
    assert.equal(sent(), before + 1);
  }
  await assert.rejects(app.hub.tellAlexa({ say: 'hallo', echo: 'E3' }), /Echo Keller ist nicht/);
  // After a restart the stored token does; once Amazon refuses it, it is not asked again and again.
  await app.close();
  amazon.status = 200;
  const again = await start(t, amazon, app.dir);
  await assert.doesNotReject(async () => {
    for (let i = 0; i < 100 && !again.hub.alexa().echoes.length; i++) await new Promise((resolve) => setTimeout(resolve, 20));
    await again.hub.tellAlexa({ say: 'noch da' });
  });
  amazon.valid = false;
  amazon.session = 3;
  await assert.rejects(again.hub.tellAlexa({ say: 'x' }), /melde dich neu an/);
  const before = amazon.calls.length;
  await assert.rejects(again.hub.tellAlexa({ say: 'x' }), /melde dich neu an/);
  assert.equal(amazon.calls.length, before);
});

test('sentences that open a door stay out of the car', () => {
  const opens = (say) => sceneUnlocks({ actions: [], say });
  for (const say of ['Schließ die Haustür auf', 'öffne die Haustür', 'Haustür öffnen', 'entriegle das Schloss', 'unlock the front door', 'mach die Tür auf', 'sperr auf']) assert.equal(opens(say), true, say);
  for (const say of ['schalte das Licht ein', 'schließ die Haustür ab', 'stelle das Türlicht auf 50 Prozent', 'schließe den Rollladen auf 30 Prozent', 'mach die Musik lauter']) assert.equal(opens(say), false, say);
});
