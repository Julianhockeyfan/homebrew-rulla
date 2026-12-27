import { Adapter, confirmed } from './base.js';
import { adapterError } from '../errors.js';
import { clamp, request, TIMEOUT } from '../util.js';

const CONTACT = ['door', 'window', 'opening', 'garage_door'];
const MOTION = ['motion', 'occupancy'];
const AREA_TEMPLATE = "{% for s in states %}{{ s.entity_id }}\t{{ area_name(s.entity_id) or '' }}\n{% endfor %}";

const CONTROLLABLE = ['light', 'switch', 'climate', 'cover', 'lock'];
const SERVICE_TIMEOUT = 30000;

export function mapEntity(entity, previous) {
  const [domain] = entity.entity_id.split('.');
  const attr = entity.attributes ?? {};
  const value = entity.state;
  if (domain === 'light') {
    const modes = attr.supported_color_modes ?? [];
    const caps = [];
    if (modes.some((mode) => mode !== 'onoff') || typeof attr.brightness === 'number') caps.push('brightness');
    if (modes.includes('color_temp')) caps.push('temp');
    const state = { on: value === 'on' };
    if (typeof attr.brightness === 'number') state.brightness = Math.round((attr.brightness / 255) * 100);
    if (typeof attr.color_temp_kelvin === 'number') state.temp = clamp(Math.round(attr.color_temp_kelvin), 2200, 6500);
    return { type: 'light', caps, state };
  }
  if (domain === 'switch') return { type: 'switch', caps: [], state: { on: value === 'on' } };
  if (domain === 'climate') {
    const target = attr.temperature ?? attr.target_temp_low ?? null;
    return { type: 'climate', caps: [], state: { target, current: attr.current_temperature ?? null, mode: value === 'off' || value === 'unknown' ? 'off' : 'heat' } };
  }
  if (domain === 'cover') {
    const ends = { closed: 0, open: 100 };
    // While moving (or unknown) without a position, keep the last reported one.
    const position = attr.current_position ?? ends[value] ?? previous?.position ?? 0;
    return { type: 'cover', caps: [], state: { position } };
  }
  if (domain === 'lock') {
    // Transitional states do not confirm anything; jammed or unknown is null, neither locked nor unlocked.
    const moving = value === 'locking' || value === 'unlocking';
    const locked = moving ? (previous?.locked ?? null) : value === 'locked' ? true : ['unlocked', 'open', 'opening'].includes(value) ? false : null;
    return { type: 'lock', caps: [], state: { locked } };
  }
  if (domain === 'sensor' && ['temperature', 'humidity', 'power'].includes(attr.device_class)) {
    const number = Number(value);
    if (value === '' || !Number.isFinite(number)) return null;
    return { type: 'sensor', caps: [], state: { kind: attr.device_class, value: number, unit: attr.unit_of_measurement ?? '' } };
  }
  if (domain === 'binary_sensor') {
    const kind = MOTION.includes(attr.device_class) ? 'motion' : CONTACT.includes(attr.device_class) ? 'contact' : null;
    // contact: true means open.
    return kind ? { type: 'sensor', caps: [], state: { kind, value: value === 'on', unit: '' } } : null;
  }
  return null;
}

export class HomeAssistantAdapter extends Adapter {
  constructor(source, deps = {}) {
    super(source, deps);
    this.WebSocket = 'WebSocket' in deps ? deps.WebSocket : globalThis.WebSocket;
    this.meta = new Map();
    this.entities = new Map();
    this.pending = new Map();
    this.nextId = 1;
    this.backoff = deps.backoffMs ?? 1000;
    this.delay = this.backoff;
    this.pingMs = deps.pingMs ?? 30000;
    this.pongMs = deps.pongMs ?? 10000;
    this.serviceMs = deps.serviceMs ?? SERVICE_TIMEOUT;
    this.heatModes = new Map();
  }

  async connect() {
    this.closed = false;
    if (this.WebSocket) await this.openSocket();
    else await this.connectRest();
  }

  toDevice(entity) {
    const id = this.deviceId(entity.entity_id);
    const meta = this.meta.get(entity.entity_id) ?? {};
    if (meta.hidden) return null;
    const known = this.map.get(id);
    const [domain] = entity.entity_id.split('.');
    if (entity.state === 'unavailable') return known ? { ...known, online: false } : null;
    if (entity.state === 'unknown' && !CONTROLLABLE.includes(domain)) return known ? { ...known, online: true } : null;
    if (domain === 'climate' && entity.state !== 'off' && entity.state !== 'unknown') {
      this.heatModes.set(entity.entity_id, entity.state);
    }
    const mapped = mapEntity(entity, known?.state);
    if (!mapped) return null;
    // Home Assistant drops brightness while a light is off; keep the last known value.
    if (mapped.type === 'light' && known) mapped.state = { ...known.state, ...mapped.state };
    return this.device(entity.entity_id, {
      name: entity.attributes?.friendly_name ?? entity.entity_id,
      room: meta.room ?? '',
      ...mapped,
    });
  }

