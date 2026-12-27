import { Adapter } from './base.js';
import { adapterError, AppError } from '../errors.js';
import { clamp, request } from '../util.js';

export const briToPercent = (bri) => clamp(Math.round(bri / 2.54), 1, 100);
export const percentToBri = (percent) => clamp(Math.round(percent * 2.54), 1, 254);
export const miredToKelvin = (mired) => clamp(Math.round(1e6 / mired), 2200, 6500);
export const kelvinToMired = (kelvin) => clamp(Math.round(1e6 / kelvin), 153, 500);

const hueError = (data) => (Array.isArray(data) ? data.find((entry) => entry?.error)?.error : undefined);

export async function pairHue(url, fetchImpl) {
  const response = await request(fetchImpl, `${url}/api`, { method: 'POST', body: { devicetype: 'rulla#app' } });
  const error = hueError(response.data);
  if (error?.type === 101) {
    throw new AppError(409, 'link_button', 'Bitte zuerst den Knopf auf der Hue Bridge drücken und dann erneut koppeln.');
  }
  const token = Array.isArray(response.data) ? response.data[0]?.success?.username : undefined;
  if (!token) throw adapterError('Koppeln mit der Hue Bridge fehlgeschlagen.');
  return token;
}

export class HueAdapter extends Adapter {
  async api(path, options) {
    const response = await request(
      this.fetch,
      `${this.source.url}/api/${encodeURIComponent(this.source.token)}${path}`,
      options,
    );
    const error = hueError(response.data);
    if (error?.type === 1) throw adapterError('Die Hue Bridge lehnt das Token ab.', 'auth');
    if (!response.ok || error || response.data === null || typeof response.data !== 'object') {
      throw adapterError('Die Hue Bridge konnte die Anfrage nicht ausführen.');
    }
    return response.data;
  }

  async read() {
    const [lights, groups, sensors] = await Promise.all([this.api('/lights'), this.api('/groups'), this.api('/sensors')]);
    const rooms = new Map();
    for (const group of Object.values(groups)) {
      if (group.type !== 'Room') continue;
      for (const light of group.lights ?? []) rooms.set(`light-${light}`, group.name);
      for (const sensor of group.sensors ?? []) rooms.set(`sensor-${sensor}`, group.name);
    }
    const list = [];
    for (const [key, light] of Object.entries(lights)) {
      const local = `light-${key}`;
      const state = light.state ?? {};
      const common = { name: light.name, room: rooms.get(local) ?? '', online: state.reachable !== false };
      if (/plug/i.test(light.type ?? '')) {
        list.push(this.device(local, { ...common, type: 'switch', state: { on: Boolean(state.on) } }));
        continue;
      }
      const caps = [];
      const out = { on: Boolean(state.on) };
      if (typeof state.bri === 'number') {
        caps.push('brightness');
        out.brightness = briToPercent(state.bri);
      }
      if (typeof state.ct === 'number' && state.ct > 0) {
        caps.push('temp');
        out.temp = miredToKelvin(state.ct);
      }
      list.push(this.device(local, { ...common, type: 'light', caps, state: out }));
    }
    // A motion sensor exposes several resources sharing one MAC prefix.
    const mac = (sensor) => String(sensor.uniqueid ?? '').split('-')[0];
    const names = new Map(
      Object.values(sensors).filter((s) => s.type === 'ZLLPresence').map((s) => [mac(s), s.name]),
    );
    for (const [key, sensor] of Object.entries(sensors)) {
      const local = `sensor-${key}`;
      const common = { room: rooms.get(local) ?? '', online: sensor.config?.reachable !== false, type: 'sensor' };
      if (sensor.type === 'ZLLTemperature' && typeof sensor.state?.temperature === 'number') {
        const name = `Temperatur ${names.get(mac(sensor)) ?? sensor.name}`;
        list.push(this.device(local, { ...common, name, state: { kind: 'temperature', value: sensor.state.temperature / 100, unit: '°C' } }));
      } else if (sensor.type === 'ZLLPresence') {
        list.push(this.device(local, { ...common, name: sensor.name, state: { kind: 'motion', value: Boolean(sensor.state?.presence), unit: '' } }));
      }
    }
    return list;
  }

  async connect() {
    this.closed = false;
    this.replace(await this.read());
    this.setStatus('ok');
    this.poll(() => this.read(), 3000);
  }

  async set(id, patch) {
    this.require(id);
    const local = this.localId(id);
    const body = {};
    if (patch.on !== undefined) body.on = patch.on;
    if (patch.brightness !== undefined) body.bri = percentToBri(patch.brightness);
    if (patch.temp !== undefined) body.ct = kelvinToMired(patch.temp);
    await this.api(`/lights/${encodeURIComponent(local.replace('light-', ''))}/state`, { method: 'PUT', body });
    this.apply(id, patch);
  }
}
