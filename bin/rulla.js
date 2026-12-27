#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { mkdir, stat, writeFile } from 'node:fs/promises';
import { isIP } from 'node:net';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { dropCarKey, ensureCarKey } from '../src/car.js';
import { bracket, discover, isLoopback, lanAddresses, localServer } from '../src/client.js';
import { createServer, VERSION } from '../src/server.js';
import { ensureKey, updateServerSettings } from '../src/settings.js';
import { configFile, defaultConfigDir } from '../src/store.js';
import { fold } from '../src/util.js';

const HELP = `Rulla ${VERSION} – lokale Smart-Home-Steuerung

Verwendung:
  rulla serve [--port 4663] [--host 127.0.0.1] [--open]   Server starten
  rulla status                                            Überblick anzeigen
  rulla devices                                           Geräte auflisten
  rulla set <Gerät oder ID> <schlüssel=wert…>             z. B. set Stehlampe on=true brightness=40
  rulla scene <Name>                                      Szene ausführen
  rulla ask "<Text>"                                      z. B. ask "Licht im Flur an"
  rulla config                                            Pfad der Konfiguration
  rulla config host <Adresse>                             Dauerhaft lauschen auf (z. B. 0.0.0.0)
  rulla config port <n>                                   Dauerhafter Port
  rulla key                                               Adressen mit Zugangsschlüssel anzeigen
  rulla auto <USB-Stick>                                  Zugang für die Volvo-App auf den Stick schreiben
  rulla auto aus                                          Zugang des Autos sperren
  rulla --version | --help

Umgebung: RULLA_URL, RULLA_KEY (sonst aus der lokalen Konfiguration), RULLA_CONFIG_DIR`;

class CliError extends Error {}

let connection;

