import { randomBytes } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { beginLogin, codeFrom, finishLogin } from './adapters/alexa.js';
import { createAdapter, LABELS } from './adapters/index.js';
import { DemoAdapter, demoAutomations, demoScenes } from './adapters/demo.js';
import { pairHue } from './adapters/hue.js';
import { describeActions } from './describe.js';
import { adapterError, AppError, invalid, notFound } from './errors.js';
import { recordHabit, seedHabits, suggest, suggestionId } from './habits.js';
import { parseIntent } from './intent.js';
import { Scheduler } from './automations.js';
import { sunTimes } from './sun.js';
import { normalizeUrl } from './util.js';
import * as validate from './validate.js';

const newId = (prefix) => `${prefix}-${randomBytes(5).toString('hex')}`;
const strip = ({ demo, ...item }) => item;

export class Hub extends EventEmitter {
  constructor({ store, clock, fetch, WebSocket, pollMs, adapterOptions, version = '1.0.0' }) {
    super();
    this.store = store;
    this.clock = clock ?? { now: () => Date.now() };
    this.version = version;
    this.deps = { fetch: fetch ?? globalThis.fetch, pollMs, ...adapterOptions };
    if (WebSocket !== undefined) this.deps.WebSocket = WebSocket;
    this.adapters = new Map();
    this.demoAdapter = null;
    this.activity = [];
    this.commanded = new Map();
    this.inflight = new Set();
    this.awaiting = new Set();
    this.lastLog = null;
    this.stateTimer = null;
    this.retries = new Map();
    this.lastSuggestions = '';
    this.closed = false;
    this.alexaLogin = null;
    this.scheduler = new Scheduler({
      clock: this.clock,
      automations: () => this.data.automations,
      home: () => this.data.home,
      run: (automation) => this.runAutomation(automation.id),
    });
  }

  get data() {
    return this.store.data;
  }

  async init() {
    await this.store.load();
    if (this.data.demo ?? this.data.sources.length === 0) await this.startDemo();
    for (const source of this.data.sources) {
      const adapter = createAdapter(source, this.deps);
      this.attach(adapter);
      this.connectLater(adapter, 0);
    }
    this.scheduler.start();
  }

  connectLater(adapter, delay) {
    const timer = setTimeout(async () => {
      try {
        await adapter.connect();
        // Removed or shut down while connecting: stop the polling it just started.
        if (this.closed || this.adapters.get(adapter.id) !== adapter) await adapter.close();
      } catch (error) {
        if (this.closed || this.adapters.get(adapter.id) !== adapter) return;
        adapter.setStatus('error', error instanceof AppError ? error.message : 'Verbindung fehlgeschlagen.');
        this.connectLater(adapter, Math.min(Math.max(delay * 2, 2000), 60000));
      }
    }, delay);
    timer.unref?.();
    this.retries.set(adapter.id, timer);
  }

  attach(adapter) {
    if (adapter.id !== 'demo') this.adapters.set(adapter.id, adapter);
    adapter.on('change', (device) => this.onChange(device));
    adapter.on('structure', () => this.onStructure());
    adapter.on('status', () => this.emit('structure'));
  }

  async startDemo() {
    if (this.demoAdapter) return;
    const adapter = new DemoAdapter();
    this.demoAdapter = adapter;
    this.attach(adapter);
    await adapter.connect();
    const data = this.data;
    seedHabits(data.habits, this.clock.now());
    if (!data.demoSeeded) {
      data.scenes.push(...demoScenes());
      data.automations.push(...demoAutomations());
      data.demoSeeded = true;
      await this.store.save();
    }
  }

  async stopDemo() {
    const data = this.data;
    if (this.demoAdapter) {
      for (const device of this.demoAdapter.devices()) this.scheduler.forget(device.id);
      this.demoAdapter.removeAllListeners();
      await this.demoAdapter.close();
      this.demoAdapter = null;
    }
    data.scenes = data.scenes.filter((scene) => !scene.demo);
    data.automations = data.automations.filter((automation) => !automation.demo);
    data.habits.events = data.habits.events.filter((event) => !event.demo && !event.device.startsWith('demo:'));
    data.demoSeeded = false;
  }

