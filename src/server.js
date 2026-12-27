import { createHash, timingSafeEqual } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import http from 'node:http';
import { isIP } from 'node:net';
import { hostname } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { carKey, carScene, carSet, carState } from './car.js';
import { bracket, isLoopback, lanAddresses } from './client.js';
import { AppError, invalid } from './errors.js';
import { acquireLock } from './lock.js';
import { ensureKey } from './settings.js';
import { Hub } from './hub.js';
import { defaultConfigDir, Store } from './store.js';
import { isObject } from './validate.js';

const root = fileURLToPath(new URL('..', import.meta.url));
export const VERSION = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8')).version;

const BODY_LIMIT = 64 * 1024;
const COOKIE = 'rulla_key';
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.ico': 'image/x-icon', '.woff2': 'font/woff2',
  '.webmanifest': 'application/manifest+json', '.txt': 'text/plain; charset=utf-8',
};
const SECURITY = {
  'content-security-policy':
    "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'",
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
};

const digest = (value) => createHash('sha256').update(String(value)).digest();
const sameKey = (a, b) => timingSafeEqual(digest(a), digest(b));

function send(res, status, body, headers = {}) {
  res.writeHead(status, { ...SECURITY, ...headers });
  res.end(body);
}

const json = (res, status, data) => {
  const body = Buffer.from(JSON.stringify(data));
  // With a length the answer is not chunked, which the client in the car does not read.
  send(res, status, body, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'content-length': body.length });
};

const fail = (res, status, code, message) => json(res, status, { error: { code, message } });

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let over = Number(req.headers['content-length']) > BODY_LIMIT;
    const tooLarge = () => new AppError(413, 'too_large', 'Die Anfrage ist zu groß.');
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > BODY_LIMIT) over = true;
      // Keep draining so the client still receives the 413.
      if (!over) chunks.push(chunk);
    });
    req.on('end', () => (over ? reject(tooLarge()) : resolve(Buffer.concat(chunks).toString('utf8'))));
    req.on('error', reject);
  });
}

async function parseJson(req) {
  const text = await readBody(req);
  if (!text) return undefined;
  if (!/^application\/json\s*(;|$)/i.test(req.headers['content-type'] ?? '')) {
    throw new AppError(415, 'content_type', 'Der Inhaltstyp muss application/json sein.');
  }
  try {
    return JSON.parse(text);
  } catch {
    throw invalid('Ungültiges JSON.');
  }
}

async function serveStatic(req, res, publicDir, pathname) {
  let decoded;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return fail(res, 400, 'invalid', 'Ungültiger Pfad.');
  }
  if (decoded.includes('\0') || decoded.split(/[\\/]/).includes('..')) return fail(res, 404, 'not_found', 'Nicht gefunden.');
  let file = path.join(publicDir, decoded);
  if (file !== publicDir && !file.startsWith(publicDir + path.sep)) return fail(res, 404, 'not_found', 'Nicht gefunden.');
  let content;
  try {
    if ((await stat(file)).isDirectory()) file = path.join(file, 'index.html');
    content = await readFile(file);
  } catch {
    return fail(res, 404, 'not_found', 'Nicht gefunden.');
  }
  const etag = `"${createHash('sha1').update(content).digest('base64url')}"`;
  const headers = {
    'content-type': MIME[path.extname(file).toLowerCase()] ?? 'application/octet-stream',
    'cache-control': 'no-cache',
    etag,
  };
  if (req.headers['if-none-match'] === etag) return send(res, 304, undefined, headers);
  return send(res, 200, req.method === 'HEAD' ? undefined : content, headers);
}

