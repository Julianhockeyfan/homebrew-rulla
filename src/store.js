import { chmod, mkdir, open, readFile, rename, unlink } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';

export function defaultConfigDir(env = process.env) {
  if (env.RULLA_CONFIG_DIR) return path.resolve(env.RULLA_CONFIG_DIR);
  const base = env.XDG_CONFIG_HOME || path.join(homedir(), '.config');
  return path.join(base, 'rulla');
}

export const configFile = (dir = defaultConfigDir()) => path.join(dir, 'config.json');

const defaults = () => ({
  version: 1,
  home: { name: 'Mein Zuhause', lat: 52.52, lon: 13.405 },
  demo: null,
  demoSeeded: false,
  sources: [],
  overrides: {},
  scenes: [],
  automations: [],
  habits: { events: [], dismissed: [] },
});

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

function withDefaults(raw) {
  const data = { ...defaults(), ...raw };
  const base = defaults();
  data.home = { ...base.home, ...(isObject(raw.home) ? raw.home : {}) };
  data.habits = { ...base.habits, ...(isObject(raw.habits) ? raw.habits : {}) };
  for (const key of ['sources', 'scenes', 'automations']) if (!Array.isArray(data[key])) data[key] = [];
  if (!isObject(data.overrides)) data.overrides = {};
  return data;
}

export class Store {
  constructor(dir = defaultConfigDir()) {
    this.dir = dir;
    this.file = configFile(dir);
    this.data = defaults();
    this.queue = Promise.resolve();
    this.backup = null;
    this.soon = null;
    this.loaded = false;
  }

  // Coalesces frequent writes; `save` flushes them.
  saveSoon(delay = 300) {
    if (this.soon) return;
    this.soon = setTimeout(() => this.save().catch((error) => console.error('Speichern fehlgeschlagen:', error.code)), delay);
    this.soon.unref?.();
  }

  async load() {
    const data = await this.#read();
    this.loaded = true;
    return data;
  }

  async #read() {
    await mkdir(this.dir, { recursive: true, mode: 0o700 });
    await chmod(this.dir, 0o700).catch(() => {});
    let text;
    try {
      text = await readFile(this.file, 'utf8');
    } catch (error) {
      if (error.code === 'ENOENT') return this.data;
      throw error;
    }
    try {
      const raw = JSON.parse(text);
      if (!isObject(raw)) throw new Error('not an object');
      this.data = withDefaults(raw);
      await chmod(this.file, 0o600).catch(() => {});
    } catch {
      this.backup = `${this.file}.corrupt-${new Date().toISOString().replace(/[:.]/g, '-')}`;
      await rename(this.file, this.backup);
    }
    return this.data;
  }

  // Mutates in memory immediately; the returned promise resolves once it is on disk.
  update(mutate) {
    const result = mutate?.(this.data);
    return this.save().then(() => result);
  }

  save() {
    clearTimeout(this.soon);
    this.soon = null;
    const next = this.queue.then(() => this.#write());
    this.queue = next.catch(() => {});
    return next;
  }

  async #write() {
    const temp = `${this.file}.${process.pid}.tmp`;
    const handle = await open(temp, 'w', 0o600);
    try {
      await handle.writeFile(JSON.stringify(this.data, null, 2));
      await handle.sync();
    } finally {
      await handle.close();
    }
    await chmod(temp, 0o600).catch(() => {});
    for (let attempt = 0; ; attempt++) {
      try {
        await rename(temp, this.file);
        return;
      } catch (error) {
        // Windows may briefly lock the target (antivirus, indexer).
        if (attempt >= 5 || !['EPERM', 'EACCES', 'EBUSY'].includes(error.code)) {
          await unlink(temp).catch(() => {});
          throw error;
        }
        await new Promise((resolve) => setTimeout(resolve, 20 * (attempt + 1)));
      }
    }
  }
}
