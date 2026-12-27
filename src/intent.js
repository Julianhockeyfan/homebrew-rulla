import { describeActions } from './describe.js';
import { clamp, fold } from './util.js';

const EXAMPLE = 'Sag zum Beispiel „Licht im Wohnzimmer an“.';

const ROOM_ALIASES = {
  'living room': 'wohnzimmer', lounge: 'wohnzimmer', kitchen: 'kueche', bedroom: 'schlafzimmer', bathroom: 'bad',
  badezimmer: 'bad', hallway: 'flur', hall: 'flur', corridor: 'flur', office: 'arbeitszimmer', study: 'arbeitszimmer',
  buero: 'arbeitszimmer',
};

const DOMAINS = {
  light: /\b(licht|lichter|lichts|lampe|lampen|beleuchtung|helligkeit|light|lights|lamp|lamps)\b/g,
  climate: /\b(heizung|heizungen|thermostat|thermostate|temperatur|heating|heater|temperature)\b/g,
  cover: /\b(rol{2,3}(a|ae)den?|rollos?|jalousien?|blinds?|shutters?)\b/g,
  lock: /\b(tuer|tueren|haustuer|wohnungstuer|schloss|schloesser|door|doors)\b/g,
  switch: /\b(steckdose|steckdosen|schalter|socket|sockets|plug|plugs)\b/g,
};

const words = (text) => new Set(text.split(' '));
const ON = words('an anmachen anschalten einschalten anknipsen on');
const OFF = words('aus ausmachen ausschalten ausknipsen off');
const OPEN = words('hoch rauf auf open up oeffne oeffnen hochfahren aufmachen');
const CLOSE = words('runter herunter hinunter zu down close zumachen runterfahren schliess schliesse schliessen');
const LOCK = words('abschliessen abschliesse zuschliessen verriegel verriegle verriegeln lock ab');
const UNLOCK = words('aufschliessen aufschliesse entriegel entriegle entriegeln entsperr entsperre entsperren unlock');
const SCHLIESS = words('schliess schliesse schliessen sperr sperre sperren');
const WARMER = words('waermer warmer');
const COLDER = words('kaelter kuehler colder cooler');
const BRIGHTER = words('heller brighter');
const DARKER = words('dunkler darker');
const DIM = words('dimm dimme dimmen dim');
const FILLER = words(
  'bitte mal doch die das den dem der des im in am vom von mit mach mache machst machen schalte schalt schalten ' +
    'stell stelle stellen setz setze dreh drehe drehen fahr fahre fahren du kannst koenntest wuerdest mir uns jetzt ' +
    'sofort gerade prozent % grad celsius um etwas bisschen eine einen ein ganz komplett voll halb half hey rulla ' +
    'einmal zimmer alle alles saemtliche please turn switch the a my of set can could would you degrees percent bit ' +
    'little all everything to es it make put sperr sperre sperren',
);
const NEGATION = /\b(nicht|nichts|kein|keine|keinen|keinem|nie|niemals|not|never|dont|without|ohne|ausser|except|stop|stopp)\b/;
const QUESTION = /^(wie|welche|welcher|welches|ist|sind|brennt|brennen|laeuft|laufen|wo|what|which|is|are|how)\b/;
const POLITE = /^(kannst|koenntest|wuerdest|can|could|would)\b/;

