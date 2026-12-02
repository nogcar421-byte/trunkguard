'use strict';
// serve (real CLI process + real app): deploy a good release; crash at start → rollback; /health 500 → rollback;
// rolled-back commit is never retried; busy app → deploy waits; crash outside deploy → restart
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { check, done, git, commit, makeRepo, cloneAt, freePort, waitFor, get, busyServer } = require('./kit');
const { stopTree } = require('../src/proc');

(async () => {
  const port = await freePort();
  const busy = { busy: false };
  const bs = await busyServer(busy);
  const cfg = {
    serve: { start: 'node app.js', env: { PORT: String(port) }, healthUrl: `http://127.0.0.1:${port}/health`, healthTimeoutSec: 6, stableSec: 1,
      busyUrl: `http://127.0.0.1:${bs.address().port}/busy`, pollSec: 0.5, install: '', stopTimeoutSec: 3, crash: { max: 3, spanMin: 10, delaySec: 0.2 } },
  };
  const { origin, dev, c0 } = makeRepo(cfg);
  const live = cloneAt(origin, 'release');
  const bin = path.join(__dirname, '..', 'bin', 'trunkguard.js');
  const out = [];
  const sv = spawn(process.execPath, [bin, 'serve'], { cwd: live, env: { ...process.env, TRUNKGUARD_TICK_MS: '200' }, windowsHide: true });
  sv.stdout.on('data', (d) => out.push(String(d)));
  sv.stderr.on('data', (d) => out.push(String(d)));
  const health = () => get(`http://127.0.0.1:${port}/health`);
  const head = () => git(live, 'rev-parse', 'HEAD');
  const state = () => { try { return JSON.parse(fs.readFileSync(path.join(live, '.trunkguard', 'serve', 'state.json'), 'utf8')); } catch { return {}; } };
  const release = (files, msg) => { const sha = commit(dev, files, msg); git(dev, 'push', '-q', 'origin', 'HEAD:main'); git(dev, 'push', '-q', 'origin', 'HEAD:release'); return sha; };
  const log = () => out.join('');

  try {
    check('serve starts the app on the release commit', !!await waitFor(async () => (await health()).body === 'v1') && head() === c0, log().slice(-800));

    const v2 = release({ 'version.txt': 'v2' }, 'v2');
    check('new release → deployed, app answers v2', !!await waitFor(async () => (await health()).body === 'v2' && state().current === v2), log().slice(-800));

    const crash = release({ 'mode.txt': 'crash', 'version.txt': 'v3' }, 'agent: crashes at start');
    check('release that crashes at start → rolled back to v2, still serving', !!await waitFor(async () => (state().bad || []).includes(crash) && head() === v2 && (await health()).body === 'v2'), log().slice(-1200));
    check('rollback recorded with the reason', (state().history || []).some((h) => h.result === 'rolledBack' && h.to === crash && /exited/.test(h.reason)));

    await new Promise((r) => setTimeout(r, 2000));
    check('rolled-back commit is not retried automatically', head() === v2 && (state().history || []).filter((h) => h.to === crash).length === 1);

    const sick = release({ 'mode.txt': 'sick', 'version.txt': 'v4' }, 'agent: health 500');
    check('release with failing /health → rolled back to v2', !!await waitFor(async () => (state().bad || []).includes(sick) && head() === v2 && (await health()).body === 'v2'), log().slice(-1200));

    busy.busy = true; busy.why = 'job in progress';
    const v5 = release({ 'mode.txt': 'ok', 'version.txt': 'v5' }, 'v5');
    await new Promise((r) => setTimeout(r, 2500));
    check('app busy → deploy waits (still v2)', head() === v2 && (await health()).body === 'v2' && /safe window: job in progress/.test(log()));
    busy.busy = false;
    check('app free again → v5 deployed', !!await waitFor(async () => (await health()).body === 'v5' && state().current === v5), log().slice(-800));

    await get(`http://127.0.0.1:${port}/crash`);
    check('app crashes on its own → restarted, serving again', !!await waitFor(async () => /app crashed \(exit 3\)/.test(log()) && (await health()).body === 'v5'), log().slice(-800));
  } finally {
    await stopTree(sv, 5000);
    bs.close();
    await waitFor(async () => (await health()).status === 0, 8000);
  }
  check('stopping serve stops the app too', (await health()).status === 0);
  done();
})();
