// Points Formula/rulla.rb at a packed release: node scripts/formula.mjs <tgz> <owner/repo | file URL>
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { basename } from 'node:path';

const [tgz, target] = process.argv.slice(2);
if (!tgz || !target) {
  console.error('Aufruf: node scripts/formula.mjs <rulla-x.y.z.tgz> <owner/repo | file-URL>');
  process.exit(1);
}
const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const file = new URL('../Formula/rulla.rb', import.meta.url);
const sha = createHash('sha256').update(readFileSync(tgz)).digest('hex');
const isFile = target.startsWith('file:');
const url = isFile ? target : `https://github.com/${target}/releases/download/v${version}/${basename(tgz)}`;
let rb = readFileSync(file, 'utf8')
  .replace(/^  url ".*"$/m, `  url "${url}"`)
  .replace(/^  sha256 ".*"$/m, `  sha256 "${sha}"`);
if (!isFile) rb = rb.replace(/^  homepage ".*"$/m, `  homepage "https://github.com/${target}"`);
writeFileSync(file, rb);
console.log(`${url}\n${sha}`);