const normalize = (text) =>
  fold(text)
    .replace(/(\d),(\d)/g, '$1.$2')
    .replace(/['’´`]/g, '')
    .replace(/°c?/g, ' grad ')
    .replace(/%/g, ' % ')
    .replace(/(?<!\d)\.|\.(?!\d)|[^a-z0-9.% ]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const wordPattern = (text) => new RegExp(`(?<![a-z0-9])${escape(text)}(?![a-z0-9])`, 'g');
const unsure = (reply = `Das habe ich nicht verstanden. ${EXAMPLE}`) => ({ ok: false, reply, actions: [] });

function matchScene(text, scenes) {
  const explicit = /\b(szene|scene)\b/.test(text);
  const core = text
    .replace(/^(fuehr|fuehre) (.*) aus$/, '$2')
    .replace(/\b(starte|start|aktiviere|aktivier|activate|run|szene|scene|bitte|mal|die|den|das|the|mach|mache)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!explicit && core === 'alles aus') return null;
  return scenes.find((scene) => normalize(scene.name) === core) ?? null;
}

// Pulls known device names, rooms and domain words out of the text.
function extract(text, devices) {
  let rest = ` ${text.replace(/\bfront door\b/g, 'haustuer')} `;
  const roomNames = [...new Set(devices.map((device) => device.room).filter(Boolean))];
  const rooms = new Map(roomNames.map((room) => [normalize(room), room]));
  const generic = new RegExp(`^(${Object.values(DOMAINS).map((r) => r.source).join('|')})$`);
  const names = new Map();
  for (const device of devices) {
    const name = normalize(device.name);
    // "Haustür" is both a generic word and a proper device name; lock names stay specific.
    if (!name || rooms.has(name) || (generic.test(name) && name !== 'haustuer')) continue;
    if (!names.has(name)) names.set(name, []);
    names.get(name).push(device);
  }
  const named = [];
  for (const [name, list] of [...names].sort((a, b) => b[0].length - a[0].length)) {
    const pattern = wordPattern(name);
    if (pattern.test(rest)) {
      named.push(...list);
      rest = rest.replace(pattern, ' ');
    }
  }
  for (const [alias, room] of Object.entries(ROOM_ALIASES)) {
    if (rooms.has(room) && !rooms.has(alias)) rest = rest.replace(wordPattern(alias), room);
  }
  const found = new Set();
  for (const room of [...rooms.keys()].sort((a, b) => b.length - a.length)) {
    rest = rest.replace(
      new RegExp(`\\b${escape(room)}(?=(licht|lichter|lampe|lampen|heizung|rol+a|rol+ae|rollo|jalousie))`, 'g'),
      `${room} `,
    );
    const pattern = wordPattern(room);
    if (pattern.test(rest)) {
      found.add(rooms.get(room));
      rest = rest.replace(pattern, ' ');
    }
  }
  const domains = new Set();
  for (const [domain, pattern] of Object.entries(DOMAINS)) {
    pattern.lastIndex = 0;
    if (pattern.test(rest)) {
      domains.add(domain);
      rest = rest.replace(pattern, ' ');
    }
  }
  return { rest: rest.replace(/\s+/g, ' ').trim(), rooms: found, domains, named };
}

const isAction = (token) =>
  [ON, OFF, OPEN, CLOSE, LOCK, UNLOCK, WARMER, COLDER, BRIGHTER, DARKER, DIM].some((set) => set.has(token)) ||
  /^(\d+(\.\d+)?|halb|half|ein)$/.test(token);

function analyse(rest) {
  const tokens = rest ? rest.split(' ') : [];
  const verbs = {
    on: false, off: false, open: false, close: false, lock: false, unlock: false,
    warmer: false, colder: false, brighter: false, darker: false, dim: false,
  };
  const numbers = [];
  const unknown = [];
  const hasNumber = tokens.some((token) => /^\d/.test(token));
  tokens.forEach((token, i) => {
    if (/^\d+(\.\d+)?$/.test(token)) numbers.push(Number(token));
    else if (token === 'ein' && tokens.slice(i + 1).every((next) => ['bitte', 'mal', 'jetzt', 'schalten'].includes(next))) verbs.on = true;
    else if (ON.has(token)) verbs.on = true;
    else if (OFF.has(token)) verbs.off = true;
    else if (WARMER.has(token)) verbs.warmer = true;
    else if (COLDER.has(token)) verbs.colder = true;
    else if (BRIGHTER.has(token)) verbs.brighter = true;
    else if (DARKER.has(token)) verbs.darker = true;
    else if (DIM.has(token)) verbs.dim = true;
    else if (UNLOCK.has(token)) verbs.unlock = true;
    else if (LOCK.has(token)) verbs.lock = true;
    else if ((token === 'auf' || token === 'zu' || token === 'to') && hasNumber) return;
    else if (OPEN.has(token)) verbs.open = true;
    else if (CLOSE.has(token)) verbs.close = true;
    else if (!FILLER.has(token)) unknown.push(token);
  });
  const has = (set) => tokens.some((token) => set.has(token));
  return {
    tokens, verbs, numbers, unknown,
    schliess: has(SCHLIESS),
    half: tokens.includes('halb') || tokens.includes('half'),
    all: tokens.some((token) => ['alle', 'alles', 'all', 'everything', 'saemtliche'].includes(token)),
    percent: tokens.includes('%') || tokens.includes('prozent') || tokens.includes('percent'),
    degrees: tokens.includes('grad') || tokens.includes('degrees') || tokens.includes('celsius'),
    delta: tokens.includes('um'),
  };
}

function patchFor(device, a) {
  const v = a.verbs;
  const number = a.numbers[0];
  const state = device.state;
  if (device.type === 'lock') {
    if (a.numbers.length || v.on || v.off) return null;
    if (v.unlock || (a.schliess && v.open)) return v.lock || v.close && !a.schliess ? null : { locked: false };
    if (v.open) return null;
    return v.lock || v.close ? { locked: true } : null;
  }
  if (v.lock && !(device.type === 'cover')) return null;
  if (v.unlock || (v.on && v.off) || (v.open && v.close)) return null;
  if (device.type === 'switch') {
    if (a.numbers.length || v.open || v.close || v.dim) return null;
    return v.on ? { on: true } : v.off ? { on: false } : null;
  }
  if (device.type === 'cover') {
    if (v.lock || v.on || v.off) return null;
    if (number !== undefined) {
      if (number > 100 || a.degrees || a.delta || v.close) return null;
      return { position: Math.round(number) };
    }
    if (a.half) return { position: 50 };
    return v.open ? { position: 100 } : v.close ? { position: 0 } : null;
  }
  if (device.type === 'climate') {
    if (a.percent) return null;
    const up = v.warmer || (v.open && number === undefined);
    const down = v.colder || (v.close && number === undefined);
    if (up || down) {
      if (up && down) return null;
      const step = number ?? 1;
      if (step > 10 || typeof state.target !== 'number') return null;
      return { target: clamp(state.target + (up ? step : -step), 5, 30) };
    }
    if (number !== undefined) return number >= 5 && number <= 30 && !v.off ? { target: number } : null;
    return v.off ? { mode: 'off' } : v.on ? { mode: 'heat' } : null;
  }
  if (device.type === 'light') {
    if (a.degrees || v.close && !v.darker) return null;
    if (v.open && number === undefined) return null;
    if (v.off) return number === undefined ? { on: false } : null;
    const dims = device.caps.includes('brightness');
    const tunes = device.caps.includes('temp');
    if (v.warmer || v.colder) {
      if (!tunes || number !== undefined) return null;
      return { temp: clamp((state.temp ?? 3000) + (v.warmer ? -500 : 500), 2200, 6500) };
    }
    const relative = v.brighter || v.darker || (v.dim && (number === undefined || a.delta));
    if (relative) {
      if (!dims) return null;
      const step = number ?? 20;
      return { brightness: clamp((state.brightness ?? 50) + (v.brighter ? step : -step), 1, 100) };
    }
    if (number !== undefined || a.half) {
      const value = number ?? 50;
      if (value > 100 || a.delta) return null;
      if (value === 0) return { on: false };
      return dims ? { brightness: Math.round(value) } : { on: true };
    }
    return v.on ? { on: true } : null;
  }
  return null;
}

function targetsFor(found, a) {
  const domains = new Set(found.domains);
  const v = a.verbs;
  const inRooms = (device) => !found.rooms.size || found.rooms.has(device.room);
  if (found.named.length) {
    const named = found.named.filter(inRooms);
    const types = new Set(named.map((device) => device.type));
    const extra = found.devices.filter((device) => domains.has(device.type) && !types.has(device.type) && inRooms(device));
    return [...named, ...extra];
  }
  if (!domains.size) {
    if (a.degrees) domains.add('climate');
    else if (v.lock || v.unlock) domains.add('lock');
    else if (v.warmer || v.colder) domains.add('climate');
    else if (a.all && (v.on || v.off)) ['light', 'switch'].forEach((d) => domains.add(d));
    else if (found.rooms.size && (v.on || v.off || v.dim || v.brighter || v.darker || a.percent)) domains.add('light');
    else if (v.brighter || v.darker) domains.add('light');
  }
  return found.devices.filter((device) => domains.has(device.type) && inRooms(device));
}

function parseClause(text, devices, previous) {
  const found = { ...extract(text, devices), devices };
  if (!found.domains.size && !found.named.length && previous) found.domains = previous.domains;
  const a = analyse(found.rest);
  if (a.unknown.length || a.numbers.length > 1) return unsure();
  const targets = targetsFor(found, a);
  if (!targets.length) {
    const room = [...found.rooms][0];
    return unsure(room ? `Dafür finde ich in ${room} kein passendes Gerät. ${EXAMPLE}` : undefined);
  }
  const unlocking = a.verbs.unlock || (a.schliess && a.verbs.open);
  if (unlocking && targets.some((device) => device.type === 'lock') && (a.all || targets.length !== 1)) {
    return unsure('Zum Aufschließen nenne bitte genau ein Schloss, zum Beispiel „Schließ die Haustür auf“.');
  }
  const actions = [];
  for (const device of targets) {
    const patch = patchFor(device, a);
    if (patch) actions.push({ id: device.id, patch });
    else if (device.type === 'lock') {
      return unsure('Zum Aufschließen sag ausdrücklich „Schließ die Haustür auf“.');
    } else if (found.named.length) return unsure();
  }
  return actions.length ? { ok: true, actions, found } : unsure();
}

const list = (items) => (items.length > 1 ? `${items.slice(0, -1).join(', ')} und ${items.at(-1)}` : items[0] ?? '');
const where = (device) => (device.room && !fold(device.name).includes(fold(device.room)) ? ` (${device.room})` : '');
const decimal = (value) => String(value).replace('.', ',');
const answer = (reply) => ({ ok: true, reply, actions: [] });

function stateOf(device) {
  const s = device.state;
  if (!device.online) return 'nicht erreichbar';
  if (device.type === 'lock') return s.locked == null ? 'in unbekanntem Zustand' : s.locked ? 'abgeschlossen' : 'nicht abgeschlossen';
  if (device.type === 'cover') return s.position === 0 ? 'geschlossen' : s.position === 100 ? 'offen' : `zu ${s.position} % offen`;
  if (device.type === 'climate') return `${decimal(s.current)} °C (Ziel ${decimal(s.target)} °C${s.mode === 'off' ? ', aus' : ''})`;
  if (device.type === 'sensor') {
    if (s.kind === 'motion') return s.value ? 'Bewegung' : 'keine Bewegung';
    if (s.kind === 'contact') return s.value ? 'offen' : 'geschlossen';
    return `${decimal(s.value)} ${s.unit}`;
  }
  return s.on ? `an${typeof s.brightness === 'number' ? ` (${s.brightness} %)` : ''}` : 'aus';
}

function query(text, devices) {
  const found = extract(text, devices);
  const tokens = found.rest.split(' ');
  const unknownRoom = found.rest.match(/\b(?:im|in der|in dem|in the) ([a-z]+)/);
  if (!found.rooms.size && unknownRoom && !FILLER.has(unknownRoom[1])) return unsure('Diesen Raum kenne ich nicht.');
  const inRooms = (device) => !found.rooms.size || found.rooms.has(device.room);
  const report = (items) => answer(`${items.map((d) => `${d.name}${where(d)}: ${stateOf(d)}`).join('; ')}.`);
  const humidity = /feucht|humidity/.test(text);
  if (humidity || /\b(warm|kalt|cold|temperatur|temperature|grad)\b/.test(text)) {
    const kind = humidity ? 'humidity' : 'temperature';
    const items = devices.filter(
      (d) => inRooms(d) && ((d.type === 'sensor' && d.state.kind === kind) || (!humidity && d.type === 'climate')),
    );
    return items.length ? report(items) : unsure('Dafür habe ich dort keinen Sensor.');
  }
  if (found.named.length) return report(found.named.filter(inRooms));
  const domain = [...found.domains][0] ?? (tokens.includes('abgeschlossen') || tokens.includes('locked') ? 'lock' : null);
  if (!domain) return unsure('Das weiß ich nicht. Frag zum Beispiel „Welche Lichter sind an?“.');
  const items = devices.filter((d) => d.type === domain && inRooms(d));
  if (!items.length) return unsure('Dafür finde ich kein Gerät.');
  if (domain === 'light' || domain === 'switch') {
    const off = tokens.includes('aus') || tokens.includes('off');
    const hits = items.filter((d) => d.online && d.state.on !== off);
    if (!hits.length) return answer(off ? 'Keines ist aus.' : 'Alles ist aus.');
    const names = hits.map((d) => `${d.name}${where(d)}`);
    return answer(`${list(names)} ${names.length > 1 ? 'sind' : 'ist'} ${off ? 'aus' : 'an'}.`);
  }
  return report(items);
}

export function parseIntent(input, { devices, scenes = [] }) {
  const text = normalize(input);
  if (!text) return unsure();
  const polite = POLITE.test(text);
  if (!polite && (QUESTION.test(text) || /\?\s*$/.test(input))) return query(text, devices);

  const command = polite ? text.replace(/^\S+ (du |you )?/, '') : text;
  const scene = matchScene(command, scenes);
  if (scene) {
    const unlocks = scene.actions.some((action) => action.patch.locked === false);
    if (unlocks) return unsure(`„${scene.name}“ schließt eine Tür auf. Bitte starte die Szene direkt in der App.`);
    return { ok: true, scene: scene.id, actions: scene.actions, reply: `Szene „${scene.name}“ gestartet.` };
  }
  if (NEGATION.test(command)) return unsure(`Alles klar, ich ändere nichts. ${EXAMPLE}`);

  const clauses = String(input)
    .split(/,(?!\d)|\b(?:und|and|sowie|dann|then)\b/i)
    .map(normalize)
    .filter(Boolean)
    .map((clause) => (polite ? clause.replace(/^(kannst|koenntest|wuerdest|can|could|would) (du |you )?/, '') : clause));
  const separate = clauses.length > 1 && clauses.every((clause) => extract(clause, devices).rest.split(' ').some(isAction));
  const actions = [];
  let previous;
  for (const clause of separate ? clauses : [command.replace(/\b(und|and|sowie)\b/g, ' ')]) {
    const result = parseClause(clause, devices, previous);
    if (!result.ok) return result;
    previous = result.found;
    actions.push(...result.actions);
  }
  return { ok: true, actions, reply: describeActions(actions, devices) };
}
