import { EventEmitter } from 'node:events';
import { isDeepStrictEqual } from 'node:util';
import { notFound } from '../errors.js';

// Covers may stop a step short of the requested position.
export const confirmed = (state, patch) =>
  Object.entries(patch).every(([key, value]) =>
    key === 'position' ? Math.abs(state[key] - value) <= 2 : state[key] === value,
  );

export class Adapter extends EventEmitter {
  constructor(source, deps = {}) {
    super();
    this.id = source.id;
    this.source = source;
    this.fetch = deps.fetch ?? globalThis.fetch;
    this.pollMs = deps.pollMs;
    this.map = new Map();
    this.status = 'connecting';
    this.error = undefined;
    this.closed = false;
    this.writes = 0;
    this.requested = new Map();
    this.pendingMs = deps.pendingMs ?? 60000;
    this.timer = null;
  }

  deviceId(local) {
    return `${this.id}:${local}`;
  }

  localId(id) {
    return id.slice(this.id.length + 1);
  }

  device(local, fields) {
    return { id: this.deviceId(local), source: this.id, room: '', caps: [], online: true, ...fields };
  }

  devices() {
    return [...this.map.values()];
  }

  require(id) {
    const device = this.map.get(id);
    if (!device) throw notFound('Gerät nicht gefunden.');
    return device;
  }

  // `state` stays what the device reports; an unconfirmed request travels in `pending`.
  settle({ pending, ...device }) {
    const request = this.requested.get(device.id);
    if (!request) return device;
    if (device.online && confirmed(device.state, request.patch)) {
      this.dropRequest(device.id);
      return device;
    }
    return { ...device, pending: request.patch };
  }

  dropRequest(id, request = this.requested.get(id), publish = false) {
    if (!request || this.requested.get(id) !== request) return;
    clearTimeout(request.timer);
    this.requested.delete(id);
    if (publish && this.map.has(id)) this.put(this.map.get(id));
  }

  async actuate(id, patch, send) {
    const { type } = this.require(id);
    if (type !== 'lock' && type !== 'cover') {
      await send();
      this.apply(id, patch);
      return;
    }
    this.dropRequest(id);
    const request = { patch };
    request.timer = setTimeout(() => this.dropRequest(id, request, true), this.pendingMs);
    request.timer.unref?.();
    this.requested.set(id, request);
    this.writes++;
    this.put(this.map.get(id));
    try {
      await send();
    } catch (error) {
      this.dropRequest(id, request, true);
      throw error;
    }
  }

  put(reported) {
    const device = this.settle(reported);
    const old = this.map.get(device.id);
    this.map.set(device.id, device);
    if (!old) this.emit('structure');
    else if (!isDeepStrictEqual(old, device)) this.emit('change', device);
  }

  replace(list) {
    const ids = new Set(list.map((device) => device.id));
    let structural = false;
    for (const id of [...this.map.keys()]) {
      if (!ids.has(id)) {
        this.map.delete(id);
        this.dropRequest(id);
        structural = true;
      }
    }
    const changed = [];
    for (const reported of list) {
      const device = this.settle(reported);
      const old = this.map.get(device.id);
      this.map.set(device.id, device);
      if (!old) structural = true;
      else if (!isDeepStrictEqual(old, device)) changed.push(device);
    }
    if (structural) this.emit('structure');
    for (const device of changed) this.emit('change', device);
  }

  apply(id, patch) {
    const device = this.require(id);
    this.writes++;
    this.put({ ...device, state: { ...device.state, ...patch } });
  }

  setStatus(status, error) {
    if (this.status === status && this.error === error) return;
    this.status = status;
    this.error = error;
    this.emit('status');
  }

  offline() {
    for (const device of this.devices()) this.put({ ...device, online: false });
  }

  poll(read, interval) {
    const base = this.pollMs ?? interval;
    let delay = base;
    const tick = async () => {
      const writes = this.writes;
      try {
        const list = await read();
        if (this.closed) return;
        // Discard a reading that raced with a command.
        if (writes === this.writes) this.replace(list);
        this.setStatus('ok');
        delay = base;
      } catch (error) {
        if (this.closed) return;
        this.setStatus('error', error.message);
        this.offline();
        delay = Math.min(delay * 2, 60000);
      }
      schedule();
    };
    const schedule = () => {
      this.timer = setTimeout(tick, delay);
      this.timer.unref?.();
    };
    schedule();
  }

  async connect() {}

  async set() {}

  async close() {
    this.closed = true;
    clearTimeout(this.timer);
    for (const id of [...this.requested.keys()]) this.dropRequest(id);
  }
}
