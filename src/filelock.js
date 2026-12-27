import { open, rm, stat } from 'node:fs/promises';

const STALE = 10000;
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Short-lived mutex for read-modify-write cycles shared between processes.
export async function withFileLock(file, fn) {
  for (let attempt = 0; ; attempt++) {
    try {
      await (await open(file, 'wx', 0o600)).close();
      break;
    } catch (error) {
      // Windows reports EPERM while a deleted file is still pending.
      if (!['EEXIST', 'EPERM', 'EACCES'].includes(error.code) || attempt > 600) throw error;
      const age = await stat(file).then((info) => Date.now() - info.mtimeMs, () => 0);
      if (age > STALE) await rm(file, { force: true });
      else await pause(20);
    }
  }
  try {
    return await fn();
  } finally {
    await rm(file, { force: true });
  }
}
