const $ = (s, r = document) => r.querySelector(s);
const SVG = 'http://www.w3.org/2000/svg';
const DAYS = ['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So'];
const nf = new Intl.NumberFormat('de-DE', { maximumFractionDigits: 1 });
let S = null;
let shape = '';
const units = new Map();

// All dynamic text goes through text nodes, never through markup.
function add(el, kids) {
  for (const k of kids.flat(9)) if (k != null && k !== false) el.append(k.nodeType ? k : String(k));
  return el;
}
function props(el, p) {
  for (const [k, v] of Object.entries(p || {})) {
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (v === true) el.setAttribute(k, '');
    else if (v !== false && v != null) el.setAttribute(k, v);
  }
  return el;
}
const h = (t, p, ...k) => add(props(document.createElement(t), p), k);
const s = (t, p, ...k) => add(props(document.createElementNS(SVG, t), p), k);

async function api(method, path, body) {
  let r;
  try {
    r = await fetch('/api' + path, { method, headers: body ? { 'content-type': 'application/json' } : {}, body: body && JSON.stringify(body) });
  } catch { throw new Error('Rulla ist gerade nicht erreichbar.'); }
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(d.error?.message || `Fehler ${r.status}`), { code: d.error?.code });
  return d;
}
let toastTimer;
function toast(text) {
  const t = $('#toast');
  t.textContent = text; t.classList.add('on');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('on'), 5000);
}
const attempt = async (fn) => { try { return await fn(); } catch (e) { toast(e.message); } };
const enc = encodeURIComponent;
const dev = (id) => S.devices.find((d) => d.id === id);

/* Device control: optimistic, at most one request in flight per device, last value wins */
const queue = new Map();
function setDevice(id, patch) {
  const d = dev(id);
  if (!d) return;
  let q = queue.get(id);
  if (!q) queue.set(id, q = { busy: false, next: null, before: { ...d, state: { ...d.state } } });
  // Locks and covers take time and can jam, so their picture only follows what the device reports.
  if (d.type === 'lock' || d.type === 'cover') d.pending = patch; else Object.assign(d.state, patch);
  q.next = { ...q.next, ...patch };
  paint(d);
  if (!q.busy) flush(id, q);
}
async function flush(id, q) {
  q.busy = true;
  while (q.next) {
    const patch = q.next; q.next = null;
    try {
      const { device } = await api('POST', `/devices/${enc(id)}/set`, patch);
      q.before = { ...device, state: { ...device.state } };
      if (!q.next) merge(device);
    } catch (e) {
      const d = dev(id);
      q.next = null;
      if (d) merge(q.before);
      toast(`${d?.name || 'Gerät'}: ${e.message}`);
    }
  }
  queue.delete(id);
}
function merge(device) {
  const i = S.devices.findIndex((d) => d.id === device.id);
  if (i < 0) return;
  S.devices[i] = device;
  paint(device);
}
function paint(d) { units.get(d.id)?.(d); header(); roomHeads(); }

/* Device pictures */
let uid = 0;
function lampColor(t) {
  if (!t) return '#FFD23F';
  return `color-mix(in srgb, #EAF4FF ${Math.round(Math.min(1, Math.max(0, (t - 2200) / 4300)) * 100)}%, #FFC21F)`;
}
const level = (d) => d.state.on ? (d.caps.includes('brightness') ? d.state.brightness ?? 100 : 100) : 0;

