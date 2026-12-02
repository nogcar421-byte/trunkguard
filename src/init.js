'use strict';
const fs = require('fs');
const path = require('path');
const { git } = require('./proc');

// guess sensible defaults from package.json; everything stays editable in trunkguard.json
function guess(root) {
  let pkg = null;
  try { pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')); } catch { /* not a node project */ }
  const s = (pkg && pkg.scripts) || {};
  const lock = ['pnpm-lock.yaml', 'yarn.lock', 'package-lock.json'].find((f) => fs.existsSync(path.join(root, f)));
  const pm = lock === 'pnpm-lock.yaml' ? 'pnpm' : lock === 'yarn.lock' ? 'yarn' : 'npm';
  const install = !pkg ? '' : pm === 'npm' ? (lock ? 'npm ci' : 'npm install') : pm === 'yarn' ? 'yarn install --frozen-lockfile' : 'pnpm install --frozen-lockfile';
  return {
    test: s.test ? `${pm} test` : 'echo "set robot.test to your test command" && exit 1',
    start: s.start ? `${pm} start` : (pkg && pkg.main ? `node ${pkg.main}` : ''),
    install,
  };
}

function init(root, { force = false } = {}) {
  const file = path.join(root, 'trunkguard.json');
  if (fs.existsSync(file) && !force) return { file, created: false, note: 'trunkguard.json already exists (use --force to overwrite)' };
  const g = guess(root);
  const cfg = {
    remote: 'origin',
    mainBranch: git(root, 'symbolic-ref', '--short', 'HEAD').out || 'main',
    releaseBranch: 'release',
    robot: { test: g.test, install: g.install, skip: ['**/*.md', 'docs/**'], retries: 1, pollSec: 60, timeoutMin: 60 },
    serve: { start: g.start, healthUrl: 'http://127.0.0.1:3000/health', healthTimeoutSec: 60, stableSec: 30, busyUrl: '', pollSec: 300, auto: true, install: g.install },
    notify: { telegram: { token: 'env:TRUNKGUARD_TG_TOKEN', chatId: 'env:TRUNKGUARD_TG_CHAT' }, webhook: '' },
  };
  fs.writeFileSync(file, `${JSON.stringify(cfg, null, 2)}\n`);
  // runtime state never goes into git
  const gi = path.join(root, '.gitignore');
  const cur = fs.existsSync(gi) ? fs.readFileSync(gi, 'utf8') : '';
  if (!/^\.trunkguard\/?$/m.test(cur)) fs.writeFileSync(gi, `${cur}${cur && !cur.endsWith('\n') ? '\n' : ''}.trunkguard/\n`);
  return { file, created: true, cfg };
}

module.exports = { init, guess };
