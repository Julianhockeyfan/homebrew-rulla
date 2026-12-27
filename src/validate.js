import { invalid } from './errors.js';

export const ICONS = ['sun', 'moon', 'film', 'door', 'cup', 'spark'];
export const SOURCE_TYPES = ['homeassistant', 'homebridge', 'hue', 'shelly'];

export const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

function object(value, label, allowed) {
  if (!isObject(value)) throw invalid(`${label} muss ein Objekt sein.`);
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) throw invalid(`${label}: unbekanntes Feld „${key.slice(0, 40)}“.`);
  }
  return value;
}

function bool(value, label) {
  if (typeof value !== 'boolean') throw invalid(`${label} muss true oder false sein.`);
  return value;
}

function number(value, label, min, max) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
    throw invalid(`${label} muss eine Zahl zwischen ${min} und ${max} sein.`);
  }
  return value;
}

export function string(value, label, max = 60, min = 1) {
  if (typeof value !== 'string') throw invalid(`${label} muss ein Text sein.`);
  const trimmed = value.trim();
  if (trimmed.length < min || trimmed.length > max) throw invalid(`${label} muss ${min} bis ${max} Zeichen lang sein.`);
  return trimmed;
}

function list(value, label, max) {
  if (!Array.isArray(value) || value.length < 1 || value.length > max) {
    throw invalid(`${label} braucht 1 bis ${max} Einträge.`);
  }
  return value;
}

const PATCH_KEYS = {
  light: ['on', 'brightness', 'temp'],
  switch: ['on'],
  climate: ['target', 'mode'],
  cover: ['position'],
  lock: ['locked'],
  sensor: [],
};

export function validatePatch(device, patch) {
  const keys = PATCH_KEYS[device.type] ?? [];
  if (!keys.length) throw invalid('Dieses Gerät lässt sich nicht schalten.');
  object(patch, 'Änderung', keys);
  if (!Object.keys(patch).length) throw invalid('Die Änderung ist leer.');
  const out = {};
  for (const [key, value] of Object.entries(patch)) {
    if ((key === 'brightness' || key === 'temp') && !device.caps.includes(key)) {
      throw invalid(`Dieses Licht unterstützt „${key}“ nicht.`);
    }
    if (key === 'on' || key === 'locked') out[key] = bool(value, key);
    else if (key === 'brightness') out[key] = Math.round(number(value, 'Helligkeit', 0, 100));
    else if (key === 'temp') out[key] = Math.round(number(value, 'Farbtemperatur', 2200, 6500));
    else if (key === 'target') out[key] = Math.round(number(value, 'Zieltemperatur', 5, 30) * 2) / 2;
    else if (key === 'position') out[key] = Math.round(number(value, 'Position', 0, 100));
    else if (key === 'mode') {
      if (value !== 'heat' && value !== 'off') throw invalid('mode muss „heat“ oder „off“ sein.');
      out[key] = value;
    }
  }
  return out;
}

function deviceAction(action, findDevice) {
  const id = string(action.id, 'Geräte-ID', 300);
  const device = findDevice(id);
  if (!device) throw invalid('Eine Aktion verweist auf ein unbekanntes Gerät.');
  return { id, patch: validatePatch(device, action.patch) };
}

// `say` is a sentence for Alexa, `echo` the device that hears it. A scene has actions, a sentence or both.
export function validateScene(body, { findDevice, findEcho }) {
  object(body, 'Szene', ['name', 'icon', 'actions', 'say', 'echo']);
  if (!ICONS.includes(body.icon)) throw invalid(`icon muss eines von ${ICONS.join(', ')} sein.`);
  const out = { name: string(body.name, 'Name'), icon: body.icon, actions: [] };
  if (body.say !== undefined) {
    out.say = string(body.say, 'Der Satz für Alexa', 200);
    if (body.echo !== undefined) {
      if (!findEcho(body.echo)) throw invalid('Dieser Echo gehört nicht zu deinem Konto.');
      out.echo = body.echo;
    }
  }
  if (out.say === undefined || body.actions !== undefined) {
    out.actions = list(body.actions, 'Aktionen', 100).map((action) =>
      deviceAction(object(action, 'Aktion', ['id', 'patch']), findDevice),
    );
  }
  return out;
}

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

function time(value, label) {
  if (typeof value !== 'string' || !TIME.test(value)) throw invalid(`${label} muss eine Uhrzeit wie 07:00 sein.`);
  return value;
}

const STATE_KEYS = {
  light: ['on', 'brightness', 'temp'],
  switch: ['on', 'power'],
  climate: ['target', 'current', 'mode'],
  cover: ['position'],
  lock: ['locked'],
  sensor: ['value'],
};