function light(d) {
  const id = d.id, clip = 'c' + ++uid, dim = d.caps.includes('brightness');
  const body = 'M14 22H98Q106 22 106 30V92Q106 100 98 100H22Q12 100 11 90L6 32Q5 22 14 22Z';
  const glow = s('rect', { class: 'glow', x: 4, y: 18, width: 104, height: 88 });
  const art = h('button', { class: 'art', type: 'button' }, s('svg', { viewBox: '0 0 112 120', 'aria-hidden': 'true' },
    s('clipPath', { id: clip }, s('path', { d: body })),
    s('path', { class: 'lens', d: body }),
    s('g', { 'clip-path': `url(#${clip})` }, glow, Array.from({ length: 9 }, (_, i) => s('path', { class: 'rib', d: `M${15 + i * 10.3} 20V102` }))),
    s('path', { d: body, fill: 'none', stroke: 'var(--act)', 'stroke-width': 4 })));
  let moved = false;
  art.addEventListener('click', () => { if (moved) { moved = false; return; } setDevice(id, { on: !dev(id).state.on }); });
  if (dim) art.addEventListener('pointerdown', (e) => {
    moved = false;
    if (e.pointerType === 'touch' || e.button) return;
    const x0 = e.clientX, box = art.getBoundingClientRect();
    art.setPointerCapture(e.pointerId);
    const move = (m) => {
      if (!moved && Math.abs(m.clientX - x0) < 5) return;
      moved = true; art.classList.add('drag');
      const v = Math.round(Math.min(1, Math.max(0, (m.clientX - box.left - 6) / (box.width - 12))) * 100);
      setDevice(id, v ? { on: true, brightness: v } : { on: false });
    };
    const up = () => { art.classList.remove('drag'); art.removeEventListener('pointermove', move); };
    art.addEventListener('pointermove', move);
    art.addEventListener('pointerup', up, { once: true });
    art.addEventListener('pointercancel', up, { once: true });
  });
  const range = dim && h('input', { type: 'range', min: 1, max: 100, oninput: (e) => setDevice(id, { on: true, brightness: +e.target.value }) });
  return [[art, range], (n) => {
    const v = level(n);
    glow.style.transform = `scaleX(${v / 100})`;
    glow.style.fill = lampColor(n.state.temp);
    art.setAttribute('aria-pressed', !!n.state.on);
    art.setAttribute('aria-label', `${n.name} ${n.state.on ? 'ausschalten' : 'einschalten'}`);
    if (range) { range.setAttribute('aria-label', `Helligkeit ${n.name}`); if (document.activeElement !== range || !queue.has(id)) range.value = n.state.brightness || 1; }
    return n.state.on ? (dim ? `${v} %` : 'An') : 'Aus';
  }];
}
function plug(d) {
  const knob = s('g', { class: 'moves' }, s('rect', { x: 28, y: 14, width: 44, height: 46, rx: 4, class: 'solid' }));
  const back = s('rect', { x: 18, y: 5, width: 64, height: 120, rx: 8, class: 'shape' });
  const art = h('button', { class: 'art', type: 'button', onclick: () => setDevice(d.id, { on: !dev(d.id).state.on }) },
    s('svg', { viewBox: '0 0 100 130', 'aria-hidden': 'true' }, back, knob));
  return [[art], (n) => {
    knob.style.transform = `translateY(${n.state.on ? 0 : 56}px)`;
    back.style.fill = n.state.on ? 'var(--licht)' : '';
    knob.firstChild.style.fill = n.state.on ? '#1D2024' : '';
    art.setAttribute('aria-pressed', !!n.state.on);
    art.setAttribute('aria-label', `${n.name} ${n.state.on ? 'ausschalten' : 'einschalten'}`);
    return (n.state.on ? 'An' : 'Aus') + (n.state.on && n.state.power != null ? `, ${nf.format(n.state.power)} W` : '');
  }];
}
function climate(d) {
  const t = s('text', { class: 'dial-t', x: 65, y: 112 }), needle = s('path', { class: 'needle', d: 'M65 74V24' });
  const angle = (v) => (Math.min(30, Math.max(5, v)) - 17.5) * 9.6;
  const step = (by) => { const n = dev(d.id); setDevice(d.id, { target: Math.min(30, Math.max(5, (n.state.target ?? 20) + by)), ...(n.state.mode === 'off' ? { mode: 'heat' } : {}) }); };
  const pic = s('svg', { viewBox: '0 0 130 132', 'aria-hidden': 'true' },
    s('circle', { class: 'dial', cx: 65, cy: 66, r: 60 }),
    Array.from({ length: 6 }, (_, i) => s('path', { class: 'ticks', d: 'M65 12V21', transform: `rotate(${angle(5 + i * 5)} 65 66)` })),
    needle, s('circle', { cx: 65, cy: 66, r: 7, fill: '#FF6B35' }), t);
  const minus = h('button', { type: 'button', onclick: () => step(-0.5) }, '−'), plus = h('button', { type: 'button', onclick: () => step(0.5) }, '+');
  return [[pic, h('div', { class: 'steps' }, minus, plus)], (n) => {
    const off = n.state.mode === 'off';
    t.textContent = off ? 'Aus' : `${nf.format(n.state.target)}°`;
    needle.style.transform = `rotate(${angle(n.state.current ?? n.state.target ?? 5)}deg)`;
    minus.setAttribute('aria-label', `${n.name} kühler`); plus.setAttribute('aria-label', `${n.name} wärmer`);
    const now = n.state.current != null ? `Jetzt ${nf.format(n.state.current)} °C` : '';
    if (off) return now || 'Heizung aus';
    return now + (n.state.target - n.state.current > 0.2 ? ', heizt' : '');
  }];
}
function cover(d) {
  const clip = 'c' + ++uid;
  const slats = s('g', { class: 'moves' }, Array.from({ length: 12 }, (_, i) => s('rect', { x: 14, y: i * 10 + 6, width: 72, height: 8.5, class: 'solid' })));
  const pic = s('svg', { viewBox: '0 0 100 130', 'aria-hidden': 'true' },
    s('clipPath', { id: clip }, s('rect', { x: 12, y: 6, width: 76, height: 119 })),
    s('rect', { x: 10, y: 5, width: 80, height: 121, class: 'day' }), s('g', { 'clip-path': `url(#${clip})` }, slats),
    s('rect', { x: 10, y: 5, width: 80, height: 121, rx: 3, fill: 'none', stroke: 'var(--act)', 'stroke-width': 3 }));
  const range = h('input', { type: 'range', min: 0, max: 100, step: 5, onchange: (e) => setDevice(d.id, { position: +e.target.value }) });
  return [[pic, range], (n) => {
    const p = n.state.position ?? 0;
    slats.style.transform = `translateY(${-p * 1.2}px)`;
    range.setAttribute('aria-label', `${n.name}, Öffnung in Prozent`);
    if (document.activeElement !== range || !range.matches(':active')) range.value = n.pending?.position ?? p;
    if (n.pending) return `Fährt auf ${n.pending.position} % …`;
    return p >= 100 ? 'Offen' : p <= 0 ? 'Geschlossen' : `${Math.round(p)} % offen`;
  }];
}
function lock(d) {
  const bow = s('path', { class: 'moves', d: 'M30 62V38A20 20 0 0 1 70 38V62', fill: 'none', stroke: 'var(--act)', 'stroke-width': 10 });
  const art = h('button', { class: 'art', type: 'button', onclick: async () => {
    const n = dev(d.id);
    if (n.state.locked && !await confirmBox(`${n.name} aufschließen?`, 'Die Tür ist danach nicht mehr verriegelt.', 'Aufschließen')) return;
    setDevice(d.id, { locked: !dev(d.id).state.locked });
  } }, s('svg', { viewBox: '0 0 100 130', 'aria-hidden': 'true' }, bow, s('rect', { x: 14, y: 58, width: 72, height: 66, rx: 6, class: 'solid' }), s('path', { d: 'M50 80V100', stroke: 'var(--on-act)', 'stroke-width': 8, 'stroke-linecap': 'round' })));
  return [[art], (n) => {
    bow.style.transform = n.state.locked ? '' : 'translateY(-14px)';
    art.setAttribute('aria-label', `${n.name} ${n.state.locked ? 'aufschließen' : 'abschließen'}`);
    if (n.pending) return n.pending.locked ? 'Schließt ab …' : 'Schließt auf …';
    if (n.state.locked == null) return 'Zustand unbekannt';
    return n.state.locked ? 'Abgeschlossen' : 'Offen';
  }];
}
const draw = { light, switch: plug, climate, cover, lock };
function unit(d) {
  const [parts, update] = draw[d.type](d);
  const val = h('p', { class: 'val' });
  const name = h('button', { class: 'name', type: 'button', onclick: () => deviceBox(d.id) });
  const el = h('div', { class: `unit ${d.type}` }, parts, name, val);
  const run = (n) => {
    val.textContent = n.online ? update(n) : (update(n), 'Nicht erreichbar');
    // The room is already the heading, so "Heizung Bad" reads "Heizung" here.
    name.textContent = n.room && n.name.endsWith(` ${n.room}`) ? n.name.slice(0, -n.room.length - 1) : n.name;
    name.setAttribute('aria-label', `${n.name} bearbeiten`);
    el.classList.toggle('gone', !n.online);
  };
  units.set(d.id, run); run(d);
  return el;
}

