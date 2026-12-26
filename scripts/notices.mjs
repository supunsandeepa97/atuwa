// Writes THIRD-PARTY-NOTICES.txt: the licence of every package that can end up in the built app.
// Run `npm run notices` after changing a dependency. `--check` fails when the file is out of date.
import { execSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const OUT = 'THIRD-PARTY-NOTICES.txt';
const listed = execSync('npm ls --omit=dev --all --parseable', { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
  .trim().split(/\r?\n/).slice(1);
// Development packages whose own code or CSS is written into the build.
// TypeScript's compiler is a different package on each system and is not in the app.
const dirs = [...new Set([...listed, join('node_modules', 'tailwindcss')])].filter((d) => !/@typescript[\\/]typescript-/.test(d));

const seen = new Map();
for (const dir of dirs) {
  const file = join(dir, 'package.json');
  if (!existsSync(file)) continue;
  const pkg = JSON.parse(readFileSync(file, 'utf8'));
  const text = readdirSync(dir)
    .filter((f) => /^(licen[sc]e|copying|notice)/i.test(f) && !/\.(js|ts|json)$/i.test(f))
    .sort()
    .map((f) => readFileSync(join(dir, f), 'utf8').replace(/\r\n/g, '\n').trim())
    .join('\n\n');
  const home = typeof pkg.repository === 'string' ? pkg.repository : (pkg.repository?.url ?? pkg.homepage ?? '');
  seen.set(`${pkg.name}@${pkg.version}`, { licence: typeof pkg.license === 'string' ? pkg.license : JSON.stringify(pkg.license ?? pkg.licenses), home, text });
}

const RULE = '-'.repeat(80);
const parts = [
  'Atuwa contains the third-party software listed below.',
  'Electron and Chromium are covered by LICENSE.electron.txt and LICENSES.chromium.html in the',
  'installed app. The GPL-3.0 text is in LICENSE.',
];
for (const [name, p] of [...seen].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
  // the GPL text is the app's own LICENSE file: not repeated here
  const body = /GNU GENERAL PUBLIC LICENSE/.test(p.text) ? 'Used under GPL-3.0. See LICENSE.' : p.text || `No licence file in the package. Declared licence: ${p.licence}.`;
  parts.push(RULE, `${name}\nLicence: ${p.licence}${p.home ? `\n${p.home}` : ''}`, body);
}
parts.push(RULE, 'Inter (font)\nLicence: OFL-1.1\nhttps://github.com/rsms/inter', readFileSync('licenses/Inter-OFL.txt', 'utf8').trim());
const text = `${parts.join('\n\n')}\n`;

if (process.argv.includes('--check')) {
  if (!existsSync(OUT) || readFileSync(OUT, 'utf8').replace(/\r\n/g, '\n') !== text) {
    console.error(`${OUT} is out of date. Run: npm run notices`);
    process.exit(1);
  }
  console.log(`${OUT} is up to date (${seen.size} packages).`);
} else {
  writeFileSync(OUT, text);
  console.log(`${OUT}: ${seen.size} packages.`);
}
