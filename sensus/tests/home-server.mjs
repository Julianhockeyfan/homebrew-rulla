// A real Rulla server with the demo home, for tests/emulate.py. The first line it prints is {port, key}.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { ensureCarKey } from '../../src/car.js';
import { createServer } from '../../src/server.js';

const dir = mkdtempSync(path.join(tmpdir(), 'rulla-emulate-'));
const app = await createServer({ port: 0, host: '0.0.0.0', configDir: dir });
console.log(JSON.stringify({ port: app.port, key: await ensureCarKey(dir) }));
// Each line on stdin asks for the state of a device.
for await (const line of createInterface({ input: process.stdin })) {
  if (line === 'end') break;
  console.log(JSON.stringify(app.hub.device(line)?.state ?? null));
}
await app.close();
rmSync(dir, { recursive: true, force: true });
process.exit(0);