  ingest(states) {
    this.entities = new Map(states.map((entity) => [entity.entity_id, entity]));
    this.replace(states.map((entity) => this.toDevice(entity)).filter(Boolean));
  }

  async rest(path, options = {}) {
    const response = await request(this.fetch, `${this.source.url}${path}`, {
      ...options,
      headers: { authorization: `Bearer ${this.source.token}` },
    });
    if (response.status === 401 || response.status === 403) throw adapterError('Home Assistant lehnt das Token ab.', 'auth');
    if (!response.ok) throw adapterError(`Home Assistant antwortet mit Status ${response.status}.`);
    return response.data;
  }

  async readRest() {
    const states = await this.rest('/api/states');
    if (!Array.isArray(states)) throw adapterError('Unerwartete Antwort. Ist das wirklich Home Assistant?');
    this.entities = new Map(states.map((entity) => [entity.entity_id, entity]));
    return states.map((entity) => this.toDevice(entity)).filter(Boolean);
  }

  async connectRest() {
    try {
      const rows = await this.rest('/api/template', { method: 'POST', body: { template: AREA_TEMPLATE } });
      for (const line of String(rows).split('\n')) {
        const [entity, room] = line.split('\t');
        if (entity && room) this.meta.set(entity.trim(), { room: room.trim() });
      }
    } catch (error) {
      // The template endpoint needs admin rights; the state request below decides whether the token works.
      if (error.code === 'unreachable' || error.code === 'timeout') throw error;
    }
    this.replace(await this.readRest());
    this.setStatus('ok');
    this.poll(() => this.readRest(), 5000);
  }

  openSocket() {
    return new Promise((resolve, reject) => {
      let ready = false;
      let socket;
      try {
        socket = new this.WebSocket(`${this.source.url.replace(/^http/, 'ws')}/api/websocket`);
      } catch {
        reject(adapterError('Home Assistant ist nicht erreichbar.', 'unreachable'));
        return;
      }
      this.socket = socket;
      const fail = (error) => {
        if (ready) return;
        ready = null;
        clearTimeout(timeout);
        this.drop(socket);
        reject(error);
      };
      const timeout = setTimeout(() => fail(adapterError('Zeitüberschreitung bei Home Assistant.', 'unreachable')), TIMEOUT);
      timeout.unref?.();

      socket.addEventListener('message', (event) => {
        let message;
        try {
          message = JSON.parse(event.data);
        } catch {
          return;
        }
        if (message.type === 'auth_required') this.send({ type: 'auth', access_token: this.source.token });
        else if (message.type === 'auth_invalid') fail(adapterError('Home Assistant lehnt das Token ab.', 'auth'));
        else if (message.type === 'auth_ok') {
          this.load().then(
            () => {
              if (ready === null) return;
              ready = true;
              clearTimeout(timeout);
              this.delay = this.backoff;
              this.setStatus('ok');
              this.keepAlive(socket, lost);
              resolve();
            },
            (error) => fail(error),
          );
        } else if (message.type === 'result') {
          const waiter = this.pending.get(message.id);
          if (!waiter) return;
          this.pending.delete(message.id);
          clearTimeout(waiter.timer);
          if (message.success) waiter.resolve(message.result);
          else waiter.reject(adapterError('Home Assistant konnte den Befehl nicht ausführen.'));
        } else if (message.type === 'pong') {
          const waiter = this.pending.get(message.id);
          if (!waiter) return;
          this.pending.delete(message.id);
          clearTimeout(waiter.timer);
          waiter.resolve();
        } else if (message.type === 'event' && message.event?.event_type === 'state_changed') {
          this.onState(message.event.data);
        }
      });
      const lost = () => {
        if (ready === true && this.socket === socket && !this.closed) {
          ready = null;
          this.drop(socket);
          this.setStatus('error', 'Verbindung zu Home Assistant verloren.');
          this.offline();
          this.reconnect();
        } else fail(adapterError('Home Assistant ist nicht erreichbar.', 'unreachable'));
      };
      socket.addEventListener('close', lost);
      socket.addEventListener('error', lost);
    });
  }

  keepAlive(socket, lost) {
    clearInterval(this.pingTimer);
    this.pingTimer = setInterval(() => {
      this.command({ type: 'ping' }, this.pongMs).catch(() => {
        if (this.socket === socket) lost();
      });
    }, this.pingMs);
    this.pingTimer.unref?.();
  }

  drop(socket) {
    if (this.socket === socket) clearInterval(this.pingTimer);
    for (const waiter of this.pending.values()) {
      clearTimeout(waiter.timer);
      waiter.reject(adapterError('Verbindung zu Home Assistant verloren.'));
    }
    this.pending.clear();
    try {
      socket.close();
    } catch {}
  }

