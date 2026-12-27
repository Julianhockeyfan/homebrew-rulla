import { Adapter } from './base.js';
import { adapterError } from '../errors.js';
import { request } from '../util.js';

export class ShellyAdapter extends Adapter {
  constructor(source, deps) {
    super(source, deps);
    this.gen = 1;
    this.names = {};
    this.label = 'Shelly';
    this.model = '';
    this.uncalibrated = new Set();
  }

  // Without calibration only the end stops are known, so keep the last one while moving.
  coverPosition(local, position, closed, open) {
    if (position >= 0) {
      this.uncalibrated.delete(local);
      return position;
    }
    this.uncalibrated.add(local);
    if (closed) return 0;
    if (open) return 100;
    return this.map.get(this.deviceId(local))?.state.position ?? 0;
  }

  async get(path) {
    const response = await request(this.fetch, `${this.source.url}${path}`);
    if (response.status === 401) throw adapterError('Der Shelly ist passwortgeschützt. Das wird nicht unterstützt.', 'auth');
    if (!response.ok || response.data === null || typeof response.data !== 'object') {
      throw adapterError('Der Shelly konnte die Anfrage nicht ausführen.');
    }
    return response.data;
  }

  part(local, name, type, state, caps = []) {
    return this.device(local, { name, type, state, caps });
  }

  channelName(key, index, count) {
    return this.names[key] || (count > 1 ? `${this.label} ${index + 1}` : this.label);
  }

  async read() {
    const list = [];
    if (this.gen >= 2) {
      const status = await this.get('/rpc/Shelly.GetStatus');
      const keys = Object.keys(status).filter((key) => /^(switch|light|cover):\d+$/.test(key));
      for (const key of keys) {
        const [kind, index] = key.split(':');
        const value = status[key];
        const local = `${kind}-${index}`;
        const name = this.channelName(key, Number(index), keys.length);
        if (kind === 'switch') {
          const state = { on: Boolean(value.output) };
          if (typeof value.apower === 'number') state.power = value.apower;
          list.push(this.part(local, name, 'switch', state, 'power' in state ? ['power'] : []));
        } else if (kind === 'light') {
          const dim = typeof value.brightness === 'number';
          const state = { on: Boolean(value.output), ...(dim && { brightness: value.brightness }) };
          list.push(this.part(local, name, 'light', state, dim ? ['brightness'] : []));
        } else {
          const position = this.coverPosition(local, value.current_pos, value.state === 'closed', value.state === 'open');
          list.push(this.part(local, name, 'cover', { position }));
        }
      }
      return list;
    }
    const status = await this.get('/status');
    const rollers = status.rollers ?? [];
    const relays = rollers.length ? [] : status.relays ?? [];
    // The RGBW2 is driven through /color or /white, depending on its mode.
    const rgbw = this.model === 'SHRGBW2';
    const channel = !rgbw ? 'light' : status.mode === 'white' ? 'white' : 'color';
    const lights = (status.lights ?? []).slice(0, channel === 'color' ? 1 : undefined);
    const count = rollers.length + relays.length + lights.length;
    relays.forEach((relay, i) => {
      const power = status.meters?.[i]?.power;
      const state = { on: Boolean(relay.ison), ...(typeof power === 'number' && { power }) };
      list.push(this.part(`relay-${i}`, this.channelName(`relay-${i}`, i, count), 'switch', state, 'power' in state ? ['power'] : []));
    });
    lights.forEach((light, i) => {
      const level = channel === 'color' ? light.gain : light.brightness;
      const dim = typeof level === 'number';
      const state = { on: Boolean(light.ison), ...(dim && { brightness: level }) };
      const name = this.channelName(`light-${i}`, i, count);
      list.push(this.part(`${channel}-${i}`, name, 'light', state, dim ? ['brightness'] : []));
    });
    rollers.forEach((roller, i) => {
      const stopped = roller.state === 'stop';
      const position = this.coverPosition(
        `roller-${i}`,
        roller.positioning === false ? -1 : roller.current_pos,
        stopped && roller.last_direction === 'close',
        stopped && roller.last_direction === 'open',
      );
      list.push(this.part(`roller-${i}`, this.channelName(`roller-${i}`, i, count), 'cover', { position }));
    });
    return list;
  }

  async connect() {
    this.closed = false;
    const info = await this.get('/shelly');
    if (!info.type && !info.gen) throw adapterError('Unter dieser Adresse antwortet kein Shelly.');
    if (info.auth === true || info.auth_en === true) {
      throw adapterError('Der Shelly ist passwortgeschützt. Das wird nicht unterstützt.', 'auth');
    }
    this.gen = info.gen ?? 1;
    this.model = info.type ?? '';
    this.label = info.name || `Shelly ${info.app ?? info.type ?? ''}`.trim();
    try {
      if (this.gen >= 2) {
        const config = await this.get('/rpc/Shelly.GetConfig');
        for (const [key, value] of Object.entries(config)) if (value?.name) this.names[key] = value.name;
      } else {
        const settings = await this.get('/settings');
        if (settings.name) this.label = settings.name;
        for (const kind of ['relay', 'light', 'roller']) {
          (settings[`${kind}s`] ?? []).forEach((entry, i) => entry?.name && (this.names[`${kind}-${i}`] = entry.name));
        }
      }
    } catch {}
    const list = await this.read();
    if (!list.length) throw adapterError('Dieser Shelly hat keine steuerbaren Kanäle.');
    this.replace(list);
    this.setStatus('ok');
    this.poll(() => this.read(), 5000);
  }

  async set(id, patch) {
    this.require(id);
    const local = this.localId(id);
    const { position } = patch;
    if (position !== undefined && position > 0 && position < 100 && this.uncalibrated.has(local)) {
      throw adapterError('Dieser Rollladen ist nicht kalibriert und kann nur ganz auf oder ganz zu. Bitte zuerst in der Shelly-App kalibrieren.', 'uncalibrated');
    }
    await this.actuate(id, patch, () => this.write(local, patch));
  }

  async write(local, patch) {
    const [kind, index] = local.split('-');
    const params = new URLSearchParams();
    if (this.gen >= 2) {
      params.set('id', index);
      if (patch.on !== undefined) params.set('on', String(patch.on));
      if (patch.brightness !== undefined) params.set('brightness', String(patch.brightness));
      let method = { switch: 'Switch.Set', light: 'Light.Set', cover: 'Cover.GoToPosition' }[kind];
      if (patch.position === 0) method = 'Cover.Close';
      else if (patch.position === 100) method = 'Cover.Open';
      else if (patch.position !== undefined) params.set('pos', String(patch.position));
      await this.get(`/rpc/${method}?${params}`);
    } else {
      if (patch.on !== undefined) params.set('turn', patch.on ? 'on' : 'off');
      if (patch.brightness !== undefined) params.set(kind === 'color' ? 'gain' : 'brightness', String(patch.brightness));
      if (patch.position === 0) params.set('go', 'close');
      else if (patch.position === 100) params.set('go', 'open');
      else if (patch.position !== undefined) {
        params.set('go', 'to_pos');
        params.set('roller_pos', String(patch.position));
      }
      await this.get(`/${kind}/${index}?${params}`);
    }
  }
}