// Each route: method, path pattern, handler(hub, params, body).
const ROUTES = [
  ['GET', 'state', (hub) => hub.state()],
  ['GET', 'health', (hub) => ({ ok: true, version: hub.version })],
  ['POST', 'devices/:id/set', async (hub, [id], body) => ({ device: await hub.set(id, body, 'user') })],
  ['PATCH', 'devices/:id', async (hub, [id], body) => ({ device: await hub.override(id, body) })],
  ['POST', 'command', (hub, _, body) => {
    const text = isObject(body) ? body.text : undefined;
    if (typeof text !== 'string' || !text.trim() || text.length > 500) throw invalid('text fehlt oder ist zu lang.');
    return hub.command(text);
  }],
  ['POST', 'scenes', async (hub, _, body) => ({ scene: await hub.createScene(body) })],
  ['DELETE', 'scenes/:id', async (hub, [id]) => (await hub.deleteScene(id), { ok: true })],
  ['POST', 'scenes/:id/run', (hub, [id]) => hub.runScene(id)],
  ['POST', 'automations', async (hub, _, body) => ({ automation: await hub.createAutomation(body) })],
  ['PUT', 'automations/:id', async (hub, [id], body) => ({ automation: await hub.updateAutomation(id, body) })],
  ['DELETE', 'automations/:id', async (hub, [id]) => (await hub.deleteAutomation(id), { ok: true })],
  ['POST', 'automations/:id/run', (hub, [id]) => hub.runAutomation(id)],
  ['POST', 'suggestions/:id/accept', async (hub, [id]) => ({ automation: await hub.acceptSuggestion(id) })],
  ['DELETE', 'suggestions/:id', async (hub, [id]) => (await hub.dismissSuggestion(id), { ok: true })],
  ['POST', 'sources/hue/pair', async (hub, _, body) => ({ source: await hub.pairSource(body) })],
  ['POST', 'sources/alexa/begin', (hub) => hub.beginAlexa()],
  ['POST', 'sources/alexa/finish', async (hub, _, body) => ({ source: await hub.finishAlexa(body) })],
  ['POST', 'sources', async (hub, _, body) => ({ source: await hub.addSource(body) })],
  ['DELETE', 'sources/:id', async (hub, [id]) => (await hub.removeSource(id), { ok: true })],
  ['GET', 'car', (hub) => carState(hub)],
  ['POST', 'car/devices/:id/set', (hub, [id], body) => carSet(hub, id, body)],
  ['POST', 'car/scenes/:id/run', (hub, [id]) => carScene(hub, id)],
  ['PATCH', 'settings', (hub, _, body) => hub.settings(body)],
].map(([method, route, handler]) => ({ method, parts: route.split('/'), handler }));

function matchRoute(method, pathname) {
  const parts = pathname.slice('/api/'.length).split('/');
  for (const route of ROUTES) {
    if (route.method !== method || route.parts.length !== parts.length) continue;
    const params = [];
    const hit = route.parts.every((part, i) => {
      if (part !== ':id') return part === parts[i];
      try {
        params.push(decodeURIComponent(parts[i]));
      } catch {
        return false;
      }
      return parts[i] !== '';
    });
    if (hit) return { handler: route.handler, params };
  }
  return null;
}

