import { mkdtemp, rm } from 'node:fs/promises';
import http from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';

export async function tempDir(t) {
  const dir = await mkdtemp(path.join(tmpdir(), 'rulla-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

// Fake device server: handler returns [status, jsonBody].
export async function fakeServer(t, handler) {
  const calls = [];
  const server = http.createServer((req, res) => {
    let text = '';
    req.on('data', (chunk) => (text += chunk));
    req.on('end', () => {
      const call = { method: req.method, url: req.url, headers: req.headers, body: text ? JSON.parse(text) : undefined };
      calls.push(call);
      const [status, body] = handler(call) ?? [404, {}];
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return { url: `http://127.0.0.1:${server.address().port}`, calls, server };
}

export const until = async (check, ms = 3000) => {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error('timeout');
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
};

// Adapter timers do not keep the process alive, and Node 20 ends a test run once nothing else does.
export const keepAlive = (t) => {
  const timer = setInterval(() => {}, 1000);
  t.after(() => clearInterval(timer));
};