  reconnect() {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.openSocket().catch((error) => {
        if (this.closed) return;
        this.setStatus('error', error.message);
        this.reconnect();
      });
    }, this.delay);
    this.timer.unref?.();
    this.delay = Math.min(this.delay * 2, 60000);
  }

  send(message) {
    this.socket.send(JSON.stringify(message));
  }

  command(payload, timeout = TIMEOUT) {
    return new Promise((resolve, reject) => {
      const id = this.nextId++;
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(adapterError('Zeitüberschreitung bei Home Assistant.', 'timeout'));
      }, timeout);
      timer.unref?.();
      this.pending.set(id, { resolve, reject, timer });
      try {
        this.send({ id, ...payload });
      } catch {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(adapterError('Home Assistant ist nicht erreichbar.'));
      }
    });
  }

  async load() {
    const registry = (name) => this.command({ type: `config/${name}_registry/list` }).catch(() => []);
    const [areas, devices, entries] = await Promise.all([registry('area'), registry('device'), registry('entity')]);
    const areaNames = new Map(areas.map((area) => [area.area_id, area.name]));
    const deviceAreas = new Map(devices.map((device) => [device.id, device.area_id]));
    this.meta = new Map(
      entries.map((entry) => [
        entry.entity_id,
        {
          room: areaNames.get(entry.area_id ?? deviceAreas.get(entry.device_id)) ?? '',
          hidden: Boolean(entry.hidden_by || entry.disabled_by || entry.entity_category),
        },
      ]),
    );
    await this.command({ type: 'subscribe_events', event_type: 'state_changed' });
    this.ingest(await this.command({ type: 'get_states' }));
  }

  onState({ entity_id: entityId, new_state: entity }) {
    if (!entity) {
      this.entities.delete(entityId);
      this.dropRequest(this.deviceId(entityId));
      if (this.map.delete(this.deviceId(entityId))) this.emit('structure');
      return;
    }
    this.entities.set(entityId, entity);
    const device = this.toDevice(entity);
    if (device) this.put(device);
  }

  // Service calls block until the device is done, which takes long for some locks and covers.
  service(domain, service, data) {
    if (this.WebSocket) return this.command({ type: 'call_service', domain, service, service_data: data }, this.serviceMs);
    return this.rest(`/api/services/${domain}/${service}`, { method: 'POST', body: data, timeout: this.serviceMs });
  }

  async refresh(entityId) {
    const entity = this.WebSocket
      ? (await this.command({ type: 'get_states' })).find((entry) => entry.entity_id === entityId)
      : await this.rest(`/api/states/${encodeURIComponent(entityId)}`);
    if (entity) this.onState({ entity_id: entityId, new_state: entity });
  }

  // The mode to write, or null when the unit already runs and must keep cooling, auto and so on.
  hvacMode(entityId, wanted) {
    const entity = this.entities.get(entityId);
    if (wanted === 'off') return 'off';
    if (entity && !['off', 'unknown', 'unavailable'].includes(entity.state)) return null;
    const modes = entity?.attributes?.hvac_modes ?? ['off', 'heat'];
    if (modes.includes('heat')) return 'heat';
    const last = this.heatModes.get(entityId);
    return modes.includes(last) ? last : (modes.find((mode) => mode !== 'off') ?? null);
  }

  async set(id, patch) {
    const entityId = this.localId(id);
    await this.actuate(id, patch, async () => {
      try {
        await this.write(entityId, patch);
      } catch (error) {
        if (error.code !== 'timeout') throw error;
        await this.refresh(entityId).catch(() => {});
        const device = this.map.get(id);
        if (!device || !confirmed(device.state, patch)) {
          throw adapterError('Home Assistant hat nicht rechtzeitig geantwortet.', 'timeout');
        }
      }
    });
  }

  async write(entityId, patch) {
    const [domain] = entityId.split('.');
    const attr = this.entities.get(entityId)?.attributes ?? {};
    const data = { entity_id: entityId };
    if (domain === 'light') {
      if (patch.on === false) await this.service('light', 'turn_off', data);
      else {
        if (patch.brightness !== undefined) data.brightness = Math.round((patch.brightness / 100) * 255);
        if (patch.temp !== undefined) data.color_temp_kelvin = patch.temp;
        await this.service('light', 'turn_on', data);
      }
    } else if (domain === 'switch') await this.service('switch', patch.on ? 'turn_on' : 'turn_off', data);
    else if (domain === 'climate') {
      const mode = patch.mode === undefined ? null : this.hvacMode(entityId, patch.mode);
      if (mode) {
        await this.service('climate', 'set_hvac_mode', { ...data, hvac_mode: mode });
        const entity = this.entities.get(entityId);
        if (entity) this.entities.set(entityId, { ...entity, state: mode });
      }
      if (patch.target !== undefined) await this.service('climate', 'set_temperature', { ...data, temperature: patch.target });
    } else if (domain === 'cover') {
      if ((attr.supported_features ?? 4) & 4) await this.service('cover', 'set_cover_position', { ...data, position: patch.position });
      else {
        if (patch.position !== 0 && patch.position !== 100) throw adapterError('Dieser Rollladen kann nur ganz auf oder ganz zu.');
        await this.service('cover', patch.position ? 'open_cover' : 'close_cover', data);
      }
    } else if (domain === 'lock') await this.service('lock', patch.locked ? 'lock' : 'unlock', data);
  }

  async close() {
    await super.close();
    clearInterval(this.pingTimer);
    if (this.socket) this.drop(this.socket);
  }
}
