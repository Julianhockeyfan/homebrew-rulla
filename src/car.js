import { randomBytes } from 'node:crypto';
import { AppError, notFound } from './errors.js';
import { readServerSettings, updateServerSettings } from './settings.js';

// The car has a key of its own. It reaches only the routes below and never unlocks a door:
// the key lies in the car and crosses the home network without TLS.
const MAX_DEVICES = 200;
const WAIT_MS = 1000;
const LATE_MS = 60_000;
const late = new WeakMap(); // hub -> { at, text }: what went wrong after the car had its answer

export const carKey = async (dir) => (await readServerSettings(dir)).carKey ?? null;

export async function ensureCarKey(dir) {
  const { carKey: key } = await updateServerSettings(dir, (settings) => {
    settings.carKey ||= randomBytes(24).toString('base64url');
  });
  return key;
}

export const dropCarKey = (dir) => updateServerSettings(dir, (settings) => delete settings.carKey);

const unlocks = (patch) => patch !== null && typeof patch === 'object' && 'locked' in patch && patch.locked !== true;
const allowedScene = (scene) => !scene.actions.some((action) => unlocks(action.patch));
const refused = () => new AppError(403, 'car_unlock', 'Aufschließen geht nicht vom Auto aus.');

export function carState(hub) {
  const order = (device) => (device.type === 'sensor' ? 1 : 0);
  const devices = hub.devices()
    .sort((a, b) => order(a) - order(b))
    .slice(0, MAX_DEVICES)
    .sort((a, b) => (a.room || '~').localeCompare(b.room || '~', 'de') || order(a) - order(b))
    .map(({ id, name, room, type, caps, state, online, pending }) => ({
      id, name, room, type, state, online,
      dim: type === 'light' && Boolean(caps?.includes('brightness')),
      waiting: Boolean(pending),
    }));
  const failure = late.get(hub);
  return {
    late: failure && Date.now() - failure.at < LATE_MS ? failure : null,
    home: hub.data.home.name,
    demo: Boolean(hub.demoAdapter),
    devices,
    scenes: hub.data.scenes.filter(allowedScene).map(({ id, name, icon }) => ({ id, name, icon })),
  };
}

function addLate(hub, name, message) {
  const before = late.get(hub);
  const at = Math.max(Date.now(), (before?.at ?? 0) + 1);
  const text = `${name}: ${message}`;
  late.set(hub, { at, text: before && at - before.at < 4000 ? `${before.text}\n${text}`.slice(-400) : text });
}

const sceneError = (result) =>
  result.ok ? null : new AppError(502, 'scene', result.failed.length === 1 ? 'Ein Gerät hat nicht reagiert.' : `${result.failed.length} Geräte haben nicht reagiert.`);

// A slow lock or cover must not keep the car waiting: a later poll tells if it went wrong.
async function settle(hub, name, work) {
  let timer;
  let answered = false;
  work.catch((error) => {
    if (answered) addLate(hub, name, error instanceof AppError ? error.message : 'Das hat nicht geklappt.');
  });
  try {
    return await Promise.race([work, new Promise((resolve) => (timer = setTimeout(resolve, WAIT_MS)))]);
  } finally {
    answered = true;
    clearTimeout(timer);
  }
}

export async function carSet(hub, id, patch) {
  if (unlocks(patch)) throw refused();
  await settle(hub, hub.device(id)?.name, hub.set(id, patch, 'user'));
  return carState(hub);
}

export async function carScene(hub, id) {
  const scene = hub.findScene(id);
  if (!scene) throw notFound('Szene nicht gefunden.');
  if (!allowedScene(scene)) throw refused();
  await settle(hub, scene.name, hub.runScene(id).then((result) => {
    const error = sceneError(result);
    if (error) throw error;
  }));
  return carState(hub);
}
