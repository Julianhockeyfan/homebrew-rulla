import { adapterError, invalid } from './errors.js';

export const TIMEOUT = 6000;

export const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

export const fold = (text) =>
  String(text).toLowerCase().replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss');

// Sentences for Alexa that would open a door. An Alexa routine with a harmless name cannot be recognised.
const OPENS = /aufschlie|aufsperr|entrieg|entsperr|unlock|(schlie|sperr).*\bauf\b(?! *\d)|(tuer|schloss).*(\bauf\b(?! *\d)|oeffne|aufmach)|(oeffne|aufmach|mach.* auf\b).*(tuer|schloss)|open.*(door|lock)/;

export const sceneUnlocks = (scene) =>
  scene.actions.some(({ patch }) => patch && 'locked' in patch && patch.locked !== true) || OPENS.test(fold(scene.say ?? ''));

export function normalizeUrl(input) {
  let url;
  try {
    url = new URL(String(input).trim());
  } catch {
    throw invalid('Die Adresse ist ungültig. Beispiel: http://192.168.1.20:8123');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw invalid('Nur http- und https-Adressen sind erlaubt.');
  if (url.username || url.password) throw invalid('Zugangsdaten gehören nicht in die Adresse.');
  return `${url.origin}${url.pathname}`.replace(/\/+$/, '');
}

// Errors never carry the URL or headers, because both may contain credentials.
export async function request(fetchImpl, url, { method = 'GET', headers = {}, body, timeout = TIMEOUT } = {}) {
  let status;
  let text;
  try {
    const response = await fetchImpl(url, {
      method,
      headers: body === undefined ? headers : { 'content-type': 'application/json', ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(timeout),
      redirect: 'error',
    });
    status = response.status;
    text = await response.text();
  } catch (error) {
    if (error?.name === 'TimeoutError') throw adapterError('Zeitüberschreitung: Das Gerät antwortet nicht.', 'timeout');
    throw adapterError('Das Gerät ist nicht erreichbar.', 'unreachable');
  }
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  return { status, data, ok: status >= 200 && status < 300 };
}
