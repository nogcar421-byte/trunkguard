'use strict';
// Supervisor for the live checkout. Keeps the app running and moves it to new release commits:
//   new commit on <remote>/<release> → wait for a safe window (busyUrl) → stop app → git reset to it →
//   install if lockfiles changed → optional check command → start app → health check (healthUrl answers 2xx,
//   then the app must stay up for stableSec). Any failure → back to the previous commit, the bad commit is
//   remembered and never deployed again automatically. Crashes outside a deploy → restart, with a limit.
const fs = require('fs');
const path = require('path');
const { git, revParse, isAncestor, changedFiles, sh, start, stopTree, exited, short, sleep } = require('./proc');
const { lock, readJson, writeJson, logger, notify } = require('./util');

const TICK_MS = Number(process.env.TRUNKGUARD_TICK_MS) || 1000;

function paths(cfg) {
  const dir = path.join(cfg.stateDir, 'serve');
  return { dir, state: path.join(dir, 'state.json'), log: path.join(dir, 'serve.log'), trigger: path.join(dir, 'deploy-now'), runs: path.join(dir, 'runs') };
}

async function probe(url, timeoutMs = 5000) {
  try { const r = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) }); return { ok: r.ok, status: r.status, body: await r.text().catch(() => '') }; }
  catch (e) { return { ok: false, status: 0, body: e.message }; }
}

// busyUrl: 2xx {"busy":false} → free; {"busy":true,"why":"…"} or HTTP 423/503 → busy; unreachable → busy
async function safeWindow(cfg) {
  if (!cfg.serve.busyUrl) return { ok: true, why: '' };
  const r = await probe(cfg.serve.busyUrl);
  if (r.status === 423 || r.status === 503) return { ok: false, why: `app is busy (HTTP ${r.status})` };
  if (!r.ok) return { ok: false, why: `busyUrl unreachable (${r.status || r.body})` };
  try { const j = JSON.parse(r.body || '{}'); return j.busy ? { ok: false, why: j.why || 'app is busy' } : { ok: true, why: '' }; }
  catch { return { ok: true, why: '' }; }
}

class Serve {
  constructor(cfg) {
    this.cfg = cfg;
    this.P = paths(cfg);
    this.say = logger('serve', this.P.log);
    this.child = null;
    this.crashes = [];
    this.lastPoll = 0;
    this.stopping = false;
    this.st = readJson(this.P.state, {}) || {};
    this.st.bad = this.st.bad || [];
    this.st.history = this.st.history || [];
  }

  save() { writeJson(this.P.state, this.st); }
  head() { return revParse(this.cfg.root, 'HEAD'); }
  record(rec) { this.st.history.push({ at: new Date().toISOString(), ...rec }); if (this.st.history.length > 50) this.st.history.splice(0, this.st.history.length - 50); this.save(); }

  startApp() {
    const S = this.cfg.serve;
    this.child = start(S.start, { cwd: this.cfg.root, env: { ...(S.env || {}), TRUNKGUARD_SUPERVISED: '1' } });
    this.child.startedAt = Date.now();
    this.say(`app started at ${short(this.head())} (PID ${this.child.pid}): ${S.start}`);
  }
  async stopApp() { if (this.child) { await stopTree(this.child, (this.cfg.serve.stopTimeoutSec || 15) * 1000); this.child = null; } }

  installIfNeeded(from, to) {
    const S = this.cfg.serve;
    if (!S.install || !from || !changedFiles(this.cfg.root, from, to).some((f) => (S.installWhen || []).includes(f))) return '';
    this.say(`dependencies changed — ${S.install}`);
    const r = sh(S.install, { cwd: this.cfg.root, timeoutMs: 20 * 60e3, logFile: path.join(this.P.runs, `${short(to)}.install.txt`) });
    return r.ok ? '' : `install failed (exit ${r.code})`;
  }

