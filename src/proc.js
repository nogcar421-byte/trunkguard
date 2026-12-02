'use strict';
const { spawn, spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const WIN = process.platform === 'win32';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const short = (sha) => String(sha || '').slice(0, 7);

function git(cwd, ...args) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', windowsHide: true, maxBuffer: 64 * 1024 * 1024 });
  return { ok: r.status === 0 && !r.error, out: String(r.stdout || '').trim(), err: String(r.stderr || (r.error && r.error.message) || '').trim() };
}
const revParse = (cwd, ref) => { const r = git(cwd, 'rev-parse', '--verify', '-q', `${ref}^{commit}`); return r.ok ? r.out : ''; };
const isAncestor = (cwd, a, b) => git(cwd, 'merge-base', '--is-ancestor', a, b).ok;
const changedFiles = (cwd, a, b) => git(cwd, 'diff', '--name-only', a, b).out.split('\n').filter(Boolean);

// run a shell command to completion, output captured (and optionally written to a file)
function sh(cmd, { cwd, timeoutMs = 0, env, logFile } = {}) {
  const t0 = Date.now();
  const r = spawnSync(cmd, { cwd, shell: true, encoding: 'utf8', windowsHide: true, timeout: timeoutMs || undefined,
    maxBuffer: 256 * 1024 * 1024, env: { ...process.env, ...(env || {}) } });
  const out = `${r.stdout || ''}${r.stderr || ''}${r.error ? `\n${r.error.message}` : ''}`;
  if (logFile) { fs.mkdirSync(path.dirname(logFile), { recursive: true }); fs.writeFileSync(logFile, `$ ${cmd}\n${out}`); }
  return { ok: r.status === 0 && !r.error, code: r.status, timedOut: !!(r.error && r.error.code === 'ETIMEDOUT'), out, sec: Math.round((Date.now() - t0) / 1000) };
}

// long-running app process; own process group on POSIX so the whole tree can be stopped
function start(cmd, { cwd, env } = {}) {
  return spawn(cmd, { cwd, shell: true, stdio: 'inherit', windowsHide: true, detached: !WIN, env: { ...process.env, ...(env || {}) } });
}

const exited = (child) => child.exitCode !== null || child.signalCode !== null;

// stop the app and everything it spawned: polite first, forced after timeoutMs
async function stopTree(child, timeoutMs = 15000) {
  if (!child || exited(child)) return;
  const done = new Promise((r) => child.once('exit', r));
  // Windows: console apps (node, python…) refuse a plain taskkill at once ("can only be terminated forcefully");
  // waiting out the timeout then would only add downtime to every deploy
  let refused = false;
  if (WIN) refused = spawnSync('taskkill', ['/PID', String(child.pid), '/T'], { windowsHide: true }).status !== 0;
  else { try { process.kill(-child.pid, 'SIGTERM'); } catch { /* already gone */ } }
  const graceful = refused ? false : await Promise.race([done.then(() => true), sleep(timeoutMs).then(() => false)]);
  if (graceful || exited(child)) return;
  if (WIN) spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true });
  else { try { process.kill(-child.pid, 'SIGKILL'); } catch { /* already gone */ } }
  await Promise.race([done, sleep(5000)]);
}

module.exports = { WIN, sleep, short, git, revParse, isAncestor, changedFiles, sh, start, stopTree, exited };