function trigger(value, findDevice) {
  if (!isObject(value)) throw invalid('Der Auslöser fehlt.');
  if (value.type === 'time') {
    object(value, 'Auslöser', ['type', 'at', 'days']);
    const days = list(value.days, 'days', 7);
    if (days.some((day) => !Number.isInteger(day) || day < 1 || day > 7)) throw invalid('days enthält nur 1 bis 7.');
    return { type: 'time', at: time(value.at, 'at'), days: [...new Set(days)].sort() };
  }
  if (value.type === 'sun') {
    object(value, 'Auslöser', ['type', 'event', 'offset']);
    if (value.event !== 'sunrise' && value.event !== 'sunset') throw invalid('event muss sunrise oder sunset sein.');
    return { type: 'sun', event: value.event, offset: Math.round(number(value.offset ?? 0, 'offset', -720, 720)) };
  }
  if (value.type === 'state') {
    object(value, 'Auslöser', ['type', 'device', 'key', 'op', 'value']);
    const device = findDevice(string(value.device, 'Gerät', 300));
    if (!device) throw invalid('Der Auslöser verweist auf ein unbekanntes Gerät.');
    if (!STATE_KEYS[device.type]?.includes(value.key)) throw invalid('Diesen Zustand hat das Gerät nicht.');
    if (!['eq', 'gt', 'lt'].includes(value.op)) throw invalid('op muss eq, gt oder lt sein.');
    const kind = typeof value.value;
    const numeric = kind === 'number' && Number.isFinite(value.value);
    if (value.op !== 'eq' && !numeric) throw invalid('Für gt und lt wird eine Zahl benötigt.');
    if (!numeric && kind !== 'boolean' && !(kind === 'string' && value.value.length <= 60)) {
      throw invalid('Der Vergleichswert ist ungültig.');
    }
    return { type: 'state', device: device.id, key: value.key, op: value.op, value: value.value };
  }
  throw invalid('Unbekannter Auslöser.');
}

function actions(value, { findDevice, findScene }) {
  return list(value, 'Aktionen', 50).map((action) => {
    if (action?.type === 'scene') {
      object(action, 'Aktion', ['type', 'id']);
      if (!findScene(action.id)) throw invalid('Eine Aktion verweist auf eine unbekannte Szene.');
      return { type: 'scene', id: action.id };
    }
    object(action, 'Aktion', ['type', 'id', 'patch']);
    if (action.type !== 'device') throw invalid('Aktionen sind vom Typ device oder scene.');
    return { type: 'device', ...deviceAction(action, findDevice) };
  });
}

function timeWindow(value) {
  if (value === undefined || value === null) return null;
  object(value, 'Zeitfenster', ['after', 'before']);
  const out = {};
  for (const key of ['after', 'before']) {
    if (value[key] !== undefined && value[key] !== '') out[key] = time(value[key], key);
  }
  return Object.keys(out).length ? out : null;
}

export function validateAutomation(body, lookups) {
  object(body, 'Automation', ['id', 'name', 'enabled', 'trigger', 'window', 'actions', 'lastRun']);
  const out = {
    name: string(body.name, 'Name'),
    enabled: body.enabled === undefined ? true : bool(body.enabled, 'enabled'),
    trigger: trigger(body.trigger, lookups.findDevice),
    actions: actions(body.actions, lookups),
  };
  const window = timeWindow(body.window);
  if (window) out.window = window;
  return out;
}

export function validateSettings(body) {
  object(body, 'Einstellungen', ['homeName', 'lat', 'lon', 'demo']);
  const out = {};
  if (body.homeName !== undefined) out.homeName = string(body.homeName, 'homeName');
  if (body.lat !== undefined) out.lat = number(body.lat, 'lat', -90, 90);
  if (body.lon !== undefined) out.lon = number(body.lon, 'lon', -180, 180);
  if (body.demo !== undefined) out.demo = bool(body.demo, 'demo');
  return out;
}

export function validateOverride(body) {
  object(body, 'Gerät', ['name', 'room']);
  const out = {};
  if (body.name !== undefined) out.name = string(body.name, 'Name');
  if (body.room !== undefined) out.room = string(body.room, 'Raum', 60, 0);
  if (!Object.keys(out).length) throw invalid('Name oder Raum fehlt.');
  return out;
}

export const validateLogin = (body) => string(object(body, 'Anmeldung', ['address']).address, 'Adresse', 8000);

export function validateSource(body, pairing = false) {
  if (pairing) {
    object(body, 'Quelle', ['url', 'type']);
    return { type: 'hue', url: string(body.url, 'Adresse', 500) };
  }
  object(body, 'Quelle', ['type', 'url', 'token', 'username', 'password']);
  if (!SOURCE_TYPES.includes(body.type)) throw invalid('Unbekannter Quellentyp.');
  const out = { type: body.type, url: string(body.url, 'Adresse', 500) };
  if (body.type === 'homeassistant' || body.type === 'hue') out.token = string(body.token, 'Token', 4096);
  if (body.type === 'homebridge') {
    out.username = string(body.username, 'Benutzername', 200);
    if (typeof body.password !== 'string' || !body.password || body.password.length > 1000) {
      throw invalid('Passwort fehlt.');
    }
    out.password = body.password;
  }
  return out;
}

// Only the fields that are sent get validated, so toggling works while a device is offline.
export function validateAutomationUpdate(existing, body, lookups) {
  object(body, 'Automation', ['id', 'name', 'enabled', 'trigger', 'window', 'actions', 'lastRun']);
  const { demo, ...out } = existing;
  if (body.name !== undefined) out.name = string(body.name, 'Name');
  if (body.enabled !== undefined) out.enabled = bool(body.enabled, 'enabled');
  if (body.trigger !== undefined) out.trigger = trigger(body.trigger, lookups.findDevice);
  if (body.actions !== undefined) out.actions = actions(body.actions, lookups);
  if (body.window !== undefined) {
    const window = timeWindow(body.window);
    if (window) out.window = window;
    else delete out.window;
  }
  return out;
}