export async function createServer({
  port = 4663, host = '127.0.0.1', configDir = defaultConfigDir(), clock, fetch, WebSocket, pollMs, adapterOptions,
  publicDir = path.join(root, 'public'), heartbeatMs = 25000,
} = {}) {
  const loopback = isLoopback(host);
  const hub = new Hub({ store: new Store(configDir), clock, fetch, WebSocket, pollMs, adapterOptions, version: VERSION });
  const clients = new Set();
  let actualPort = port;
  let accessKey = null;
  let ready = false;

  const broadcast = (event, data) => {
    const message = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const client of clients) {
      if (client.writableLength > 1024 * 1024) client.destroy();
      else client.write(message);
    }
  };

  let pending = null;
  hub.on('structure', () => {
    pending ??= setImmediate(() => {
      pending = null;
      if (clients.size) broadcast('state', hub.state());
    });
  });
  hub.on('device', (device) => broadcast('device', device));
  hub.on('activity', (entry) => broadcast('activity', entry));

  function allowedHost(header) {
    let url;
    try {
      url = new URL(`http://${header}`);
    } catch {
      return false;
    }
    if (url.host !== header.toLowerCase() && `${url.hostname}:80` !== header.toLowerCase()) return false;
    if (Number(url.port || 80) !== actualPort) return false;
    const name = url.hostname.replace(/^\[|\]$/g, '');
    if (['localhost', '127.0.0.1', '::1', host.toLowerCase()].includes(name)) return true;
    if (loopback) return false;
    const own = hostname().toLowerCase();
    return isIP(name) !== 0 || name === own || name === `${own.replace(/\.local$/, '')}.local`;
  }

  function allowedOrigin(origin, hostHeader) {
    try {
      const url = new URL(origin);
      return ['http:', 'https:'].includes(url.protocol) && url.host === hostHeader.toLowerCase();
    } catch {
      return false;
    }
  }

  const bearerOf = (req) => /^Bearer (.+)$/i.exec(req.headers.authorization ?? '')?.[1];

  // Read on each request, so „rulla auto aus“ takes effect at once.
  async function authorizedCar(req, pathname) {
    const bearer = bearerOf(req);
    if (!bearer || (pathname !== '/api/car' && !pathname.startsWith('/api/car/'))) return false;
    const key = await carKey(configDir);
    return Boolean(key) && sameKey(bearer, key);
  }

  function authorized(req) {
    const bearer = bearerOf(req);
    if (bearer && sameKey(bearer, accessKey)) return true;
    for (const part of (req.headers.cookie ?? '').split(';')) {
      const [name, value] = part.trim().split('=');
      if (name === COOKIE && value && sameKey(value, accessKey)) return true;
    }
    return false;
  }

  async function handle(req, res) {
    if (!ready) return fail(res, 503, 'starting', 'Rulla startet noch.');
    const hostHeader = req.headers.host ?? '';
    if (!allowedHost(hostHeader)) return fail(res, 403, 'forbidden_host', 'Zugriff über diesen Hostnamen ist nicht erlaubt.');
    const origin = req.headers.origin;
    if (origin !== undefined && !allowedOrigin(origin, hostHeader)) {
      return fail(res, 403, 'forbidden_origin', 'Zugriff von dieser Herkunft ist nicht erlaubt.');
    }
    const [pathname, search = ''] = req.url.split(/\?(.*)/s);
    if (accessKey) {
      const key = pathname === '/' && req.method === 'GET' ? new URLSearchParams(search).get('key') : null;
      if (key !== null && sameKey(key, accessKey)) {
        return send(res, 302, undefined, {
          location: '/',
          'set-cookie': `${COOKIE}=${accessKey}; HttpOnly; SameSite=Strict; Path=/; Max-Age=31536000`,
        });
      }
      if (!authorized(req) && !(await authorizedCar(req, pathname))) return fail(res, 401, 'unauthorized', 'Zugangsschlüssel fehlt oder ist falsch.');
    }
    if (!pathname.startsWith('/api/')) {
      if (req.method !== 'GET' && req.method !== 'HEAD') return fail(res, 405, 'method', 'Methode nicht erlaubt.');
      return serveStatic(req, res, path.resolve(publicDir), pathname);
    }
    if (req.method === 'GET' && pathname === '/api/events') {
      res.writeHead(200, { ...SECURITY, 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store' });
      res.write(`event: state\ndata: ${JSON.stringify(hub.state())}\n\n`);
      clients.add(res);
      res.on('close', () => clients.delete(res));
      return;
    }
    const route = matchRoute(req.method, pathname);
    if (!route) return fail(res, 404, 'not_found', 'Unbekannter Endpunkt.');
    const body = req.method === 'GET' ? undefined : await parseJson(req);
    return json(res, 200, await route.handler(hub, route.params, body));
  }

  const server = http.createServer((req, res) => {
    handle(req, res).catch((error) => {
      if (res.headersSent) return res.destroy();
      if (error instanceof AppError) return fail(res, error.status, error.code, error.message);
      console.error('Interner Fehler:', error?.stack ?? error);
      return fail(res, 500, 'internal', 'Interner Fehler.');
    });
  });

  // Taken before anything is read, so two processes never share one configuration.
  const lock = await acquireLock(configDir, { host });

  const listening = new Promise((resolve, reject) => {
    server.once('error', (error) => {
      if (error.code === 'EADDRINUSE') {
        reject(new AppError(500, 'port_in_use', `Port ${port} ist von einem anderen Programm belegt. Beende es oder wähle dauerhaft einen anderen Port mit „rulla config port <n>“.`));
      } else if (error.code === 'EACCES' || error.code === 'EADDRNOTAVAIL') {
        reject(new AppError(500, 'listen', `Auf ${host}:${port} kann nicht gelauscht werden.`));
      } else reject(error);
    });
    server.listen(port, host, resolve);
  });

  try {
    await listening;
    actualPort = server.address().port;
    await hub.init();
    const legacy = hub.data.accessKey;
    if (!loopback) accessKey = await ensureKey(configDir, legacy);
    // Older versions kept the key in config.json.
    if (legacy !== undefined) {
      delete hub.data.accessKey;
      if (accessKey) await hub.store.save();
    }
    await lock.update({ port: actualPort });
  } catch (error) {
    if (server.listening) server.close();
    await hub.close().catch(() => {});
    await lock.release();
    throw error;
  }

  ready = true;

  const heartbeat = setInterval(() => {
    for (const client of clients) client.write(': ping\n\n');
  }, heartbeatMs);
  heartbeat.unref();

  const [shown] = lanAddresses(host);
  const url = `http://${bracket(shown)}:${actualPort}`;
  let closing = null;
  const close = () =>
    (closing ??= (async () => {
      clearInterval(heartbeat);
      for (const client of clients) client.end();
      await hub.close();
      await new Promise((resolve) => {
        server.close(resolve);
        server.closeAllConnections();
      });
      await lock.release();
    })());

  return { url, port: actualPort, accessKey, hub, server, close };
}

