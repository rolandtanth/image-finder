// Writes the version from package.json (+ build date) into app.js, sw.js and version.json.
// Run before every commit that changes the app: node scripts/stamp.mjs
// A new sw.js version is what makes installed phones pick up the update.
import { readFileSync, writeFileSync } from 'node:fs';

const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
const now = new Date();
const build = now.toISOString().slice(0, 16).replace(/[-:T]/g, '').slice(0, 12); // yyyymmddhhmm (UTC)
const full = `${pkg.version}+${build}`;

function sub(file, re, value) {
  const src = readFileSync(file, 'utf8');
  if (!re.test(src)) throw new Error(`stamp: pattern not found in ${file}`);
  writeFileSync(file, src.replace(re, value));
}
sub('app.js', /var APP_VERSION = '[^']*';/, `var APP_VERSION = '${pkg.version}';`);
sub('app.js', /var BUILD = '[^']*';/, `var BUILD = '${build}';`);
sub('sw.js', /var VERSION = '[^']*';/, `var VERSION = '${full}';`);
writeFileSync('version.json', JSON.stringify({ version: pkg.version, build, stamped: now.toISOString() }, null, 2) + '\n');
console.log('stamped', full);