/* Header */
function header() {
  const lights = S.devices.filter((d) => d.type === 'light');
  const on = lights.filter((d) => d.state.on);
  const temps = S.devices.filter((d) => d.type === 'sensor' && d.state.kind === 'temperature' && d.online && Number.isFinite(d.state.value)).map((d) => d.state.value);
  const locks = S.devices.filter((d) => d.type === 'lock');
  const open = locks.filter((d) => d.state.locked === false), unsure = locks.filter((d) => d.state.locked == null);
  const bits = [];
  if (lights.length) bits.push(on.length ? `${on.length} von ${lights.length} Lichtern an` : 'Alle Lichter aus');
  if (temps.length) bits.push(`${nf.format(temps.reduce((a, b) => a + b, 0) / temps.length)} °C im Schnitt`);
  if (locks.length) bits.push(open.length ? `${open.map((d) => d.name).join(', ')} offen` : unsure.length ? `${unsure.map((d) => d.name).join(', ')} unbekannt` : 'alles abgeschlossen');
  $('#home-name').textContent = S.home.name;
  $('#summary').textContent = bits.join(', ') || 'Noch keine Geräte verbunden';
  const avg = lights.length ? lights.reduce((a, d) => a + level(d), 0) / lights.length : 0;
  $('#road').style.setProperty('--on', (avg / 100).toFixed(3));
}
function sceneButtons() {
  $('#scenes').replaceChildren(...S.scenes.map((x) => h('button', { type: 'button', onclick: () => runScene(x) }, x.name)),
    ...(S.devices.length ? [h('button', { type: 'button', onclick: sceneBox }, 'Neue Szene')] : []),
    ...(alexa() ? [h('button', { type: 'button', onclick: alexaBox }, 'Neuer Alexa-Befehl')] : []));
}
const alexa = () => S.sources.find((x) => x.type === 'alexa');
const echoName = (id) => alexa()?.echoes.find((e) => e.id === id)?.name;
const runScene = (x) => attempt(async () => {
  const { failed, error } = await api('POST', `/scenes/${enc(x.id)}/run`);
  toast(error ? `${x.name}: ${error}` : failed?.length ? `${x.name}: ${failed.map((i) => dev(i)?.name || i).join(', ')} hat nicht reagiert.` : x.say ? `„${x.say}“ ist an Alexa geschickt.` : `${x.name} ist eingestellt.`);
});

