import assert from 'node:assert/strict';
import { test } from 'node:test';
import { recordHabit, suggest } from '../src/habits.js';

const NOW = new Date(2026, 5, 20, 12).getTime();
const at = (day, h, m) => new Date(2026, 5, day, h, m).getTime();
const devices = [{ id: 'x:lamp', name: 'Lampe', type: 'light' }, { id: 'x:door', name: 'Tür', type: 'lock' }];
const fill = (events, origin = 'user') => {
  const habits = { events: [], dismissed: [] };
  for (const [time, patch = { on: true }, id = 'x:lamp'] of events) recordHabit(habits, { id, patch, origin, at: time });
  return habits;
};
const run = (habits, automations = []) => suggest({ habits, devices, automations, scenes: [], now: NOW });
const three = [[at(15, 22, 0)], [at(16, 22, 10)], [at(17, 22, 20)]];

test('three days inside thirty minutes give a suggestion', () => {
  const [suggestion] = run(fill(three));
  assert.equal(suggestion.automation.trigger.at, '22:10');
  assert.match(suggestion.title, /Lampe um 22:10 Uhr einschalten/);
  assert.ok(suggestion.reason.includes('3 Tagen'));
});

test('no suggestion for too few days, wide spread, old events or other origins', () => {
  assert.equal(run(fill([[at(15, 22, 0)], [at(15, 22, 5)], [at(16, 22, 0)]])).length, 0);
  assert.equal(run(fill([[at(15, 20, 0)], [at(16, 21, 0)], [at(17, 22, 0)]])).length, 0);
  assert.equal(run(fill([[at(1, 22, 0)], [at(2, 22, 0)], [at(3, 22, 0)]])).length, 0);
  assert.equal(run(fill(three, 'automation')).length, 0);
});

test('windows may wrap around midnight', () => {
  assert.equal(run(fill([[at(15, 23, 50)], [at(17, 0, 5)], [at(18, 23, 55)]])).length, 1);
});

test('covered or dismissed suggestions are hidden', () => {
  const habits = fill(three);
  const automation = { trigger: { type: 'time', at: '22:00' }, actions: [{ type: 'device', id: 'x:lamp', patch: { on: true } }] };
  assert.equal(run(habits, [automation]).length, 0);
  habits.dismissed.push(run(habits)[0].id);
  assert.equal(run(habits).length, 0);
});

test('never learns locks, and history is bounded', () => {
  assert.equal(run(fill(three.map(([t]) => [t, { locked: false }, 'x:door']))).length, 0);
  assert.equal(fill(Array.from({ length: 700 }, (_, i) => [NOW - 1000 + i])).events.length, 500);
});