  moveTo(to, from) {
    const r = git(this.cfg.root, 'reset', '--hard', '-q', to);
    if (!r.ok) return `git reset to ${short(to)} failed: ${r.err.slice(0, 200)}`;
    const inst = this.installIfNeeded(from, to);
    if (inst) return inst;
    if (this.cfg.serve.check) {
      const c = sh(this.cfg.serve.check, { cwd: this.cfg.root, timeoutMs: 10 * 60e3, logFile: path.join(this.P.runs, `${short(to)}.check.txt`) });
      if (!c.ok) return `check command failed (exit ${c.code})`;
    }
    return '';
  }

  // healthy = healthUrl answers 2xx within healthTimeoutSec, then the app keeps running for stableSec
  async healthy() {
    const S = this.cfg.serve, child = this.child;
    if (S.healthUrl) {
      const until = Date.now() + (S.healthTimeoutSec || 60) * 1000;
      let last = '';
      for (;;) {
        if (exited(child)) return `app exited (code ${child.exitCode}) before health check passed`;
        const r = await probe(S.healthUrl);
        if (r.ok) break;
        last = r.status ? `HTTP ${r.status}` : r.body;
        if (Date.now() > until) return `health check failed: ${S.healthUrl} → ${last}`;
        await sleep(1000);
      }
    }
    const stableUntil = Date.now() + (S.stableSec || 0) * 1000;
    while (Date.now() < stableUntil) {
      if (exited(child)) return `app exited (code ${child.exitCode}) within ${S.stableSec}s after start`;
      if (S.healthUrl) { const r = await probe(S.healthUrl); if (!r.ok) return `health check failed after start: ${r.status ? `HTTP ${r.status}` : r.body}`; }
      await sleep(1000);
    }
    return '';
  }

  async deploy(to) {
    const from = this.head();
    const subject = git(this.cfg.root, 'log', '-1', '--format=%s', to).out.slice(0, 100);
    this.say(`deploying ${short(from)} → ${short(to)} "${subject}"`);
    await this.stopApp();
    let why = this.moveTo(to, from);
    if (!why) { this.startApp(); why = await this.healthy(); }
    if (!why) {
      this.st.current = to; this.st.deployedAt = new Date().toISOString();
      this.record({ result: 'ok', from, to, subject });
      this.say(`deployed ${short(to)} — healthy`);
      await notify(this.cfg, 'deployed', `✅ deployed ${short(to)} "${subject}"`);
      return true;
    }
    await this.rollback(from, to, why, subject);
    return false;
  }

  async rollback(from, to, why, subject = '') {
    this.say(`ROLLBACK ${short(to)} → ${short(from)}: ${why}`);
    await this.stopApp();
    const r = git(this.cfg.root, 'reset', '--hard', '-q', from);
    if (r.ok) this.installIfNeeded(to, from);
    this.st.bad = [...new Set([...this.st.bad, to])].slice(-50);
    this.record({ result: 'rolledBack', from, to, subject, reason: why });
    await notify(this.cfg, 'rollback', `↩️ rolled back ${short(to)} "${subject}" → ${short(from)}: ${why}`);
    if (!r.ok) { this.say(`cannot return to ${short(from)}: ${r.err.slice(0, 200)} — stopping`); return this.fatal(`rollback failed: ${r.err.slice(0, 150)}`); }
    this.startApp();
    const after = await this.healthy();
    if (after) return this.fatal(`app is unhealthy even after rollback to ${short(from)}: ${after}`);
    this.say(`back on ${short(from)} — healthy`);
  }

  async fatal(msg) {
    this.say(`STOPPED: ${msg}`);
    await notify(this.cfg, 'stopped', `⛔ stopped: ${msg}`);
    this.stopping = true;
    await this.stopApp();
    this.exitCode = 1;
  }

  // is there a release commit we should deploy now?
  candidate() {
    const { root, remote, releaseBranch } = this.cfg;
    git(root, 'fetch', '-q', remote, `+refs/heads/${releaseBranch}:refs/remotes/${remote}/${releaseBranch}`);
    const rel = revParse(root, `${remote}/${releaseBranch}`), head = this.head();
    if (!rel || rel === head) return { status: 'uptodate' };
    if (this.st.bad.includes(rel)) return { status: 'bad', why: `${short(rel)} was rolled back before` };
    if (!isAncestor(root, head, rel)) return { status: 'diverged', why: `${short(head)} is not in ${releaseBranch}` };
    if (git(root, 'status', '--porcelain', '--untracked-files=no').out) return { status: 'dirty', why: 'tracked files were edited by hand in the live checkout' };
    return { status: 'available', to: rel };
  }

