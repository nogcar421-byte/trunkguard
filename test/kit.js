'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const net = require('net');
const { spawnSync } = require('child_process');

let fails = 0;
function check(name, cond, extra = '') { console.log(`${cond ? 'ok  ' : 'FAIL'} ${name}${!cond && extra ? `\n     ${extra}` : ''}`); if (!cond) fails++; }
function done() { console.log(fails ? `FAILED: ${fails}` : 'ALL OK'); process.exit(fails ? 1 : 0); }

// test repos get their own identity; nothing touches the user's git config
Object.assign(process.env, { GIT_AUTHOR_NAME: 'test', GIT_AUTHOR_EMAIL: 'test@example.com', GIT_COMMITTER_NAME: 'test', GIT_COMMITTER_EMAIL: 'test@example.com' });

function git(cwd, ...a) {
  const r = spawnSync('git', a, { cwd, encoding: 'utf8', windowsHide: true });
  if (r.status !== 0) throw new Error(`git ${a.join(' ')} (${cwd}): ${r.stderr}`);
  return String(r.stdout || '').trim();
}
const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), `tg-${p}-`));
const write = (dir, files) => { for (const [f, c] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), c); } };
function commit(dir, files, msg) { write(dir, files); git(dir, 'add', '-A'); git(dir, 'commit', '-q', '-m', msg); return git(dir, 'rev-parse', 'HEAD'); }

const freePort = () => new Promise((res) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); });
async function waitFor(fn, ms = 20000, step = 200) {
  const end = Date.now() + ms;
  for (;;) { let v; try { v = await fn(); } catch { v = false; } if (v) return v; if (Date.now() > end) return false; await new Promise((r) => setTimeout(r, step)); }
}
async function get(url) { try { const r = await fetch(url, { signal: AbortSignal.timeout(2000) }); return { status: r.status, body: await r.text() }; } catch { return { status: 0, body: '' }; } }

// tiny app: mode.txt decides behaviour — ok | crash (exits at start) | sick (/health 500); /crash exits on purpose
const APP = `const http = require('http'); const fs = require('fs');
const mode = fs.readFileSync('mode.txt', 'utf8').trim(); const ver = fs.readFileSync('version.txt', 'utf8').trim();
if (mode === 'crash') { console.error('boom'); process.exit(1); }
http.createServer((req, res) => {
  if (req.url === '/crash') { res.end('bye'); setTimeout(() => process.exit(3), 50); return; }
  if (req.url === '/health') { res.statusCode = mode === 'sick' ? 500 : 200; res.end(ver); return; }
  res.end('hi');
}).listen(Number(process.env.PORT), '127.0.0.1');
`;
// test command for the robot: result.txt decides pass/fail
const CHECK = `const r = require('fs').readFileSync('result.txt', 'utf8').trim(); console.log('tests:', r); process.exit(r === 'pass' ? 0 : 1);\n`;

// origin (bare) + dev clone with the first commit on main and release
function makeRepo(cfg) {
  const origin = tmp('origin'); git(origin, 'init', '-q', '--bare', '-b', 'main');
  const dev = tmp('dev'); git(dev, 'clone', '-q', origin, '.');
  try { git(dev, 'checkout', '-q', '-b', 'main'); } catch { /* already on main */ }
  const c0 = commit(dev, { 'app.js': APP, 'check.js': CHECK, 'mode.txt': 'ok', 'version.txt': 'v1', 'result.txt': 'pass',
    'README.md': '# demo\n', 'trunkguard.json': JSON.stringify(cfg, null, 2), '.gitignore': '.trunkguard/\n' }, 'initial');
  git(dev, 'push', '-q', 'origin', 'main');
  git(dev, 'push', '-q', 'origin', 'main:release');
  return { origin, dev, c0 };
}
function cloneAt(origin, branch) { const d = tmp(branch); git(d, 'clone', '-q', '-b', branch, origin, '.'); return d; }

// a server that answers busyUrl; set state.busy to make deploys wait
function busyServer(state) { return new Promise((res) => { const s = http.createServer((req, r) => { r.setHeader('Content-Type', 'application/json'); r.end(JSON.stringify(state)); }); s.listen(0, '127.0.0.1', () => res(s)); }); }

module.exports = { check, done, git, tmp, write, commit, freePort, waitFor, get, makeRepo, cloneAt, busyServer };