/* Views */
const sensorText = (d) => {
  const { kind, value, unit: u } = d.state;
  if (!d.online || value == null) return null;
  if (kind === 'motion') return value ? 'Bewegung erkannt' : 'Keine Bewegung';
  if (kind === 'contact') return `${d.name} ${value ? 'offen' : 'zu'}`;
  return `${nf.format(value)} ${u || ''}`.trim();
};
let heads = [];
function roomHeads() { for (const f of heads) f(); }
function homeView() {
  heads = []; units.clear();
  if (!S.devices.length) return [h('section', { class: 'band page' }, h('h2', {}, 'Noch nichts angeschlossen'),
    h('p', {}, 'Verbinde Home Assistant, Homebridge, Hue oder Shelly. Oder sieh dich erst im Beispielhaus um.'),
    h('div', { class: 'end', style: 'justify-content:flex-start;margin-top:18px' }, h('button', { class: 'main', onclick: sourceBox }, 'System anschließen'),
      h('button', { onclick: () => settings({ demo: true }) }, 'Beispielhaus öffnen')))];
  const rooms = Map.groupBy ? Map.groupBy(S.devices, (d) => d.room || 'Ohne Raum') : S.devices.reduce((m, d) => m.set(d.room || 'Ohne Raum', [...(m.get(d.room || 'Ohne Raum') || []), d]), new Map());
  const order = ['light', 'switch', 'climate', 'cover', 'lock'];
  return [...rooms].map(([room, list]) => {
    const now = h('p', { class: 'climate-now' });
    const ids = list.map((d) => d.id);
    const off = h('button', { type: 'button', onclick: () => {
      const lit = ids.map(dev).filter((d) => d.type === 'light');
      const any = lit.some((d) => d.state.on);
      for (const d of lit) if (!!d.state.on === any) setDevice(d.id, { on: !any });
    } });
    const head = () => {
      const ds = ids.map(dev).filter(Boolean), lit = ds.filter((d) => d.type === 'light');
      now.textContent = ds.filter((d) => d.type === 'sensor').map(sensorText).filter(Boolean).join(', ');
      now.hidden = !now.textContent; off.hidden = !lit.length;
      off.textContent = lit.some((d) => d.state.on) ? 'Licht aus' : 'Licht an';
    };
    heads.push(head); head();
    return h('section', { class: 'band room', 'aria-label': room }, h('div', {}, h('h2', {}, room), now, off),
      h('div', { class: 'units' }, list.filter((d) => draw[d.type]).sort((a, b) => order.indexOf(a.type) - order.indexOf(b.type)).map(unit)));
  });
}
const daysText = (days) => { const k = [...days].sort().join(''); return k === '1234567' ? 'täglich' : k === '12345' ? 'Montag bis Freitag' : k === '67' ? 'am Wochenende' : k.split('').map((n) => DAYS[n - 1]).join(', '); };
function patchText(p) {
  const o = [];
  if ('locked' in p) o.push(p.locked ? 'abschließen' : 'aufschließen');
  if ('position' in p) o.push(p.position >= 100 ? 'öffnen' : p.position <= 0 ? 'schließen' : `${p.position} % öffnen`);
  if ('target' in p) o.push(`${nf.format(p.target)} °C`); else if (p.mode) o.push(p.mode === 'off' ? 'aus' : 'heizen');
  if (p.on === false) o.push('aus'); else if ('brightness' in p) o.push(`${p.brightness} %`); else if (p.on) o.push('an');
  return o.join(', ');
}
function triggerText(t) {
  if (t.type === 'time') return `${t.at} Uhr, ${daysText(t.days)}`;
  if (t.type === 'sun') return (t.offset ? `${Math.abs(t.offset)} Minuten ${t.offset < 0 ? 'vor' : 'nach'} ` : 'Bei ') + (t.event === 'sunset' ? 'Sonnenuntergang' : 'Sonnenaufgang');
  const names = { on: '', value: '', current: 'Temperatur', target: 'Zieltemperatur', brightness: 'Helligkeit', position: 'Öffnung', locked: '', power: 'Leistung' };
  const v = typeof t.value === 'boolean' ? (t.key === 'locked' ? (t.value ? 'abgeschlossen wird' : 'aufgeschlossen wird') : t.key === 'on' ? (t.value ? 'angeht' : 'ausgeht') : t.value ? 'anschlägt' : 'zur Ruhe kommt')
    : `${{ gt: 'über', lt: 'unter', eq: 'gleich' }[t.op]} ${typeof t.value === 'number' ? nf.format(t.value) : t.value} liegt`;
  return `Wenn ${dev(t.device)?.name || 'ein entferntes Gerät'} ${names[t.key] ?? t.key} ${v}`.replace(/ +/g, ' ');
}
const actionsText = (as) => as.map((a) => a.type === 'scene' ? `Szene ${S.scenes.find((x) => x.id === a.id)?.name || '(gelöscht)'}` : `${dev(a.id)?.name || '(entferntes Gerät)'} ${patchText(a.patch)}`).join('; ');
const when = (iso) => { const d = new Date(iso), t = d.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' }); return d.toDateString() === new Date().toDateString() ? `${t} Uhr` : `${d.toLocaleDateString('de-DE', { day: 'numeric', month: 'short' })}, ${t}`; };

function flowView() {
  return [S.suggestions.length && h('section', { class: 'band tip' }, h('div', { class: 'page' }, h('h2', {}, 'Rulla hat etwas bemerkt'),
    S.suggestions.map((g) => h('div', { class: 'row' }, h('div', {}, h('h3', {}, g.title), h('p', {}, g.reason)), h('div', { class: 'do' },
      h('button', { class: 'main', onclick: () => attempt(async () => { await api('POST', `/suggestions/${enc(g.id)}/accept`); toast('Ablauf angelegt.'); }) }, 'Übernehmen'),
      h('button', { onclick: () => attempt(() => api('DELETE', `/suggestions/${enc(g.id)}`)) }, 'Nein danke')))))),
  h('section', { class: 'band page' }, h('div', { class: 'top' }, h('h2', {}, 'Abläufe'), h('button', { class: 'main', disabled: !S.devices.length && !S.scenes.length, onclick: () => flowBox() }, 'Neuer Ablauf')),
    S.automations.map((a) => h('div', { class: 'row' }, h('div', {}, h('h3', {}, a.name),
      h('p', {}, triggerText(a.trigger) + (a.window ? `, nur ${a.window.after} bis ${a.window.before} Uhr` : '')), h('p', {}, actionsText(a.actions)),
      a.lastRun && h('p', {}, `Zuletzt ${when(a.lastRun)}`)),
    h('div', { class: 'do checks' }, h('label', {}, h('input', { type: 'checkbox', ...(a.enabled ? { checked: true } : {}), onchange: async (e) => { const box = e.target; try { await api('PUT', `/automations/${enc(a.id)}`, { enabled: box.checked }); } catch (x) { box.checked = !box.checked; toast(x.message); } } }), 'Aktiv'),
      h('button', { onclick: () => attempt(async () => { const { failed } = await api('POST', `/automations/${enc(a.id)}/run`); toast(failed?.length ? `${failed.length} Geräte haben nicht reagiert.` : `${a.name} ausgeführt.`); }) }, 'Testen'),
      h('button', { onclick: () => flowBox(a) }, 'Bearbeiten')))),
    !S.automations.length && h('p', {}, 'Noch keine Abläufe. Lass zum Beispiel bei Sonnenuntergang die Rollläden schließen.')),
  h('section', { class: 'band page' }, h('h2', {}, 'Szenen'), S.scenes.map((x) => h('div', { class: 'row' }, h('div', {}, h('h3', {}, x.name), x.actions.length > 0 && h('p', {}, actionsText(x.actions.map((a) => ({ type: 'device', ...a })))), x.say && h('p', {}, `Sagt ${echoName(x.echo) || 'Alexa'}: „${x.say}“`)),
    h('div', { class: 'do' }, h('button', { onclick: () => runScene(x) }, x.actions.length ? 'Einstellen' : 'Senden'), h('button', { class: 'bad', onclick: async () => { if (await confirmBox(`Szene ${x.name} löschen?`, 'Abläufe, die sie verwenden, überspringen sie dann.', 'Löschen')) attempt(() => api('DELETE', `/scenes/${enc(x.id)}`)); } }, 'Löschen')))),
    !S.scenes.length && h('p', {}, 'Stelle dein Zuhause ein, wie es dir gefällt, und halte es oben mit „Neue Szene“ fest.'))];
}
const ORIGIN = { user: 'von Hand', command: 'per Befehl', automation: 'Ablauf', scene: 'Szene', device: 'am Gerät' };
const logItem = (a) => h('li', {}, h('time', { datetime: a.at }, when(a.at)), h('span', {}, a.text, ORIGIN[a.origin] && h('span', { class: 'val' }, ` (${ORIGIN[a.origin]})`)));
const logView = () => [h('section', { class: 'band page' }, h('h2', {}, 'Verlauf'), S.activity.length ? h('ul', { class: 'log' }, S.activity.map(logItem)) : h('p', {}, 'Noch ist nichts passiert.'))];

const KINDS = { homeassistant: 'Home Assistant', homebridge: 'Homebridge', hue: 'Philips Hue', shelly: 'Shelly', alexa: 'Alexa', demo: 'Beispielhaus' };
function sourceView() {
  const real = S.sources.filter((x) => x.type !== 'demo');
  return [h('section', { class: 'band page' }, h('div', { class: 'top' }, h('h2', {}, 'Anschlüsse'), h('button', { class: 'main', onclick: sourceBox }, 'System anschließen')),
    S.demo && h('p', {}, 'Du siehst gerade ein Beispielhaus. Es verschwindet, sobald du dein erstes System anschließt.'),
    real.map((x) => h('div', { class: 'row' }, h('div', {}, h('h3', {}, x.label || KINDS[x.type]), x.type !== 'alexa' && h('p', {}, x.url),
      h('p', { class: x.status === 'error' ? 'err' : '' }, x.status === 'ok' ? (x.type === 'alexa' ? `Verbunden: ${x.echoes.map((e) => e.name).join(', ') || 'kein Echo gefunden'}` : `Verbunden, ${x.deviceCount} Geräte`) : x.status === 'connecting' ? 'Verbindet …' : x.error || 'Nicht erreichbar')),
    h('div', { class: 'do' }, h('button', { class: 'bad', onclick: async () => { if (await confirmBox(`${x.label || KINDS[x.type]} trennen?`, x.type === 'alexa' ? 'Rulla meldet sich bei Amazon ab. Deine Alexa-Befehle bleiben stehen, tun aber nichts, bis du Alexa wieder verbindest.' : 'Die Geräte verschwinden aus Rulla. Am System selbst ändert sich nichts.', 'Trennen')) attempt(() => api('DELETE', `/sources/${enc(x.id)}`)); } }, 'Trennen')))),
    !real.length && !S.demo && h('p', {}, 'Noch kein System angeschlossen.')),
  h('section', { class: 'band page' }, h('h2', {}, 'Zuhause'), h('div', { class: 'row' }, h('div', {}, h('h3', {}, S.home.name),
    h('p', {}, S.home.sunrise ? `Heute Sonnenaufgang ${when(S.home.sunrise)}, Sonnenuntergang ${when(S.home.sunset)}` : 'Heute kein Sonnenauf- oder -untergang')),
  h('div', { class: 'do' }, h('button', { onclick: homeBox }, 'Name und Standort'), !real.length && h('button', { onclick: () => settings({ demo: !S.demo }) }, S.demo ? 'Beispielhaus schließen' : 'Beispielhaus öffnen'))))];
}
const settings = (p) => attempt(() => api('PATCH', '/settings', p));

/* Dialogs */
function dialog(title, body, submit, label = 'Speichern', extra) {
  const err = h('p', { class: 'err', role: 'alert' });
  const ok = h('button', { class: 'main', type: 'submit' }, label);
  const tid = 't' + ++uid;
  const form = h('form', { novalidate: false }, h('h2', { id: tid }, title), body, err, h('div', { class: 'end' }, extra, h('button', { type: 'button', class: 'quiet', onclick: () => dlg.close() }, 'Abbrechen'), ok));
  form.removeAttribute('novalidate');
  const dlg = h('dialog', { 'aria-labelledby': tid }, form);
  form.addEventListener('submit', async (e) => {
    e.preventDefault(); err.textContent = ''; ok.disabled = true;
    try { await submit(form); dlg.close(); } catch (x) { err.textContent = x.message; } finally { ok.disabled = false; }
  });
  dlg.addEventListener('close', () => dlg.remove());
  document.body.append(dlg); dlg.showModal();
  return dlg;
}
function confirmBox(title, text, label) {
  return new Promise((done) => { let yes = false; dialog(title, h('p', {}, text), async () => { yes = true; }, label).addEventListener('close', () => done(yes)); });
}
function field(label, input, hint) { input.id ||= 'f' + ++uid; return h('div', { class: 'f' }, h('label', { for: input.id }, label), input, hint && h('small', {}, hint)); }
const select = (opts, val, p = {}) => { const e = h('select', p, opts.map(([v, t]) => h('option', { value: v }, t))); if (val != null) e.value = String(val); return e; };
const input = (type, value, p = {}) => { const e = h('input', { type, ...p }); if (value != null) e.value = value; return e; };

function deviceBox(id) {
  const d = dev(id);
  const name = input('text', d.name, { required: true, maxlength: 60 }), listId = 'r' + ++uid;
  const room = input('text', d.room, { maxlength: 60, list: listId });
  const temp = d.caps.includes('temp') && input('range', d.state.temp || 2700, { min: 2200, max: 6500, step: 100, onchange: (e) => setDevice(id, { on: true, temp: +e.target.value }) });
  const mode = d.type === 'climate' && h('button', { type: 'button', onclick: () => { const heat = dev(id).state.mode === 'off'; setDevice(id, { mode: heat ? 'heat' : 'off' }); mode.textContent = heat ? 'Heizung ausschalten' : 'Heizung einschalten'; } }, d.state.mode === 'off' ? 'Heizung einschalten' : 'Heizung ausschalten');
  dialog(d.name, [temp && field('Lichtfarbe', temp, 'Links warm, rechts kühl. Wirkt sofort.'), mode && h('div', { class: 'f' }, mode),
    field('Name', name), field('Raum', room), h('datalist', { id: listId }, [...new Set(S.devices.map((x) => x.room).filter(Boolean))].map((r) => h('option', { value: r })))],
  () => api('PATCH', `/devices/${enc(id)}`, { name: name.value.trim(), room: room.value.trim() }));
}
function snapshot(d) {
  const x = d.state;
  if (d.type === 'light') return x.on ? { on: true, ...(d.caps.includes('brightness') && x.brightness ? { brightness: x.brightness } : {}), ...(d.caps.includes('temp') && x.temp ? { temp: x.temp } : {}) } : { on: false };
  if (d.type === 'switch') return { on: !!x.on };
  if (d.type === 'climate') return x.mode === 'off' ? { mode: 'off' } : { mode: 'heat', target: x.target };
  if (d.type === 'cover') return { position: x.position };
  return null;
}
function sceneBox() {
  const name = input('text', '', { required: true, maxlength: 40, placeholder: 'Zum Beispiel Lesestunde' });
  const list = S.devices.filter((d) => snapshot(d) && d.online);
  dialog('Neue Szene', [h('p', { class: 'f' }, 'Rulla merkt sich, wie die gewählten Geräte gerade eingestellt sind.'), field('Name', name),
    h('fieldset', {}, h('legend', {}, 'Geräte'), h('div', { class: 'checks' }, list.map((d) => h('label', {}, h('input', { type: 'checkbox', name: 'd', value: d.id, checked: true }), `${d.name} (${patchText(snapshot(d))})`))))],
  async (f) => {
    const actions = new FormData(f).getAll('d').map((id) => ({ id, patch: snapshot(dev(id)) }));
    if (!actions.length) throw new Error('Wähle mindestens ein Gerät aus.');
    await api('POST', '/scenes', { name: name.value.trim(), icon: 'spark', actions });
  });
}
function alexaBox() {
  const say = input('text', '', { required: true, maxlength: 200, placeholder: 'Zum Beispiel: Schalte das Gartenlicht ein' });
  const name = input('text', '', { required: true, maxlength: 40, placeholder: 'Zum Beispiel Gartenlicht' });
  const echoes = alexa().echoes, echo = select(echoes.map((e) => [e.id, e.name]));
  dialog('Neuer Alexa-Befehl', [field('Das hört Alexa', say, 'So, wie du es sagen würdest, nur ohne „Alexa“ davor.'), field('Name des Knopfs', name),
    echoes.length > 1 && field('Echo', echo, 'Dieser Echo führt den Befehl aus und antwortet.')],
  () => api('POST', '/scenes', { name: name.value.trim(), icon: 'spark', say: say.value.trim(), ...(echo.value && { echo: echo.value }) }));
}
function choices(d) {
  if (d.type === 'light') return [['{"on":true}', 'an'], ['{"on":false}', 'aus'], ...(d.caps.includes('brightness') ? [10, 30, 50, 80, 100].map((b) => [JSON.stringify({ on: true, brightness: b }), `${b} %`]) : [])];
  if (d.type === 'switch') return [['{"on":true}', 'an'], ['{"on":false}', 'aus']];
  if (d.type === 'cover') return [100, 75, 50, 25, 0].map((p) => [JSON.stringify({ position: p }), patchText({ position: p })]);
  if (d.type === 'lock') return [['{"locked":true}', 'abschließen']];
  return [['{"mode":"off"}', 'aus'], ...Array.from({ length: 11 }, (_, i) => [JSON.stringify({ mode: 'heat', target: 15 + i }), `${15 + i} °C`])];
}
function actionLine(a) {
  const targets = [...S.scenes.map((x) => ['s|' + x.id, `Szene ${x.name}`]), ...S.devices.filter((d) => draw[d.type]).map((d) => ['d|' + d.id, d.room ? `${d.name}, ${d.room}` : d.name])];
  const target = select(targets, a ? (a.type === 'scene' ? 's|' : 'd|') + a.id : (targets.find(([v]) => v.startsWith('d|')) || targets[0])?.[0], { 'aria-label': 'Ziel' });
  let what = h('select', { 'aria-label': 'Aktion' });
  const fill = (patch) => {
    const d = target.value.startsWith('d|') && dev(target.value.slice(2));
    const o = d ? choices(d) : [['', 'einstellen']], cur = patch && JSON.stringify(patch);
    if (cur && !o.some(([v]) => v === cur)) o.unshift([cur, patchText(patch)]);
    const next = select(o, cur, { 'aria-label': 'Aktion' }); what.replaceWith(next); what = next;
  };
  const line = h('div', { class: 'line' }, target, what, h('button', { type: 'button', 'aria-label': 'Aktion entfernen', onclick: () => line.remove() }, '×'));
  target.addEventListener('change', () => fill()); fill(a?.patch);
  line.read = () => target.value.startsWith('s|') ? { type: 'scene', id: target.value.slice(2) } : { type: 'device', id: target.value.slice(2), patch: JSON.parse(what.value) };
  return line;
}
function conditions(d) {
  const o = { light: [['on|eq|true', 'geht an'], ['on|eq|false', 'geht aus']], lock: [['locked|eq|true', 'wird abgeschlossen'], ['locked|eq|false', 'wird aufgeschlossen']], cover: [['position|gt|n', 'ist weiter offen als (%)'], ['position|lt|n', 'ist weniger offen als (%)']], climate: [['current|lt|n', 'misst weniger als (°C)'], ['current|gt|n', 'misst mehr als (°C)']] };
  o.switch = [...o.light, ...(d.caps.includes('power') ? [['power|gt|n', 'braucht mehr als (W)'], ['power|lt|n', 'braucht weniger als (W)']] : [])];
  if (d.type !== 'sensor') return o[d.type];
  if (d.state.kind === 'motion') return [['value|eq|true', 'erkennt Bewegung'], ['value|eq|false', 'erkennt keine Bewegung mehr']];
  if (d.state.kind === 'contact') return [['value|eq|true', 'wird geöffnet'], ['value|eq|false', 'wird geschlossen']];
  return [['value|gt|n', `steigt über (${d.state.unit || ''})`], ['value|lt|n', `fällt unter (${d.state.unit || ''})`]];
}
function flowBox(a) {
  const t = a?.trigger || { type: 'time', at: '07:00', days: [1, 2, 3, 4, 5] };
  const name = input('text', a?.name, { required: true, maxlength: 60, placeholder: 'Zum Beispiel Abendlicht' });
  const type = select([['time', 'Zu einer Uhrzeit'], ['sun', 'Mit der Sonne'], ...(S.devices.length ? [['state', 'Wenn ein Gerät etwas meldet']] : [])], t.type);
  const at = input('time', t.at || '07:00');
  const days = DAYS.map((d, i) => h('label', {}, h('input', { type: 'checkbox', value: i + 1, ...((t.days || [1, 2, 3, 4, 5]).includes(i + 1) ? { checked: true } : {}) }), d));
  const event = select([['sunset', 'Sonnenuntergang'], ['sunrise', 'Sonnenaufgang']], t.event), offset = input('number', t.offset || 0, { min: -180, max: 180, step: 1 });
  const device = select(S.devices.map((d) => [d.id, d.room ? `${d.name}, ${d.room}` : d.name]), t.device);
  const cond = h('div'), num = input('number', typeof t.value === 'number' ? t.value : 20, { step: 'any' });
  let cs;
  const numField = field('Wert', num);
  const fillCond = (pre) => { const d = dev(device.value); if (!d) return; cs = select(conditions(d), pre); if (cs.selectedIndex < 0) cs.selectedIndex = 0; const sync = () => { numField.hidden = !cs.value.endsWith('|n'); }; cs.addEventListener('change', sync); cond.replaceChildren(field('Ereignis', cs)); sync(); };
  device.addEventListener('change', () => fillCond());
  fillCond(t.type === 'state' ? `${t.key}|${t.op}|${typeof t.value === 'number' ? 'n' : t.value}` : null);
  const groups = { time: h('div', {}, field('Uhrzeit', at), h('fieldset', {}, h('legend', {}, 'Tage'), h('div', { class: 'checks' }, days))),
    sun: h('div', { class: 'pair' }, field('Ereignis', event), field('Versatz in Minuten', offset, 'Minus bedeutet vorher')), state: h('div', {}, field('Gerät', device), cond, numField) };
  const show = () => { for (const k in groups) { groups[k].hidden = k !== type.value; for (const e of groups[k].querySelectorAll('input,select')) e.disabled = k !== type.value; } };
  type.addEventListener('change', show); show();
  const win = input('checkbox'), after = input('time', a?.window?.after || '18:00'), before = input('time', a?.window?.before || '23:00');
  win.checked = !!a?.window;
  const winBox = h('div', { class: 'pair' }, field('Von', after), field('Bis', before)); winBox.hidden = !win.checked;
  win.addEventListener('change', () => { winBox.hidden = !win.checked; });
  const lines = h('div', {}, (a?.actions || [null]).map(actionLine));
  const dlg = dialog(a ? 'Ablauf bearbeiten' : 'Neuer Ablauf', [field('Name', name), field('Auslöser', type), Object.values(groups),
    h('div', { class: 'checks f' }, h('label', {}, win, 'Nur in einem Zeitfenster')), winBox,
    h('fieldset', {}, h('legend', {}, 'Dann'), lines, h('button', { type: 'button', onclick: () => lines.append(actionLine()) }, 'Weitere Aktion'))],
  async () => {
    let trigger;
    if (type.value === 'time') { trigger = { type: 'time', at: at.value, days: days.filter((l) => l.firstChild.checked).map((l) => +l.firstChild.value) }; if (!trigger.days.length) throw new Error('Wähle mindestens einen Tag aus.'); }
    else if (type.value === 'sun') trigger = { type: 'sun', event: event.value, offset: Math.round(+offset.value) || 0 };
    else { const [key, op, v] = cs.value.split('|'); if (v === 'n' && num.value === '') throw new Error('Gib einen Wert an.'); trigger = { type: 'state', device: device.value, key, op, value: v === 'n' ? +num.value : v === 'true' }; }
    const actions = [...lines.children].map((l) => l.read());
    if (!actions.length) throw new Error('Füge mindestens eine Aktion hinzu.');
    const body = { name: name.value.trim(), enabled: a?.enabled ?? true, trigger, window: win.checked ? { after: after.value, before: before.value } : null, actions };
    await (a ? api('PUT', `/automations/${enc(a.id)}`, body) : api('POST', '/automations', body));
  }, 'Speichern', a && h('button', { type: 'button', class: 'bad', onclick: async () => { if (await confirmBox(`Ablauf ${a.name} löschen?`, 'Das lässt sich nicht rückgängig machen.', 'Löschen')) attempt(async () => { await api('DELETE', `/automations/${enc(a.id)}`); dlg.close(); }); } }, 'Löschen'));
}
function sourceBox() {
  const type = select(Object.entries(KINDS).filter(([k]) => k !== 'demo' && !(k === 'alexa' && alexa())), 'homeassistant'), box = h('div');
  let url, token, user, pass, landing;
  const fill = () => {
    const k = type.value;
    if (k === 'alexa') return fillAlexa();
    url = input('url', '', { required: true, placeholder: { homeassistant: 'http://homeassistant.local:8123', homebridge: 'http://homebridge.local:8581', hue: 'http://192.168.1.20', shelly: 'http://192.168.1.30' }[k] });
    token = input('password', '', { required: k === 'homeassistant', autocomplete: 'off' }); user = input('text', '', { required: true, autocomplete: 'off' }); pass = input('password', '', { required: true, autocomplete: 'off' });
    box.replaceChildren(field('Adresse', url), ...(k === 'homeassistant' ? [field('Zugriffstoken', token, 'In Home Assistant: Profil, Sicherheit, langlebige Zugriffstoken.')]
      : k === 'homebridge' ? [field('Benutzername', user), field('Passwort', pass, 'Homebridge muss im unsicheren Modus (Insecure Mode) laufen, sonst gibt es keine Geräte frei.')]
        : k === 'hue' ? [h('p', { class: 'f' }, 'Drücke jetzt den runden Knopf auf der Hue Bridge und klicke innerhalb von 30 Sekunden auf Verbinden.')] : []));
  };
  const fillAlexa = async () => {
    landing = input('text', '', { required: true, autocomplete: 'off', placeholder: 'https://www.amazon.de/ap/maplanding?…' });
    const link = h('a', { target: '_blank', rel: 'noreferrer' }, 'Bei Amazon anmelden');
    box.replaceChildren(h('ol', { class: 'f' }, h('li', {}, link, ' (öffnet einen neuen Tab)'), h('li', {}, 'Danach zeigt Amazon eine leere Seite oder einen Fehler. Das ist richtig so.'), h('li', {}, 'Kopiere dort die ganze Adresse aus der Adresszeile und füge sie hier ein.')),
      field('Adresse der letzten Seite', landing, 'Sie enthält einen Code, der nur einmal und nur kurz gilt.'),
      h('p', { class: 'val f' }, 'Dein Passwort gibst du nur bei Amazon ein. Rulla speichert den Zugang zu deinem Alexa-Konto auf diesem Rechner. Amazon bietet das nicht offiziell an, es kann also jederzeit aufhören zu funktionieren.'));
    try { link.href = (await api('POST', '/sources/alexa/begin')).url; } catch (e) { box.replaceChildren(h('p', { class: 'err' }, e.message)); }
  };
  type.addEventListener('change', fill); fill();
  dialog('System anschließen', [field('System', type), box, h('p', { class: 'val f' }, 'Zugangsdaten bleiben auf diesem Rechner.')], async () => {
    const k = type.value, u = url?.value.trim();
    if (k === 'alexa') await api('POST', '/sources/alexa/finish', { address: landing.value.trim() });
    else if (k === 'hue') await api('POST', '/sources/hue/pair', { url: u });
    else await api('POST', '/sources', { type: k, url: u, ...(k === 'homeassistant' ? { token: token.value.trim() } : k === 'homebridge' ? { username: user.value.trim(), password: pass.value } : {}) });
    toast(`${KINDS[k]} ist verbunden.`);
  }, 'Verbinden');
}
function homeBox() {
  const name = input('text', S.home.name, { required: true, maxlength: 60 }), lat = input('number', S.home.lat, { min: -90, max: 90, step: 'any', required: true }), lon = input('number', S.home.lon, { min: -180, max: 180, step: 'any', required: true });
  dialog('Name und Standort', [field('Name', name), h('div', { class: 'pair' }, field('Breitengrad', lat), field('Längengrad', lon)), h('p', { class: 'val f' }, 'Der Standort dient nur dazu, Sonnenauf- und -untergang zu berechnen.')],
    () => api('PATCH', '/settings', { homeName: name.value.trim(), lat: +lat.value, lon: +lon.value }));
}

/* Rendering and live updates */
const views = { zuhause: homeView, ablaeufe: flowView, verlauf: logView, anschluesse: sourceView };
const view = () => views[location.hash.slice(1)] ? location.hash.slice(1) : 'zuhause';
function render(force) {
  if (!S) return;
  const v = view();
  for (const a of document.querySelectorAll('nav a')) a.hash === '#' + v ? a.setAttribute('aria-current', 'page') : a.removeAttribute('aria-current');
  document.body.classList.toggle('compact', v !== 'zuhause');
  header(); sceneButtons();
  // The home view keeps its controls alive while only values change.
  const next = v + (v === 'zuhause' ? JSON.stringify(S.devices.map((d) => [d.id, d.room, d.type, d.caps])) : '');
  if (!force && v === 'zuhause' && next === shape) { for (const d of S.devices) if (!queue.has(d.id)) units.get(d.id)?.(d); roomHeads(); return; }
  shape = next;
  $('#main').replaceChildren(...views[v]().filter(Boolean));
}
addEventListener('hashchange', () => { if (location.hash === '#main') return; render(true); scrollTo(0, 0); $('#main').focus({ preventScroll: true }); });
$('#ask').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = $('#ask-text'), text = f.value.trim(), out = $('#reply');
  if (!text) return f.focus();
  out.textContent = '…';
  try { const r = await api('POST', '/command', { text }); out.textContent = r.reply; if (r.ok) f.value = ''; } catch (x) { out.textContent = x.message; }
});
function connect() {
  const es = new EventSource('/api/events');
  es.addEventListener('open', () => { $('#offline').hidden = true; });
  es.addEventListener('state', (e) => {
    const old = S; S = JSON.parse(e.data);
    if (old) for (const id of queue.keys()) { const a = dev(id), b = old.devices.find((d) => d.id === id); if (!a || !b) continue; queue.get(id).before = { ...a, state: { ...a.state } }; a.state = b.state; a.pending = b.pending; }
    render();
  });
  es.addEventListener('device', (e) => { const d = JSON.parse(e.data); if (!S) return; const q = queue.get(d.id); if (q) q.before = d; else merge(d); });
  es.addEventListener('activity', (e) => { if (!S) return; const a = JSON.parse(e.data); S.activity = [a, ...S.activity].slice(0, 50); if (view() === 'verlauf') render(); });
  es.addEventListener('error', () => { $('#offline').hidden = false; if (es.readyState === 2) setTimeout(connect, 4000); });
}
connect();
