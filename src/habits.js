import { createHash } from 'node:crypto';

const DAY = 86400000;
const WINDOW = 30;
const LOOKBACK = 14 * DAY;
const MAX_EVENTS = 500;

const minuteOfDay = (at) => {
  const date = new Date(at);
  return date.getHours() * 60 + date.getMinutes();
};
const dayKey = (at) => new Date(at).toDateString();
const clockText = (minutes) =>
  `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;

export const suggestionId = (device, on) => createHash('sha1').update(`${device}|${on}`).digest('hex').slice(0, 12);

export function recordHabit(habits, { id, patch, origin, at }, demo = false) {
  if ((origin !== 'user' && origin !== 'command') || typeof patch.on !== 'boolean') return false;
  habits.events = habits.events.filter((event) => at - event.at < LOOKBACK).slice(-(MAX_EVENTS - 1));
  habits.events.push({ device: id, on: patch.on, at, ...(demo && { demo: true }) });
  return true;
}

export function seedHabits(habits, now) {
  habits.events = habits.events.filter((event) => !event.demo);
  for (let days = 1; days <= 3; days++) {
    const date = new Date(now - days * DAY);
    date.setHours(22, 30 + days, 0, 0);
    habits.events.push({ device: 'demo:flur-licht', on: false, at: date.getTime(), demo: true });
  }
}

function covered(automations, scenes, device, on, minutes) {
  return automations.some((automation) => {
    if (automation.trigger.type !== 'time') return false;
    const at = Number(automation.trigger.at.slice(0, 2)) * 60 + Number(automation.trigger.at.slice(3));
    const distance = Math.abs(at - minutes);
    if (Math.min(distance, 1440 - distance) > WINDOW) return false;
    return automation.actions.some((action) => {
      const list = action.type === 'scene' ? scenes.find((scene) => scene.id === action.id)?.actions ?? [] : [action];
      return list.some((entry) => entry.id === device && entry.patch.on === on);
    });
  });
}

export function suggest({ habits, devices, automations, scenes, now }) {
  const groups = new Map();
  for (const event of habits.events) {
    if (now - event.at >= LOOKBACK || event.at > now) continue;
    const key = `${event.device}|${event.on}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(event);
  }
  const out = [];
  for (const events of groups.values()) {
    const { device: deviceId, on } = events[0];
    const device = devices.find((entry) => entry.id === deviceId);
    const id = suggestionId(deviceId, on);
    if (!device || habits.dismissed.includes(id)) continue;
    let best = null;
    for (const start of events) {
      const from = minuteOfDay(start.at);
      const inside = events
        .map((event) => ({ event, offset: (minuteOfDay(event.at) - from + 1440) % 1440 }))
        .filter((entry) => entry.offset <= WINDOW);
      const days = new Set(inside.map((entry) => dayKey(entry.event.at))).size;
      if (days >= 3 && (!best || days > best.days)) {
        const offsets = inside.map((entry) => entry.offset).sort((a, b) => a - b);
        best = { days, minutes: (Math.round((from + offsets[Math.floor(offsets.length / 2)]) / 5) * 5) % 1440 };
      }
    }
    if (!best || covered(automations, scenes, deviceId, on, best.minutes)) continue;
    const at = clockText(best.minutes);
    const verb = on ? 'einschalten' : 'ausschalten';
    out.push({
      id,
      title: `${device.name} um ${at} Uhr ${verb}?`,
      reason: `Du hast „${device.name}“ an ${best.days} Tagen in den letzten zwei Wochen gegen ${at} Uhr ${on ? 'eingeschaltet' : 'ausgeschaltet'}.`,
      automation: {
        name: `${device.name} ${on ? 'an' : 'aus'} um ${at}`,
        enabled: true,
        trigger: { type: 'time', at, days: [1, 2, 3, 4, 5, 6, 7] },
        actions: [{ type: 'device', id: deviceId, patch: { on } }],
      },
    });
  }
  return out;
}
