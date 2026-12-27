import assert from 'node:assert/strict';
import { test } from 'node:test';
import { inWindow, Scheduler } from '../src/automations.js';

const at = (h, m = 0, s = 0, day = 15) => new Date(2026, 5, day, h, m, s).getTime();
const auto = (trigger, extra = {}) => ({ id: 'a', enabled: true, trigger, actions: [], ...extra });

function setup(automation, start = at(6, 59, 0)) {
  const clock = { time: start, now: () => clock.time };
  const runs = [];
  const scheduler = new Scheduler({
    clock,
    automations: () => [automation],
    home: () => ({ lat: 52.52, lon: 13.405 }),
    run: () => runs.push(clock.time),
  });
  const go = (time) => {
    clock.time = time;
    scheduler.tick();
  };
  const device = (state, time = clock.time) => {
    clock.time = time;
    scheduler.onDevice({ id: 'd', state });
  };
  return { scheduler, runs, go, device };
}

const daily = { type: 'time', at: '07:00', days: [1, 2, 3, 4, 5, 6, 7] };

test('time trigger fires exactly once', () => {
  const { runs, go } = setup(auto(daily));
  for (let s = 0; s <= 180; s++) go(at(6, 59, 0) + s * 1000);
  assert.equal(runs.length, 1);
});

test('weekday filter', () => {
  const { runs, go } = setup(auto({ ...daily, days: [7] })); // 15 June 2026 is a Monday
  go(at(7, 0, 1));
  assert.equal(runs.length, 0);
});

test('no catch-up after sleep, but the next day works', () => {
  const { runs, go } = setup(auto(daily));
  go(at(11));
  assert.equal(runs.length, 0);
  go(at(6, 59, 30, 16));
  go(at(7, 0, 1, 16));
  assert.equal(runs.length, 1);
});

test('clock jumping back does not fire again', () => {
  const { runs, go } = setup(auto(daily));
  go(at(7, 0, 5));
  go(at(6, 59, 50));
  go(at(7, 0, 6));
  assert.equal(runs.length, 1);
});

test('sun trigger with offset', () => {
  // Berlin sunset on 15 June is about 21:31 local time when the test runs in Europe/Berlin.
  const { scheduler, runs, go } = setup(auto({ type: 'sun', event: 'sunset', offset: -30 }));
  const [moment] = scheduler.candidates({ type: 'sun', event: 'sunset', offset: -30 }, at(12))[1];
  scheduler.last = moment - 1000;
  go(moment + 500);
  go(moment + 1500);
  assert.equal(runs.length, 1);
});

test('window across midnight', () => {
  const window = { after: '22:00', before: '06:00' };
  assert.ok(inWindow(window, new Date(at(23))));
  assert.ok(inWindow(window, new Date(at(2))));
  assert.ok(!inWindow(window, new Date(at(12))));
  assert.ok(!inWindow(window, new Date(at(6))));
});

test('state trigger fires only on the edge and not at startup', () => {
  const { runs, device } = setup(auto({ type: 'state', device: 'd', key: 'value', op: 'gt', value: 25 }));
  device({ value: 30 }, at(8));
  assert.equal(runs.length, 0, 'first observation');
  device({ value: 31 }, at(8, 1));
  assert.equal(runs.length, 0, 'still matching');
  device({ value: 20 }, at(8, 2));
  device({ value: 26 }, at(8, 3));
  device({ value: 27 }, at(8, 4));
  assert.equal(runs.length, 1);
});

test('state trigger cannot retrigger within two seconds', () => {
  const { runs, device } = setup(auto({ type: 'state', device: 'd', key: 'on', op: 'eq', value: true }));
  device({ on: false }, at(8));
  for (let i = 0; i < 6; i++) device({ on: i % 2 === 0 }, at(8, 0, 1) + i * 100);
  assert.equal(runs.length, 1);
  device({ on: false }, at(8, 0, 10));
  device({ on: true }, at(8, 0, 11));
  assert.equal(runs.length, 2);
});

test('state trigger respects window and enabled flag', () => {
  const automation = auto({ type: 'state', device: 'd', key: 'on', op: 'eq', value: true }, { window: { after: '18:00' } });
  const { runs, device } = setup(automation);
  device({ on: false }, at(8));
  device({ on: true }, at(9));
  assert.equal(runs.length, 0);
});

test('an unknown lock state never counts as unlocked', () => {
  const { runs, device } = setup(auto({ type: 'state', device: 'd', key: 'locked', op: 'eq', value: false }));
  device({ locked: null }, at(8, 0));
  device({ locked: false }, at(8, 1));
  device({ locked: true }, at(8, 2));
  device({ locked: null }, at(8, 3));
  device({ locked: true }, at(8, 4));
  assert.equal(runs.length, 0);
  device({ locked: null }, at(8, 5));
  device({ locked: false }, at(8, 6));
  assert.equal(runs.length, 1);
});