async function api(route, body) {
  const { url, key } = await (connection ??= discover(defaultConfigDir()));
  let response;
  try {
    response = await fetch(`${url}${route}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        ...(body !== undefined && { 'content-type': 'application/json' }),
        ...(key && { authorization: `Bearer ${key}` }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      redirect: 'error',
      // Slow locks and covers may take up to 30 s to answer.
      signal: AbortSignal.timeout(45000),
    });
  } catch {
    throw new CliError(`Rulla ist unter ${url} nicht erreichbar. Starte den Server mit „rulla serve“ oder setze RULLA_URL.`);
  }
  const data = await response.json().catch(() => null);
  if (!response.ok || !data) throw new CliError(data?.error?.message ?? `Der Server antwortet mit Status ${response.status}.`);
  return data;
}

function openBrowser(url) {
  const [command, args] =
    process.platform === 'darwin' ? ['open', [url]]
      : process.platform === 'win32' ? ['rundll32', ['url.dll,FileProtocolHandler', url]]
        : ['xdg-open', [url]];
  const child = spawn(command, args, { stdio: 'ignore', detached: true });
  child.on('error', () => console.log('Der Browser konnte nicht geöffnet werden.'));
  child.unref();
}

function parsePort(value, min = 1) {
  const port = Number(value);
  if (!/^\d+$/.test(String(value)) || port < min || port > 65535) throw new CliError('Ungültiger Port.');
  return port;
}

function parseHost(value) {
  const host = String(value).replace(/^\[(.*)\]$/, '$1');
  if (!isIP(host) && !/^[a-z0-9]([a-z0-9.-]{0,251}[a-z0-9])?$/i.test(host)) throw new CliError('Ungültige Adresse.');
  return host;
}

async function serve(options) {
  const dir = defaultConfigDir();
  const { settings } = await localServer(dir);
  const port = parsePort(options.port ?? settings.port ?? 4663, 0);
  const app = await createServer({ port, host: parseHost(options.host ?? settings.host ?? '127.0.0.1'), configDir: dir });
  const url = app.accessKey ? `${app.url}/?key=${app.accessKey}` : app.url;
  console.log(`Rulla läuft: ${url}`);
  if (app.hub.store.backup) console.log(`Die Konfiguration war beschädigt und wurde gesichert: ${app.hub.store.backup}`);
  if (options.open) openBrowser(url);
  const stop = () => app.close().then(() => process.exit(0), () => process.exit(1));
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
}

const pairs = (object) =>
  Object.entries(object)
    .map(([key, value]) => `${key}=${value}`)
    .join(' ');

const stateText = (device) => `${pairs(device.state)}${device.pending ? ` (angefordert: ${pairs(device.pending)})` : ''}`;

function pick(items, query, label) {
  const exact = items.filter((item) => item.id === query);
  const found = exact.length ? exact : items.filter((item) => fold(item.name) === fold(query));
  if (found.length === 1) return found[0];
  if (!found.length) throw new CliError(`${label} „${query}“ nicht gefunden.`);
  throw new CliError(`„${query}“ ist nicht eindeutig. Bitte die ID verwenden:\n${found.map((i) => `  ${i.id}`).join('\n')}`);
}

function parsePatch(pairs) {
  const patch = {};
  for (const pair of pairs) {
    const match = /^([a-z]+)=(.+)$/i.exec(pair);
    if (!match) throw new CliError(`Ungültige Angabe „${pair}“. Erwartet wird schlüssel=wert.`);
    const [, key, raw] = match;
    const word = raw.toLowerCase();
    if (['true', 'an', 'on', 'ja'].includes(word)) patch[key] = true;
    else if (['false', 'aus', 'off', 'nein'].includes(word)) patch[key] = false;
    else patch[key] = Number.isFinite(Number(raw)) ? Number(raw) : raw;
  }
  // "mode=off" is a mode name, not a boolean.
  if ('mode' in patch) patch.mode = patch.mode === false ? 'off' : patch.mode;
  return patch;
}

const commands = {
  async status() {
    const state = await api('/api/state');
    const on = state.devices.filter((d) => d.type === 'light' && d.state.on).length;
    console.log(`${state.home.name}${state.demo ? ' (Demo)' : ''} – Rulla ${state.version}`);
    console.log(`${state.devices.length} Geräte, ${on} ${on === 1 ? 'Licht' : 'Lichter'} an, ${state.scenes.length} Szenen, ${state.automations.length} Automationen`);
    for (const source of state.sources) console.log(`${source.label}: ${source.status}${source.error ? ` (${source.error})` : ''}`);
  },
  async devices() {
    const { devices } = await api('/api/state');
    for (const device of [...devices].sort((a, b) => a.room.localeCompare(b.room, 'de'))) {
      console.log(`${(device.room || '-').padEnd(16)} ${device.name.padEnd(26)} ${stateText(device)}${device.online ? '' : ' (offline)'}  [${device.id}]`);
    }
  },
  async set([query, ...pairs]) {
    if (!query || !pairs.length) throw new CliError('Verwendung: rulla set <Gerät> <schlüssel=wert…>');
    const patch = parsePatch(pairs);
    const { devices } = await api('/api/state');
    const target = pick(devices, query, 'Gerät');
    const { device } = await api(`/api/devices/${encodeURIComponent(target.id)}/set`, patch);
    console.log(`${device.name}: ${stateText(device)}`);
  },
  async scene(args) {
    if (!args.length) throw new CliError('Verwendung: rulla scene <Name>');
    const { scenes } = await api('/api/state');
    const scene = pick(scenes, args.join(' '), 'Szene');
    const result = await api(`/api/scenes/${encodeURIComponent(scene.id)}/run`, {});
    if (!result.ok) throw new CliError(`Nicht erreicht: ${result.failed.join(', ')}`);
    console.log(`Szene „${scene.name}“ ausgeführt.`);
  },
  async ask(args) {
    if (!args.length) throw new CliError('Verwendung: rulla ask "<Text>"');
    const result = await api('/api/command', { text: args.join(' ') });
    console.log(result.reply);
    if (!result.ok) process.exitCode = 1;
  },
  async config([name, value, ...rest]) {
    if (name === undefined) return console.log(configFile());
    if (!['host', 'port'].includes(name) || value === undefined || rest.length) {
      throw new CliError('Verwendung: rulla config [host <Adresse> | port <n>]');
    }
    const parsed = name === 'host' ? parseHost(value) : parsePort(value);
    await updateServerSettings(defaultConfigDir(), (settings) => (settings[name] = parsed));
    console.log(`Gespeichert: ${name} = ${parsed}. Bitte Rulla neu starten (als Dienst: „brew services restart rulla“).`);
    if (name === 'host' && !isLoopback(parsed)) console.log('Die Adresse mit Zugangsschlüssel zeigt „rulla key“.');
  },
  async key() {
    const dir = defaultConfigDir();
    const { host, port } = await localServer(dir);
    if (isLoopback(host)) {
      console.log('Rulla ist nur auf diesem Rechner erreichbar, es ist kein Zugangsschlüssel nötig.');
      console.log('Für den Zugriff im Netzwerk: „rulla config host 0.0.0.0“ und Rulla neu starten.');
      return;
    }
    const key = await ensureKey(dir);
    for (const address of lanAddresses(host)) console.log(`http://${bracket(address)}:${port}/?key=${key}`);
  },
  async auto([target, ...rest]) {
    if (!target || rest.length) throw new CliError('Verwendung: rulla auto <Ordner des USB-Sticks> | rulla auto aus');
    const dir = defaultConfigDir();
    if (target === 'aus') {
      await dropCarKey(dir);
      return console.log('Der Zugang des Autos ist gesperrt.');
    }
    const { host, port } = await localServer(dir);
    if (isLoopback(host)) {
      throw new CliError('Rulla ist nur auf diesem Rechner erreichbar. Zuerst „rulla config host 0.0.0.0“ ausführen und Rulla neu starten.');
    }
    const addresses = lanAddresses(host).filter((address) => isIP(address) === 4 && !isLoopback(address));
    const more = addresses.splice(4);
    if (!addresses.length) throw new CliError('Dieser Rechner hat gerade keine IPv4-Adresse im Heimnetz.');
    if (!(await stat(target).catch(() => null))?.isDirectory()) throw new CliError(`„${target}“ ist kein vorhandener Ordner.`);
    const folder = path.join(target, 'Rulla');
    await mkdir(folder, { recursive: true });
    const lines = [...addresses.map((address) => `address = ${address}`), `port = ${port}`, `key = ${await ensureCarKey(dir)}`];
    await writeFile(path.join(folder, 'settings.txt'), `${lines.join('\r\n')}\r\n`);
    console.log(`Geschrieben: ${path.join(folder, 'settings.txt')}`);
    console.log(`Adresse: ${addresses.join(', ')}, Port ${port}`);
    if (more.length) console.log(`Nicht aufgenommen, es passen nur vier: ${more.join(', ')}. Fehlt die richtige, trage sie in der Datei ein.`);
    console.log('Stick ins Auto stecken und Rulla öffnen. Danach die Datei vom Stick löschen: Sie enthält den Schlüssel.');
  },
};

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      port: { type: 'string' }, host: { type: 'string' }, open: { type: 'boolean' },
      version: { type: 'boolean', short: 'v' }, help: { type: 'boolean', short: 'h' },
    },
  });
  const [command, ...args] = positionals;
  if (values.version) return console.log(VERSION);
  if (values.help || !command || command === 'help') return console.log(HELP);
  if (command === 'serve') return serve(values);
  if (!Object.hasOwn(commands, command)) throw new CliError(`Unbekannter Befehl „${command}“.\n\n${HELP}`);
  return commands[command](args);
}

main().catch((error) => {
  if (error.code?.startsWith?.('ERR_PARSE_ARGS')) console.error('Unbekannte Option. Siehe „rulla --help“.');
  else console.error(error.message);
  process.exitCode = 1;
});