  allAdapters() {
    return [...(this.demoAdapter ? [this.demoAdapter] : []), ...this.adapters.values()];
  }

  decorate(device) {
    return { ...device, ...this.data.overrides[device.id], state: { ...device.state } };
  }

  devices() {
    return this.allAdapters().flatMap((adapter) => adapter.devices().map((device) => this.decorate(device)));
  }

  findAdapter(id) {
    return this.allAdapters().find((adapter) => adapter.map.has(id));
  }

  device(id) {
    const adapter = this.findAdapter(id);
    return adapter ? this.decorate(adapter.map.get(id)) : null;
  }

  onStructure() {
    for (const device of this.devices()) this.scheduler.observe(device);
    this.emit('structure');
  }

  onChange(raw) {
    const device = this.decorate(raw);
    const previous = this.scheduler.states.get(device.id);
    this.emit('device', device);
    this.logDeviceEvent(device, previous);
    if (!device.pending) this.awaiting.delete(device.id);
    this.scheduler.onDevice(device);
  }

  logDeviceEvent(device, previous) {
    if (!previous || this.inflight.has(device.id)) return;
    // A confirmation that arrives after the request is worth its own entry.
    const confirmation = this.awaiting.has(device.id) && !device.pending;
    if (!confirmation && this.clock.now() - (this.commanded.get(device.id) ?? -Infinity) < 6000) return;
    const { state, name, type } = device;
    let text;
    if (type === 'lock' && previous.locked !== state.locked) text = state.locked === null ? `${name}: Zustand unbekannt` : `${name} ${state.locked ? 'abgeschlossen' : 'aufgeschlossen'}`;
    else if ((type === 'light' || type === 'switch') && previous.on !== state.on) text = `${name} ${state.on ? 'eingeschaltet' : 'ausgeschaltet'}`;
    else if (state.kind === 'motion' && state.value && !previous.value) text = `${name}: Bewegung erkannt`;
    else if (state.kind === 'contact' && state.value !== previous.value) text = `${name} ${state.value ? 'geöffnet' : 'geschlossen'}`;
    if (text) this.log(text, 'device', device.id);
  }

  // Successive entries for one device and origin are merged, e.g. while a slider is dragged. Locks keep every entry.
  log(text, origin, deviceId) {
    const now = this.clock.now();
    const at = new Date(now).toISOString();
    const key = deviceId && this.device(deviceId)?.type !== 'lock' && `${deviceId}|${origin}`;
    const last = this.lastLog;
    if (key && last?.key === key && this.activity[0] === last.entry && now - Date.parse(last.entry.at) < 60000) {
      Object.assign(last.entry, { at, text });
      // Clients prepend `activity` events, so an update is published as state instead.
      clearTimeout(this.stateTimer);
      this.stateTimer = setTimeout(() => this.emit('structure'), 300);
      this.stateTimer.unref?.();
      return;
    }
    const entry = { at, text, origin };
    this.lastLog = { key, entry };
    this.activity.unshift(entry);
    this.activity.length = Math.min(this.activity.length, 50);
    this.emit('activity', entry);
  }

  async set(id, patch, origin = 'user', { log = true } = {}) {
    const adapter = this.findAdapter(id);
    if (!adapter) throw notFound('Gerät nicht gefunden.');
    const device = this.device(id);
    const clean = validate.validatePatch(device, patch);
    if (device.type === 'light') {
      if (clean.brightness === 0) {
        clean.on = false;
        delete clean.brightness;
      } else if (clean.brightness !== undefined || clean.temp !== undefined) clean.on ??= true;
      if (clean.on === false) {
        delete clean.brightness;
        delete clean.temp;
      }
    }
    this.commanded.set(id, this.clock.now());
    this.inflight.add(id);
    try {
      await adapter.set(id, clean);
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw adapterError('Das Gerät konnte nicht geschaltet werden.');
    } finally {
      this.inflight.delete(id);
    }
    const after = this.device(id) ?? device;
    if (after.pending) this.awaiting.add(id);
    if (log) this.log(describeActions([{ id, patch: clean }], [after]).replace(/\.$/, ''), origin, id);
    const switched = clean.on !== undefined && clean.on !== device.state.on;
    const demo = id.startsWith('demo:');
    if (switched && recordHabit(this.data.habits, { id, patch: clean, origin, at: this.clock.now() }, demo)) {
      this.store.saveSoon();
      this.checkSuggestions();
    }
    return after;
  }

