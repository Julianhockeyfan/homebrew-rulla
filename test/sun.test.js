import assert from 'node:assert/strict';
import { test } from 'node:test';
import { sunTimes } from '../src/sun.js';

const near = (date, expected) =>
  assert.ok(Math.abs(date - Date.parse(expected)) <= 3 * 60000, `${date.toISOString()} vs ${expected}`);

test('Berlin summer solstice', () => {
  const { sunrise, sunset } = sunTimes(new Date(2026, 5, 21, 12));
  near(sunrise, '2026-06-21T02:43:00Z');
  near(sunset, '2026-06-21T19:33:00Z');
});

test('Berlin winter solstice', () => {
  const { sunrise, sunset } = sunTimes(new Date(2026, 11, 21, 12));
  near(sunrise, '2026-12-21T07:15:00Z');
  near(sunset, '2026-12-21T14:54:00Z');
});

test('polar day and night give null', () => {
  assert.deepEqual(sunTimes(new Date(2026, 5, 21), 78.2, 15.6), { sunrise: null, sunset: null });
  assert.deepEqual(sunTimes(new Date(2026, 11, 21), 78.2, 15.6), { sunrise: null, sunset: null });
});
