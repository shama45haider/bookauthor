// Builds the GitHub Pages copy of the site into a folder outside the repo.
// Pages can't run the Node server, so the Teachings page and the home page box are
// filled in here from the teachings list (DATA_DIR/teachings.json, else server/seed).
// Usage: node server/build-static.js <output folder>
'use strict';

const fs = require('fs');
const path = require('path');
const teachings = require('./teachings');

const ROOT = path.resolve(__dirname, '..');
if (!process.argv[2]) {
  console.error('Usage: node server/build-static.js <output folder>');
  process.exit(1);
}
const out = path.resolve(process.argv[2]);

// Server code, deploy files, saved data and the admin panel stay off the static copy
const LEAVE_OUT = new Set(['.git', '.github', '.claude', 'node_modules', 'data', 'server', 'deploy', 'portal']);
const LEAVE_OUT_FILES = /^(package(-lock)?\.json|README\.md|\.env.*|\.gitignore)$/;

fs.rmSync(out, { recursive: true, force: true });
fs.cpSync(ROOT, out, {
  recursive: true,
  filter: (src) => {
    const rel = path.relative(ROOT, src);
    if (!rel) return true;
    return !LEAVE_OUT.has(rel.split(path.sep)[0]) && !LEAVE_OUT_FILES.test(rel);
  },
});

const fill = [
  ['teachings/index.html', (page) => teachings.fillPage(page)],
  ['index.html', (page) => teachings.fillHome(page, '')],
];
for (const [rel, fn] of fill) {
  const file = path.join(out, rel);
  fs.writeFileSync(file, fn(fs.readFileSync(file, 'utf8')));
}

console.log(`Built ${out} with ${teachings.published().length} published teachings`);