  async runActions(actions, origin) {
    const failed = [];
    await Promise.all(
      actions.map(async ({ id, patch }) => {
        try {
          await this.set(id, patch, origin, { log: false });
        } catch {
          failed.push(id);
        }
      }),
    );
    return failed;
  }

  findScene(id) {
    return this.data.scenes.find((scene) => scene.id === id);
  }

  async runScene(id, origin = 'scene') {
    const scene = this.findScene(id);
    if (!scene) throw notFound('Szene nicht gefunden.');
    let error;
    const [failed] = await Promise.all([
      this.runActions(scene.actions, 'scene'),
      scene.say && this.tellAlexa(scene).catch((reason) => {
        error = reason instanceof AppError ? reason.message : 'Alexa hat den Befehl nicht angenommen.';
      }),
    ]);
    if (error) failed.push('alexa');
    this.log(`Szene „${scene.name}“ ausgeführt${failed.length ? ` (${failed.length} fehlgeschlagen)` : ''}`, origin);
    return { ok: failed.length === 0, failed, ...(error && { error }) };
  }

  alexa() {
    return [...this.adapters.values()].find((adapter) => adapter.source.type === 'alexa');
  }

  async tellAlexa({ say, echo }) {
    const alexa = this.alexa();
    if (!alexa) throw adapterError('Alexa ist nicht verbunden.');
    await alexa.say(say, echo);
  }

  findAutomation(id) {
    const automation = this.data.automations.find((entry) => entry.id === id);
    if (!automation) throw notFound('Automation nicht gefunden.');
    return automation;
  }

  async runAutomation(id) {
    const automation = this.findAutomation(id);
    const failed = [];
    const direct = [];
    for (const action of automation.actions) {
      if (action.type !== 'scene') direct.push(action);
      else if (this.findScene(action.id)) failed.push(...(await this.runScene(action.id)).failed);
      else failed.push(action.id);
    }
    failed.push(...(await this.runActions(direct, 'automation')));
    automation.lastRun = new Date(this.clock.now()).toISOString();
    this.log(`Automation „${automation.name}“ ausgeführt${failed.length ? ` (${failed.length} fehlgeschlagen)` : ''}`, 'automation');
    await this.store.save();
    this.emit('structure');
    return { ok: failed.length === 0, failed };
  }

  async command(text) {
    const devices = this.devices();
    const intent = parseIntent(text, { devices, scenes: this.data.scenes });
    if (!intent.ok || (!intent.actions.length && !intent.scene)) return { ok: intent.ok, reply: intent.reply, actions: [] };
    if (intent.scene) {
      const { failed, error } = await this.runScene(intent.scene, 'command');
      const reply = error ? error : failed.length ? `${intent.reply} ${failed.length} Geräte haben nicht reagiert.` : intent.reply;
      return { ok: failed.length === 0, reply, actions: intent.actions };
    }
    const done = [];
    const failed = [];
    for (const action of intent.actions) {
      try {
        await this.set(action.id, action.patch, 'command');
        done.push(action);
      } catch {
        failed.push(devices.find((device) => device.id === action.id)?.name ?? action.id);
      }
    }
    if (!failed.length) {
      const now = this.devices();
      const waiting = now.some((device) => device.pending && done.some((action) => action.id === device.id));
      return { ok: true, reply: waiting ? describeActions(done, now) : intent.reply, actions: done };
    }
    return { ok: false, reply: `${describeActions(done, devices)} Nicht geklappt hat: ${failed.join(', ')}.`.trim(), actions: done };
  }

