import { randomBytes } from 'node:crypto';
import { readFileSync, unlinkSync } from 'node:fs';
import { link, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { AppError } from './errors.js';
import { withFileLock } from './filelock.js';

export const lockFile = (dir) => path.join(dir, 'server.lock');

// undefined: there is no file; null: it holds no usable lock. A file that cannot be read right now is not "no lock": Windows reports EPERM or
// EBUSY while a file is being replaced, and taking that for a dead lock would delete the winner's.
const read = async (file) => {
  for (let attempt = 0; ; attempt++) {
    try {
      return JSON.parse(await readFile(file, 'utf8'));
    } catch (error) {
      if (error.code === 'ENOENT') return undefined;
      if (!['EPERM', 'EACCES', 'EBUSY'].includes(error.code)) return null;
      if (attempt >= 50) throw error;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  }
};

// The holder answers on a loopback port with its token, so a reused PID cannot keep a dead lock alive.
function answers(record) {
  return new Promise((resolve) => {
    let text = '';
    const socket = net.connect(record.guard, '127.0.0.1');
    const done = (result) => {
      socket.destroy();
      resolve(result);
    };
    // A silent but listening holder (busy or suspended) still counts as alive.
    socket.setTimeout(1500, () => done(true));
    socket.setEncoding('utf8');
    socket.on('data', (chunk) => (text += chunk));
    socket.on('end', () => done(text === record.token));
    socket.on('error', () => done(false));
  });
}

async function isHeld(record) {
  if (!record?.token || !Number.isInteger(record.guard) || !Number.isInteger(record.pid)) return false;
  try {
    process.kill(record.pid, 0);
  } catch (error) {
    if (error.code === 'ESRCH') return false;
  }
  return answers(record);
}

export async function readLiveLock(dir) {
  const record = await read(lockFile(dir)).catch(() => null);
  return (await isHeld(record)) ? record : null;
}

async function createExclusive(file, record) {
  const temp = `${file}.${record.token}.tmp`;
  const text = JSON.stringify(record);
  await writeFile(temp, text, { mode: 0o600 });
  try {
    await link(temp, file);
    return true;
  } catch (error) {
    if (error.code === 'EEXIST') return false;
    // File systems without hard links.
    try {
      await writeFile(file, text, { flag: 'wx', mode: 0o600 });
      return true;
    } catch (fallback) {
      if (fallback.code === 'EEXIST') return false;
      throw fallback;
    }
  } finally {
    await rm(temp, { force: true });
  }
}

export async function acquireLock(dir, info = {}) {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const file = lockFile(dir);
  const token = randomBytes(16).toString('hex');
  const guard = net.createServer((socket) => {
    socket.on('error', () => {});
    socket.end(token);
  });
  await new Promise((resolve, reject) => {
    guard.once('error', reject);
    guard.listen(0, '127.0.0.1', resolve);
  });
  guard.unref();
  let record = { pid: process.pid, guard: guard.address().port, token, ...info };

  try {
    for (let attempt = 0; !(await createExclusive(file, record)); attempt++) {
      const holder = await read(file);
      if (await isHeld(holder)) {
        const where = holder.port ? `, Port ${holder.port}` : '';
        throw new AppError(
          500,
          'already_running',
          `Rulla läuft bereits mit dieser Konfiguration (PID ${holder.pid}${where}). Bitte beende zuerst diese Instanz, als Dienst mit „brew services stop rulla“.`,
        );
      }
      if (attempt > 20) throw new AppError(500, 'lock', `Die Sperrdatei ${file} lässt sich nicht übernehmen.`);
      await withFileLock(`${file}.takeover`, async () => {
        let found = await read(file);
        // Without hard links a new lock is empty for a moment.
        if (found === null) {
          await new Promise((resolve) => setTimeout(resolve, 100));
          found = await read(file);
        }
        // Nothing to remove when it is gone: another starter may create it right now.
        if (found !== undefined && !(await isHeld(found))) await rm(file, { force: true });
      });
    }
  } catch (error) {
    guard.close();
    throw error;
  }

  const cleanup = () => {
    try {
      if (JSON.parse(readFileSync(file, 'utf8')).token === token) unlinkSync(file);
    } catch {}
  };
  process.on('exit', cleanup);

  return {
    async update(extra) {
      record = { ...record, ...extra };
      const temp = `${file}.${token}.tmp`;
      await writeFile(temp, JSON.stringify(record), { mode: 0o600 });
      await rename(temp, file);
    },
    async release() {
      process.off('exit', cleanup);
      cleanup();
      guard.close();
    },
  };
}
