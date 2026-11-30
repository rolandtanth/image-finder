// Static checks that keep the app installable, shareable and auto-updating.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..');
const read = f => fs.readFileSync(path.join(root, f), 'utf8');

test('manifest is valid for install + share target', () => {
  const m = JSON.parse(read('manifest.webmanifest'));
  assert.equal(m.display, 'standalone');
  assert.ok(m.short_name.length <= 12);
  assert.equal(m.start_url, './'); // relative: works under github.io/image-finder/
  const sizes = m.icons.map(i => i.sizes + ':' + (i.purpose || 'any'));
  assert.ok(sizes.includes('192x192:any') && sizes.includes('512x512:any') && sizes.includes('512x512:maskable'));
  m.icons.forEach(i => assert.ok(fs.existsSync(path.join(root, i.src)), i.src + ' missing'));
  assert.equal(m.share_target.method, 'POST');
  assert.equal(m.share_target.params.files[0].name, 'files');
});

test('index.html wires manifest, service worker and install prompt', () => {
  const html = read('index.html');
  const app = read('app.js');
  assert.match(html, /rel="manifest"/);
  assert.match(html, /apple-touch-icon/);
  assert.match(app, /serviceWorker\.register\('sw\.js'/);
  assert.match(app, /beforeinstallprompt/);
  assert.match(html, /data-install/);
  // no absolute "/" paths: GitHub Pages serves the app under /image-finder/
  assert.doesNotMatch(html, /(href|src)="\/[^/]/);
});

test('service worker handles share target and never caches with a stale version', () => {
  const sw = read('sw.js');
  assert.match(sw, /endsWith\('\/share'\)/);
  assert.match(sw, /skipWaiting/);
  assert.match(sw, /clients\.claim/);
  assert.match(sw, /var VERSION = '[^']+';/);
});

test('version is stamped consistently', () => {
  const pkg = JSON.parse(read('package.json'));
  const app = read('app.js');
  const sw = read('sw.js');
  assert.match(app, new RegExp(`var APP_VERSION = '${pkg.version.replace(/\./g, '\\.')}'`));
  assert.ok(sw.includes(`var VERSION = '${pkg.version}+`), 'run: node scripts/stamp.mjs');
  if (fs.existsSync(path.join(root, 'version.json'))) {
    assert.equal(JSON.parse(read('version.json')).version, pkg.version);
  }
});

test('change log has an entry for the current version', () => {
  const pkg = JSON.parse(read('package.json'));
  assert.ok(read('CHANGELOG.md').includes(`## ${pkg.version}`), 'add a CHANGELOG.md entry saying why');
});