  async override(id, body) {
    if (!this.device(id)) throw notFound('Gerät nicht gefunden.');
    const patch = validate.validateOverride(body);
    this.data.overrides[id] = { ...this.data.overrides[id], ...patch };
    await this.store.save();
    this.emit('structure');
    return this.device(id);
  }

  lookups() {
    return { findDevice: (id) => this.device(id), findScene: (id) => this.findScene(id), findEcho: (id) => this.alexa()?.echoes.some((echo) => echo.id === id) };
  }

  async changed() {
    await this.store.save();
    this.emit('structure');
  }

  async createScene(body) {
    const scene = { id: newId('scene'), ...validate.validateScene(body, this.lookups()) };
    this.data.scenes.push(scene);
    await this.changed();
    return scene;
  }

  async deleteScene(id) {
    if (!this.findScene(id)) throw notFound('Szene nicht gefunden.');
    this.data.scenes = this.data.scenes.filter((scene) => scene.id !== id);
    await this.changed();
  }

  async createAutomation(body) {
    const automation = { id: newId('auto'), ...validate.validateAutomation(body, this.lookups()), lastRun: null };
    this.data.automations.push(automation);
    await this.changed();
    return automation;
  }

  async updateAutomation(id, body) {
    const existing = this.findAutomation(id);
    const updated = validate.validateAutomationUpdate(existing, body, this.lookups());
    // Editing a demo automation makes it the user's own.
    this.data.automations[this.data.automations.indexOf(existing)] = updated;
    await this.changed();
    return strip(updated);
  }

  async deleteAutomation(id) {
    this.findAutomation(id);
    this.data.automations = this.data.automations.filter((automation) => automation.id !== id);
    await this.changed();
  }

  suggestions() {
    return suggest({
      habits: this.data.habits,
      devices: this.devices(),
      automations: this.data.automations,
      scenes: this.data.scenes,
      now: this.clock.now(),
    });
  }

  checkSuggestions() {
    const key = JSON.stringify(this.suggestions().map((s) => [s.id, s.automation.trigger.at]));
    if (key !== this.lastSuggestions) {
      this.lastSuggestions = key;
      this.emit('structure');
    }
  }

  async acceptSuggestion(id) {
    const suggestion = this.suggestions().find((entry) => entry.id === id);
    if (!suggestion) throw notFound('Vorschlag nicht gefunden.');
    return this.createAutomation(suggestion.automation);
  }

  async dismissSuggestion(id) {
    if (!this.suggestions().some((entry) => entry.id === id)) throw notFound('Vorschlag nicht gefunden.');
    this.data.habits.dismissed = [...this.data.habits.dismissed, id].slice(-200);
    await this.changed();
  }

  publicSource(source) {
    const adapter = this.adapters.get(source.id);
    return {
      id: source.id,
      type: source.type,
      label: source.label,
      url: source.url,
      status: adapter?.status ?? 'connecting',
      ...(adapter?.status === 'error' && adapter.error && { error: adapter.error }),
      deviceCount: adapter?.map.size ?? 0,
      ...(source.type === 'alexa' && { echoes: (adapter?.echoes ?? []).map(({ id, name, online }) => ({ id, name, online })) }),
    };
  }

  async addSource(body) {
    const input = validate.validateSource(body);
    const url = normalizeUrl(input.url);
    if (this.data.sources.some((s) => s.type === input.type && s.url === url)) {
      throw invalid('Diese Quelle ist bereits eingerichtet.');
    }
    const source = { ...input, url, id: newId(input.type), label: LABELS[input.type] };
    return this.install(source);
  }

