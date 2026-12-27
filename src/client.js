import { networkInterfaces } from 'node:os';
import { readLiveLock } from './lock.js';
import { readServerSettings } from './settings.js';

export const isLoopback = (host) => host === 'localhost' || host === '::1' || /^127\.\d+\.\d+\.\d+$/.test(host);
export const bracket = (host) => (host.includes(':') ? `[${host}]` : host);

const WILDCARD = ['0.0.0.0', '::'];
const connectHost = (host) => (host === '0.0.0.0' ? '127.0.0.1' : host === '::' ? '::1' : host);

// Docker, virtual machines and VPNs: another device at home does not reach this computer there.
const VIRTUAL = /^(docker|br-|veth|virbr|vmnet|tun|tap|utun|wg|bridge)|vEthernet|VirtualBox|VMware|WSL|Hyper-V|Tailscale|ZeroTier/i;

export function lanAddresses(host, interfaces = networkInterfaces()) {
  if (!WILDCARD.includes(host)) return [host];
  const found = Object.entries(interfaces)
    .sort(([a], [b]) => VIRTUAL.test(a) - VIRTUAL.test(b))
    .flatMap(([, entries]) => entries)
    .filter((entry) => entry && !entry.internal && (entry.family === 'IPv4' || (host === '::' && !/^fe80/i.test(entry.address))))
    .map((entry) => entry.address);
  return found.length ? found : [connectHost(host)];
}

// The stored key is only ever sent to the server that currently holds the local lock.
function pointsAt(url, lock) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'http:' || Number(parsed.port || 80) !== lock.port) return false;
  const name = parsed.hostname.replace(/^\[|\]$/g, '');
  if (name === connectHost(lock.host)) return true;
  if (!WILDCARD.includes(lock.host)) return false;
  return ['127.0.0.1', 'localhost'].includes(name) || lanAddresses(lock.host).includes(name);
}

export async function localServer(dir) {
  const lock = await readLiveLock(dir);
  const settings = await readServerSettings(dir);
  return {
    lock,
    settings,
    host: lock?.host ?? settings.host ?? '127.0.0.1',
    port: lock?.port ?? settings.port ?? 4663,
  };
}

export async function discover(dir, env = process.env) {
  const { lock, settings, host, port } = await localServer(dir);
  const url = (env.RULLA_URL || `http://${bracket(connectHost(host))}:${port}`).replace(/\/+$/, '');
  let key = env.RULLA_KEY;
  if (!key && settings.key && lock?.port && !isLoopback(lock.host) && pointsAt(url, lock)) key = settings.key;
  return { url, key };
}
