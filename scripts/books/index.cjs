// Publish the index together with the source files, independent of an APK.
const { createHash } = require('node:crypto');
const { readdirSync, readFileSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');

const root = join(__dirname, '../../book-adapters');
const sources = readdirSync(root)
  .filter(file => file.endsWith('.json') && file !== 'index.json')
  .sort()
  .map(file => {
    const data = readFileSync(join(root, file), 'utf8')
      .replace(/\r\n/g, '\n')
      .trim();
    const { id, api, version, kind, name, url } = JSON.parse(data);
    if (file !== id + '.json' || api !== 1) throw new Error(file);
    const sha256 = createHash('sha256').update(data).digest('hex');
    return id === 'z-library'
      ? { id, version, name: 'Z-Library', origin: 'https://z-lib.gd', sha256 }
      : {
          id,
          version,
          name,
          origin: kind === 'opds' ? new URL(url).origin : undefined,
          sha256,
        };
  });
const result = JSON.stringify({ api: 1, sources }, null, 2) + '\n';
const path = join(root, 'index.json');
if (process.argv.includes('--check')) {
  if (readFileSync(path, 'utf8').replace(/\r\n/g, '\n') !== result)
    throw new Error(
      'Rebuild the source index with node scripts/books/index.cjs',
    );
} else {
  writeFileSync(path, result);
}
