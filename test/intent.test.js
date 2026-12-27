import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DemoAdapter, demoScenes } from '../src/adapters/demo.js';
import { parseIntent } from '../src/intent.js';

const adapter = new DemoAdapter();
await adapter.connect();
const devices = adapter.devices();
await adapter.close();
const scenes = demoScenes();
const run = (text) => parseIntent(text, { devices, scenes });
const acts = (text) => {
  const result = run(text);
  assert.ok(result.ok, `${text}: ${result.reply}`);
  return Object.fromEntries(result.actions.map((a) => [a.id.slice(5), a.patch]));
};

const lights = ['wz-decke', 'wz-steh', 'ku-licht', 'sz-nacht', 'bad-licht', 'flur-licht', 'az-lampe'];
const all = (ids, patch) => Object.fromEntries(ids.map((id) => [id, patch]));

const COMMANDS = [
  ['Mach das Licht im Wohnzimmer an', all(['wz-decke', 'wz-steh'], { on: true })],
  ['Schalte das Licht im Flur ein', { 'flur-licht': { on: true } }],
  ['Kannst du bitte das Licht in der Küche ausmachen?', { 'ku-licht': { on: false } }],
  ['Licht aus', all(lights, { on: false })],
  ['alles aus', all([...lights, 'ku-kaffee'], { on: false })],
  ['Alle Lichter an', all(lights, { on: true })],
  ['Dimme die Küche auf 30 Prozent', { 'ku-licht': { brightness: 30 } }],
  ['Stell die Heizung im Bad auf 22 Grad', { 'bad-heizung': { target: 22 } }],
  ['Heizung im Bad auf 21,5 Grad', { 'bad-heizung': { target: 21.5 } }],
  ['Heizung im Schlafzimmer wärmer', { 'sz-heizung': { target: 19 } }],
  ['Mach es im Bad kälter', { 'bad-heizung': { target: 21 } }],
  ['Heizung im Bad aus', { 'bad-heizung': { mode: 'off' } }],
  ['Rollladen im Schlafzimmer halb runter', { 'sz-rollladen': { position: 50 } }],
  ['Rollläden hoch', all(['wz-rollladen', 'sz-rollladen'], { position: 100 })],
  ['Rolladen im Wohnzimmer zu', { 'wz-rollladen': { position: 0 } }],
  ['Rollladen im Wohnzimmer auf 30 Prozent', { 'wz-rollladen': { position: 30 } }],
  ['Schließ die Haustür ab', { 'flur-tuer': { locked: true } }],
  ['Schließ die Haustür auf', { 'flur-tuer': { locked: false } }],
  ['unlock the front door', { 'flur-tuer': { locked: false } }],
  ['turn off the kitchen lights', { 'ku-licht': { on: false } }],
  ['Kaffeemaschine an', { 'ku-kaffee': { on: true } }],
  ['Stehlampe aus', { 'wz-steh': { on: false } }],
  ['Wohnzimmerlicht an', all(['wz-decke', 'wz-steh'], { on: true })],
  ['Licht in Küche und Bad an', all(['ku-licht', 'bad-licht'], { on: true })],
  ['Licht im Bad an und im Flur aus', { 'bad-licht': { on: true }, 'flur-licht': { on: false } }],
  ['Licht aus und Rollläden runter', { ...all(lights, { on: false }), ...all(['wz-rollladen', 'sz-rollladen'], { position: 0 }) }],
];

for (const [text, expected] of COMMANDS) {
  test(`command: ${text}`, () => assert.deepEqual(acts(text), expected));
}

const REFUSED = [
  'Mach das Licht nicht an',
  'Bitte keine Heizung im Bad',
  "Don't turn off the lights",
  'Schließ die Haustür nicht auf',
  'Alles aus außer Küche',
  'Licht im Keller an',
  'Mach die Haustür auf',
  'Öffne die Haustür',
  'Alle Türen aufschließen',
  'Mach das Licht in 10 Minuten aus',
  'Licht um 18 Uhr an',
  'Wenn ich komme Licht an',
  'Mach Musik an',
  'Heizung auf 80 Grad',
  'Licht an aus',
  'Licht',
  'Licht im Bad an und Kuchen backen aus',
  '',
];

for (const text of REFUSED) {
  test(`refused: ${text || '(empty)'}`, () => {
    const result = run(text);
    assert.equal(result.ok, false);
    assert.deepEqual(result.actions, []);
    assert.ok(result.reply.length > 10);
  });
}

test('"alles aus" never touches locks or covers', () => {
  const ids = Object.keys(acts('alles aus'));
  assert.ok(!ids.includes('flur-tuer') && !ids.some((id) => id.includes('roll')));
});

test('scenes by name', () => {
  assert.equal(run('Filmabend').scene, 'demo-film');
  assert.equal(run('Starte die Szene Gute Nacht').scene, 'demo-nacht');
  assert.equal(run('Guten Morgen').scene, 'demo-morgen');
  assert.equal(run('Szene Alles aus').scene, 'demo-aus');
  assert.equal(run('alles aus').scene, undefined);
});

test('a scene that unlocks is not run from free text', () => {
  const unlock = [{ id: 's', name: 'Party', actions: [{ id: 'demo:flur-tuer', patch: { locked: false } }] }];
  assert.equal(parseIntent('Party', { devices, scenes: unlock }).ok, false);
});

test('questions answer without acting', () => {
  for (const [text, pattern] of [
    ['Wie warm ist es im Bad?', /21,2/],
    ['Welche Lichter sind an?', /Stehlampe.*Küchenlicht/],
    ['Ist die Haustür abgeschlossen?', /Haustür.*abgeschlossen/],
    ['Wie hoch ist die Luftfeuchtigkeit im Bad?', /54/],
    ['Ist das Licht in der Küche an?', /Küchenlicht/],
    ['Which lights are on?', /Stehlampe/],
  ]) {
    const result = run(text);
    assert.equal(result.ok, true, text);
    assert.deepEqual(result.actions, []);
    assert.match(result.reply, pattern);
  }
});
