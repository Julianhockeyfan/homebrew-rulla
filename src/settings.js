import { randomBytes } from 'node:crypto';
import { chmod, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { withFileLock } from './filelock.js';

// Bind address and access key live apart from config.json, which the running server rewrites.
export const serverFile = (dir) => path.join(dir, 'server.json');

async function load(dir) {
  try {
    const data = JSON.parse(await readFile(serverFile(dir), 'utf8'));
    if (data === null || typeof data !== 'object' || Array.isArray(data)) throw new SyntaxError('not an object');
    return data;
  } catch (error) {
    if (error.code === 'ENOENT') return {};
    throw error;
  }
}

export const readServerSettings = (dir) =>
  load(dir).catch((error) => {
    if (error instanceof SyntaxError) return {};
    throw error;
  });

export async function updateServerSettings(dir, mutate) {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const file = serverFile(dir);
  return withFileLock(`${file}.lock`, async () => {
    let data;
    try {
      data = await load(dir);
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
      await rename(file, `${file}.corrupt-${Date.now()}`);
      data = {};
    }
    mutate(data);
    const temp = `${file}.${process.pid}.tmp`;
    await writeFile(temp, JSON.stringify(data, null, 2), { mode: 0o600 });
    await chmod(temp, 0o600).catch(() => {});
    await rename(temp, file);
    return data;
  });
}

export async function ensureKey(dir, fallback) {
  const data = await updateServerSettings(dir, (settings) => {
    settings.key ||= fallback || randomBytes(24).toString('base64url');
  });
  return data.key;
}
