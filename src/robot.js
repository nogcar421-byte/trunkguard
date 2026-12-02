'use strict';
// Acceptance robot. Runs in a SEPARATE checkout of the repo (a git worktree or clone — never the live one):
// sees a new commit on <remote>/<main>, runs the full test command and, only if it passes, fast-forwards
// <remote>/<release> to that commit. Release never moves backwards and is never force-pushed.
// A red run does not stop the robot: release stays put and the next commit on main gets its own run.
const fs = require('fs');
const path = require('path');
const { git, revParse, isAncestor, changedFiles, sh, short, sleep } = require('./proc');
const { matchAny } = require('./config');
const { lock, readJson, writeJson, appendLine, logger, notify } = require('./util');

function paths(cfg) {
  const dir = path.join(cfg.stateDir, 'robot');
  return { dir, status: path.join(dir, 'status.json'), history: path.join(dir, 'history.log'), runs: path.join(dir, 'runs'), log: path.join(dir, 'robot.log') };
}

function fetchRefs(cfg) {
  const { root, remote, mainBranch: m, releaseBranch: r } = cfg;
  for (let i = 0; i < 3; i++) {
    if (!git(root, 'fetch', '-q', remote, `+refs/heads/${m}:refs/remotes/${remote}/${m}`).ok) continue;
    // release may not exist yet (first run) — that is not a network error
    const rel = git(root, 'fetch', '-q', remote, `+refs/heads/${r}:refs/remotes/${remote}/${r}`);
    if (!rel.ok && git(root, 'ls-remote', '--exit-code', remote, `refs/heads/${r}`).ok) continue;
    return true;
  }
  return false;
}

// run the tests for one commit → 'green' | 'red' | 'skip'
async function accept(cfg, sha, release, say) {
  const P = paths(cfg), R = cfg.robot, root = cfg.root;
  if (!git(root, 'checkout', '-q', '--detach', sha).ok) { say(`cannot check out ${short(sha)} (is this checkout dirty?)`); return 'skip'; }
  const depsChanged = !release || changedFiles(root, release, sha).some((f) => (R.installWhen || []).includes(f));
  const noModules = fs.existsSync(path.join(root, 'package.json')) && !fs.existsSync(path.join(root, 'node_modules'));
  if (R.install && (depsChanged || noModules)) {
    say(`installing dependencies: ${R.install}`);
    const inst = sh(R.install, { cwd: root, timeoutMs: 20 * 60e3, logFile: path.join(P.runs, `${short(sha)}.install.txt`) });
    if (!inst.ok) return finish(cfg, sha, release, { ok: false, sec: inst.sec, reason: `install failed (exit ${inst.code})` }, say);
  }
  const timeoutMs = (R.timeoutMin || 60) * 60e3;
  say(`testing ${short(sha)}: ${R.test}`);
  let t = sh(R.test, { cwd: root, timeoutMs, logFile: path.join(P.runs, `${short(sha)}.txt`), env: { CI: '1', TRUNKGUARD: '1' } });
  let tries = 1, flaky = false;
  // a red run is re-run up to `retries` times: green only if a whole re-run passes (flaky runs are recorded)
  while (!t.ok && tries <= (R.retries || 0)) {
    say(`red (exit ${t.code}${t.timedOut ? ', timed out' : ''}) — re-run ${tries}/${R.retries}`);
    t = sh(R.test, { cwd: root, timeoutMs, logFile: path.join(P.runs, `${short(sha)}.retry${tries}.txt`), env: { CI: '1', TRUNKGUARD: '1' } });
    tries++;
    if (t.ok) flaky = true;
  }
  return finish(cfg, sha, release, { ok: t.ok, sec: t.sec, flaky, reason: t.ok ? '' : `tests failed (exit ${t.code}${t.timedOut ? ', timed out' : ''})`, tail: t.out.slice(-1500) }, say);
}