  async onCrash(code) {
    const C = this.cfg.serve.crash || {};
    const life = Math.round((Date.now() - (this.child ? this.child.startedAt : Date.now())) / 1000);
    this.child = null;
    const now = Date.now();
    this.crashes.push(now);
    while (this.crashes.length && now - this.crashes[0] > (C.spanMin || 10) * 60e3) this.crashes.shift();
    if (this.crashes.length >= (C.max || 3)) return this.fatal(`app crashed ${this.crashes.length} times in ${C.spanMin || 10} min (last exit code ${code})`);
    this.say(`app crashed (exit ${code}) after ${life}s — restart in ${C.delaySec ?? 5}s (${this.crashes.length}/${C.max || 3})`);
    await notify(this.cfg, 'crash', `⚠️ app crashed (exit ${code}) after ${life}s — restarting (${this.crashes.length}/${C.max || 3})`);
    await sleep((C.delaySec ?? 5) * 1000);
    if (!this.stopping) this.startApp();
  }

  async loop() {
    const S = this.cfg.serve;
    this.startApp();
    let waitingWhy = '';
    while (!this.stopping) {
      await sleep(TICK_MS);
      if (this.stopping) break;
      if (this.child && exited(this.child)) { await this.onCrash(this.child.exitCode); continue; }
      const forced = fs.existsSync(this.P.trigger);
      if (!forced && Date.now() - this.lastPoll < (S.pollSec || 300) * 1000) continue;
      this.lastPoll = Date.now();
      const c = this.candidate();
      if (c.status !== 'available') {
        if (forced) { try { fs.unlinkSync(this.P.trigger); } catch { /* gone */ } }
        if (c.why && c.why !== this.lastWhy) { this.lastWhy = c.why; this.say(`not deploying: ${c.why}`); }
        continue;
      }
      if (!S.auto && !forced) {
        if (c.to !== this.notified) { this.notified = c.to; this.say(`${short(c.to)} is ready — run "trunkguard deploy"`); await notify(this.cfg, 'available', `🆕 ${short(c.to)} is ready to deploy`); }
        continue;
      }
      const w = await safeWindow(this.cfg);
      if (!w.ok) { if (w.why !== waitingWhy) { waitingWhy = w.why; this.say(`waiting for a safe window: ${w.why}`); } this.lastPoll = 0; continue; }
      waitingWhy = '';
      if (forced) { try { fs.unlinkSync(this.P.trigger); } catch { /* gone */ } }
      await this.deploy(c.to);
    }
    await this.stopApp();
    return this.exitCode || 0;
  }
}

async function run(cfg) {
  const P = paths(cfg);
  if (!cfg.serve.start) throw new Error('serve.start is empty in trunkguard.json — the command that runs your app');
  const l = lock(P.dir, 'serve');
  if (!l.ok) { console.log(`[serve] already running (PID ${l.pid})`); return 3; }
  const s = new Serve(cfg);
  const stop = () => { if (!s.stopping) { s.say('stopping (signal)'); s.stopping = true; } };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  s.say(`watching ${cfg.remote}/${cfg.releaseBranch}, auto deploy ${cfg.serve.auto ? 'on' : 'off'}, health ${cfg.serve.healthUrl || '(process only)'}`);
  return s.loop();
}

// "trunkguard deploy": ask a running serve to deploy now (even with auto off)
function requestDeploy(cfg) { const P = paths(cfg); fs.mkdirSync(P.dir, { recursive: true }); fs.writeFileSync(P.trigger, new Date().toISOString()); return P.trigger; }

module.exports = { run, Serve, paths, safeWindow, requestDeploy };
