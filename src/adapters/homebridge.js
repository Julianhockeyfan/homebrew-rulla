import { Adapter } from './base.js';
import { adapterError } from '../errors.js';
import { clamp, request } from '../util.js';

const INSECURE =
  'Homebridge gibt die Geräte nicht frei. Bitte in Homebridge den „Insecure Mode“ aktivieren (Einstellungen der Homebridge UI) und neu starten.';

export function mapAccessory(accessory) {
  const values = accessory.values ?? {};
  const has = (key) => values[key] !== undefined;
  switch (accessory.type) {
    case 'Lightbulb': {
      const state = { on: Boolean(values.On) };
      const caps = [];
      if (has('Brightness')) {
        caps.push('brightness');
        state.brightness = values.Brightness;
      }
      if (has('ColorTemperature') && values.ColorTemperature > 0) {
        caps.push('temp');
        state.temp = clamp(Math.round(1e6 / values.ColorTemperature), 2200, 6500);
      }
      return { type: 'light', caps, state };
    }
    case 'Switch':
    case 'Outlet':
      return { type: 'switch', caps: [], state: { on: Boolean(values.On) } };
    case 'Thermostat':
      return {
        type: 'climate',
        caps: [],
        state: {
          target: values.TargetTemperature ?? null,
          current: values.CurrentTemperature ?? null,
          mode: values.TargetHeatingCoolingState === 0 ? 'off' : 'heat',
        },
      };
    case 'WindowCovering':
      return { type: 'cover', caps: [], state: { position: values.CurrentPosition ?? values.TargetPosition ?? 0 } };
    case 'LockMechanism':
      return { type: 'lock', caps: [], state: { locked: { 0: false, 1: true }[values.LockCurrentState] ?? null } };
    case 'TemperatureSensor':
      return { type: 'sensor', caps: [], state: { kind: 'temperature', value: values.CurrentTemperature, unit: '°C' } };
    case 'HumiditySensor':
      return { type: 'sensor', caps: [], state: { kind: 'humidity', value: values.CurrentRelativeHumidity, unit: '%' } };
    case 'MotionSensor':
      return { type: 'sensor', caps: [], state: { kind: 'motion', value: Boolean(values.MotionDetected), unit: '' } };
    case 'ContactSensor':
      return { type: 'sensor', caps: [], state: { kind: 'contact', value: values.ContactSensorState === 1, unit: '' } };
    default:
      return null;
  }
}

export class HomebridgeAdapter extends Adapter {
  constructor(source, deps) {
    super(source, deps);
    this.token = null;
    this.rooms = new Map();
    this.thermostats = new Map();
  }

  track(accessory) {
    const characteristic = (accessory.serviceCharacteristics ?? []).find((c) => c.type === 'TargetHeatingCoolingState');
    const range = [0, 1, 2, 3].filter((v) => v >= (characteristic?.minValue ?? 0) && v <= (characteristic?.maxValue ?? 3));
    const mode = accessory.values?.TargetHeatingCoolingState;
    const last = mode || this.thermostats.get(accessory.uniqueId)?.last;
    this.thermostats.set(accessory.uniqueId, { mode, last, valid: characteristic?.validValues ?? range });
  }

  // The value to write, or null when the thermostat already runs in some mode.
  heatingState(local, wanted) {
    if (wanted === 'off') return 0;
    const { mode, last, valid = [0, 1] } = this.thermostats.get(local) ?? {};
    if (mode) return null;
    if (valid.includes(1)) return 1;
    return valid.includes(last) ? last : (valid.find((value) => value !== 0) ?? null);
  }

  async login() {
    const { username, password, url } = this.source;
    const response = await request(this.fetch, `${url}/api/auth/login`, { method: 'POST', body: { username, password } });
    if (!response.ok || !response.data?.access_token) {
      if (response.status === 412) throw adapterError('Zwei-Faktor-Anmeldung wird nicht unterstützt.', 'auth');
      throw adapterError('Anmeldung bei Homebridge fehlgeschlagen. Bitte Benutzername und Passwort prüfen.', 'auth');
    }
    this.token = response.data.access_token;
  }

  async api(path, options = {}) {
    if (!this.token) await this.login();
    const send = () =>
      request(this.fetch, `${this.source.url}${path}`, { ...options, headers: { authorization: `Bearer ${this.token}` } });
    let response = await send();
    if (response.status === 401) {
      await this.login();
      response = await send();
    }
    return response;
  }

  async read() {
    const response = await this.api('/api/accessories');
    const insecure = /insecure/i.test(JSON.stringify(response.data?.message ?? ''));
    if (insecure || response.status === 400 || response.status === 403) throw adapterError(INSECURE, 'insecure_mode');
    if (!response.ok || !Array.isArray(response.data)) {
      throw adapterError(`Homebridge antwortet mit Status ${response.status}.`);
    }
    // Config UI X answers load errors with an empty list; that must not delete known devices.
    if (!response.data.length) {
      throw adapterError(
        this.map.size
          ? 'Homebridge liefert gerade keine Geräte.'
          : 'Homebridge liefert keine Geräte. Bitte prüfen, ob in Homebridge der „Insecure Mode“ aktiviert ist, und Homebridge neu starten.',
        'empty',
      );
    }
    return response.data.flatMap((accessory) => {
      if (accessory.type === 'Thermostat') this.track(accessory);
      const mapped = mapAccessory(accessory);
      if (!mapped || !accessory.uniqueId) return [];
      return this.device(accessory.uniqueId, {
        name: accessory.serviceName || accessory.humanType || accessory.type,
        room: this.rooms.get(accessory.uniqueId) ?? '',
        ...mapped,
      });
    });
  }

  async connect() {
    this.closed = false;
    await this.login();
    try {
      const layout = await this.api('/api/accessories/layout');
      for (const room of layout.ok && Array.isArray(layout.data) ? layout.data : []) {
        if (room.name === 'Default Room') continue;
        for (const service of room.services ?? []) this.rooms.set(service.uniqueId, room.name);
      }
    } catch {}
    this.replace(await this.read());
    this.setStatus('ok');
    this.poll(() => this.read(), 5000);
  }

  async write(local, characteristicType, value) {
    const response = await this.api(`/api/accessories/${encodeURIComponent(local)}`, {
      method: 'PUT',
      body: { characteristicType, value },
    });
    if (!response.ok) throw adapterError('Homebridge konnte den Befehl nicht ausführen.');
  }

  async set(id, patch) {
    const device = this.require(id);
    await this.actuate(id, patch, () => this.send(device, this.localId(id), patch));
  }

  async send(device, local, patch) {
    if (device.type === 'light' || device.type === 'switch') {
      if (patch.on !== undefined) await this.write(local, 'On', patch.on);
      if (patch.brightness !== undefined) await this.write(local, 'Brightness', patch.brightness);
      if (patch.temp !== undefined) await this.write(local, 'ColorTemperature', clamp(Math.round(1e6 / patch.temp), 140, 500));
    } else if (device.type === 'climate') {
      const mode = patch.mode === undefined ? null : this.heatingState(local, patch.mode);
      if (mode !== null) {
        await this.write(local, 'TargetHeatingCoolingState', mode);
        const known = this.thermostats.get(local);
        if (known) this.thermostats.set(local, { ...known, mode, last: mode || known.last });
      }
      if (patch.target !== undefined) await this.write(local, 'TargetTemperature', patch.target);
    } else if (device.type === 'cover') await this.write(local, 'TargetPosition', patch.position);
    else if (device.type === 'lock') await this.write(local, 'LockTargetState', patch.locked ? 1 : 0);
  }
}