  async install(source) {
    const adapter = createAdapter(source, this.deps);
    try {
      await adapter.connect();
    } catch (error) {
      await adapter.close();
      await adapter.forget?.().catch(() => {});
      if (error instanceof AppError) throw error;
      throw adapterError('Verbindung fehlgeschlagen.');
    }
    const first = this.data.sources.length === 0;
    this.attach(adapter);
    this.data.sources.push(source);
    if (first) {
      this.data.demo = false;
      await this.stopDemo();
    }
    await this.store.save();
    this.onStructure();
    return this.publicSource(source);
  }

  noAlexaYet() {
    if (this.data.sources.some((source) => source.type === 'alexa')) throw invalid('Alexa ist bereits verbunden.');
  }

  beginAlexa() {
    this.noAlexaYet();
    const { login, url } = beginLogin();
    this.alexaLogin = login;
    return { url };
  }

  async finishAlexa(body) {
    this.noAlexaYet();
    const code = codeFrom(validate.validateLogin(body));
    const login = this.alexaLogin;
    if (!login) throw invalid('Öffne zuerst die Anmeldung bei Amazon.');
    this.alexaLogin = null; // a code works once
    try {
      const token = await finishLogin(login, code, this.deps.fetch);
      return await this.install({ type: 'alexa', url: 'https://alexa.amazon.de', token, id: newId('alexa'), label: LABELS.alexa });
    } catch (error) {
      this.alexaLogin ??= login; // after a network failure the same code may still do
      throw error;
    }
  }

  async pairSource(body) {
    const { url } = validate.validateSource(body, true);
    const normal = normalizeUrl(url);
    const token = await pairHue(normal, this.deps.fetch);
    return this.addSource({ type: 'hue', url: normal, token });
  }

  async removeSource(id) {
    const adapter = this.adapters.get(id);
    if (!this.data.sources.some((source) => source.id === id)) throw notFound('Quelle nicht gefunden.');
    if (adapter) {
      for (const device of adapter.devices()) this.scheduler.forget(device.id);
      adapter.removeAllListeners();
      clearTimeout(this.retries.get(id));
      this.adapters.delete(id);
      await adapter.close();
      if (adapter.forget && !(await adapter.forget().catch(() => false))) {
        this.log('Alexa getrennt. Entferne „Rulla“ bitte auch bei Amazon unter „Inhalte und Geräte“', 'user');
      }
    }
    this.data.sources = this.data.sources.filter((source) => source.id !== id);
    await this.changed();
  }

  homeInfo() {
    const { name, lat, lon } = this.data.home;
    const { sunrise, sunset } = sunTimes(new Date(this.clock.now()), lat, lon);
    return { name, lat, lon, sunrise: sunrise?.toISOString() ?? null, sunset: sunset?.toISOString() ?? null };
  }

  async settings(body) {
    const patch = validate.validateSettings(body);
    if (patch.homeName !== undefined) this.data.home.name = patch.homeName;
    if (patch.lat !== undefined) this.data.home.lat = patch.lat;
    if (patch.lon !== undefined) this.data.home.lon = patch.lon;
    if (patch.demo !== undefined) {
      this.data.demo = patch.demo;
      if (patch.demo) await this.startDemo();
      else await this.stopDemo();
    }
    await this.changed();
    return { home: this.homeInfo(), demo: Boolean(this.demoAdapter) };
  }

  state() {
    return {
      version: this.version,
      home: this.homeInfo(),
      demo: Boolean(this.demoAdapter),
      devices: this.devices(),
      scenes: this.data.scenes.map(strip),
      automations: this.data.automations.map(strip),
      suggestions: this.suggestions(),
      sources: this.data.sources.map((source) => this.publicSource(source)),
      activity: this.activity,
    };
  }

  async close() {
    this.closed = true;
    this.scheduler.stop();
    clearTimeout(this.stateTimer);
    for (const timer of this.retries.values()) clearTimeout(timer);
    await Promise.all(this.allAdapters().map((adapter) => adapter.close()));
    // Never overwrite a file that was not read (failed startup).
    if (this.store.loaded) await this.store.save().catch(() => {});
  }
}