async function finish(cfg, sha, release, res, say) {
  const P = paths(cfg);
  const subject = git(cfg.root, 'log', '-1', '--format=%s', sha).out.slice(0, 100);
  if (!res.ok) {
    writeJson(P.status, { at: new Date().toISOString(), sha, ok: false, reason: res.reason, sec: res.sec, subject });
    appendLine(P.history, `${short(sha)} RED ${res.reason} (${res.sec}s) — ${subject}`);
    say(`RED ${short(sha)}: ${res.reason} — release stays at ${short(release) || '(none)'}; log: ${path.join(P.runs, `${short(sha)}.txt`)}`);
    await notify(cfg, 'red', `🔴 ${short(sha)} "${subject}" — ${res.reason}. ${cfg.releaseBranch} not moved.`);
    return 'red';
  }
  // fast-forward only: if release was moved meanwhile, a non-ff push is refused
  const p = git(cfg.root, 'push', cfg.remote, `${sha}:refs/heads/${cfg.releaseBranch}`);
  writeJson(P.status, { at: new Date().toISOString(), sha, ok: true, flaky: !!res.flaky, sec: res.sec, released: p.ok, subject });
  appendLine(P.history, `${short(sha)} GREEN (${res.sec}s)${res.flaky ? ' flaky' : ''}${p.ok ? ` → ${cfg.releaseBranch}` : ` — push refused: ${p.err.slice(0, 150)}`} — ${subject}`);
  say(`GREEN ${short(sha)} (${res.sec}s)${res.flaky ? ', passed on re-run' : ''} — ${p.ok ? `${cfg.releaseBranch} = ${short(sha)}` : `push refused: ${p.err.slice(0, 200)}`}`);
  await notify(cfg, p.ok ? 'green' : 'error', p.ok ? `🟢 ${short(sha)} "${subject}" → ${cfg.releaseBranch}` : `⚠️ ${short(sha)} passed but push to ${cfg.releaseBranch} was refused: ${p.err.slice(0, 150)}`);
  return 'green';
}

// one pass: returns what happened, so tests and --once can use it
async function pass(cfg, memo, say) {
  if (!fetchRefs(cfg)) { say('fetch failed — will retry'); return 'nofetch'; }
  const main = revParse(cfg.root, `${cfg.remote}/${cfg.mainBranch}`);
  const release = revParse(cfg.root, `${cfg.remote}/${cfg.releaseBranch}`);
  if (!main || main === memo.done || main === release) return 'idle';
  if (release && isAncestor(cfg.root, main, release)) { memo.done = main; return 'idle'; }
  // compare with the last commit we already judged: after a red run, a docs-only fix does not re-run the same red code
  const base = memo.done || release;
  const files = base ? changedFiles(cfg.root, base, main) : ['(no release yet)'];
  if (files.length && files.every((f) => matchAny(f, cfg.robot.skip))) {
    // release is not moved for docs-only commits: the server would restart for nothing; the next code commit carries them
    say(`${short(main)}: only skipped paths changed since ${short(base)} (${files.length} files) — no test run, no release`);
    memo.done = main;
    return 'skipped';
  }
  const r = await accept(cfg, main, release, say);
  if (r !== 'skip') memo.done = main;
  return r;
}

async function run(cfg, { once = false } = {}) {
  const P = paths(cfg);
  const say = logger('robot', P.log);
  const l = lock(P.dir, 'robot');
  if (!l.ok) { say(`already running (PID ${l.pid})`); return 3; }
  const memo = { done: (readJson(P.status, {}) || {}).sha || '' };
  say(`watching ${cfg.remote}/${cfg.mainBranch} → tests → ${cfg.remote}/${cfg.releaseBranch} (checkout ${cfg.root})`);
  for (;;) {
    const r = await pass(cfg, memo, say);
    if (once) return r === 'red' ? 2 : 0;
    if (r === 'green' || r === 'red') continue;   // main may have moved during the run
    await sleep((cfg.robot.pollSec || 60) * 1000);
  }
}

module.exports = { run, pass, accept, paths };
