import { sunTimes } from './sun.js';

const GRACE = 120000;
const COOLDOWN = 2000;
const MAX_PER_MINUTE = 10;

const minutesOf = (text) => Number(text.slice(0, 2)) * 60 + Number(text.slice(3));

export function inWindow(window, date) {
  if (!window) return true;
  const now = date.getHours() * 60 + date.getMinutes();
  const after = window.after ? minutesOf(window.after) : null;
  const before = window.before ? minutesOf(window.before) : null;
  if (after !== null && before !== null) {
    return after <= before ? now >= after && now < before : now >= after || now < before;
  }
  if (after !== null) return now >= after;
  return before === null || now < before;
}

export function matches(trigger, state) {
  const value = state?.[trigger.key];
  if (value === undefined || value === null) return false;
  if (trigger.op === 'eq') return value === trigger.value;
  if (typeof value !== 'number') return false;
  return trigger.op === 'gt' ? value > trigger.value : value < trigger.value;
}

export class Scheduler {
  constructor({ clock = { now: () => Date.now() }, automations, home, run }) {
    this.clock = clock;
    this.automations = automations;
    this.home = home;
    this.run = run;
    this.last = clock.now();
    this.states = new Map();
    this.occurrences = new Map();
    this.fired = new Map();
    this.timer = null;
  }

  start(interval = 1000) {
    this.timer = setInterval(() => this.tick(), interval);
    this.timer.unref();
  }

  stop() {
    clearInterval(this.timer);
  }

  // Scheduled moments around `now` as [timestamp, key] pairs.
  candidates(trigger, now) {
    const out = [];
    const today = new Date(now);
    for (const shift of [-1, 0, 1]) {
      const day = new Date(today.getFullYear(), today.getMonth(), today.getDate() + shift, 12);
      const stamp = `${day.getFullYear()}-${day.getMonth() + 1}-${day.getDate()}`;
      if (trigger.type === 'time') {
        const weekday = day.getDay() || 7;
        if (!trigger.days.includes(weekday)) continue;
        const minutes = minutesOf(trigger.at);
        const at = new Date(day.getFullYear(), day.getMonth(), day.getDate(), Math.floor(minutes / 60), minutes % 60);
        out.push([at.getTime(), `${stamp} ${trigger.at}`]);
      } else {
        const { lat, lon } = this.home();
        const event = sunTimes(day, lat, lon)[trigger.event];
        if (event) out.push([event.getTime() + trigger.offset * 60000, `${stamp} ${trigger.event} ${trigger.offset}`]);
      }
    }
    return out;
  }

  tick() {
    const now = this.clock.now();
    // Never catch up on more than the grace period (sleep, clock jumps).
    const from = Math.max(Math.min(this.last, now), now - GRACE);
    this.last = now;
    for (const automation of this.automations()) {
      const { trigger } = automation;
      if (!automation.enabled || trigger.type === 'state') continue;
      for (const [at, key] of this.candidates(trigger, now)) {
        if (at <= from || at > now) continue;
        const occurrence = `${automation.id} ${key}`;
        if (this.occurrences.has(occurrence) || !inWindow(automation.window, new Date(at))) continue;
        this.occurrences.set(occurrence, at);
        this.fire(automation, now);
      }
    }
    for (const [key, at] of this.occurrences) if (at < now - 3 * 86400000) this.occurrences.delete(key);
  }

  observe(device) {
    if (!this.states.has(device.id)) this.states.set(device.id, { ...device.state });
  }

  forget(deviceId) {
    this.states.delete(deviceId);
  }

  onDevice(device) {
    const previous = this.states.get(device.id);
    const state = { ...device.state };
    // An unknown value is no transition: keep comparing with the last known one.
    for (const key in previous) state[key] ??= previous[key];
    this.states.set(device.id, state);
    if (!previous) return;
    const now = this.clock.now();
    for (const automation of this.automations()) {
      const { trigger } = automation;
      if (!automation.enabled || trigger.type !== 'state' || trigger.device !== device.id) continue;
      if (previous[trigger.key] == null || matches(trigger, previous) || !matches(trigger, device.state)) continue;
      if (inWindow(automation.window, new Date(now))) this.fire(automation, now);
    }
  }

  fire(automation, now) {
    const recent = (this.fired.get(automation.id) ?? []).filter((at) => Math.abs(now - at) < 60000);
    const sameMinute = automation.trigger.type !== 'state' && recent.some((at) => Math.floor(at / 60000) === Math.floor(now / 60000));
    if (sameMinute || recent.length >= MAX_PER_MINUTE || recent.some((at) => Math.abs(now - at) < COOLDOWN)) return;
    this.fired.set(automation.id, [...recent, now]);
    Promise.resolve(this.run(automation)).catch(() => {});
  }
}
