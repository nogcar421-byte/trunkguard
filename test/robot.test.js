'use strict';
// robot: green → release moves; red → release stays; docs-only → no run, no release; fix after red → green
const fs = require('fs');
const path = require('path');
const { check, done, git, commit, makeRepo, cloneAt } = require('./kit');
const config = require('../src/config');
const robot = require('../src/robot');

(async () => {
  const { origin, dev, c0 } = makeRepo({ robot: { test: 'node check.js', install: '', retries: 0 } });
  const accept = cloneAt(origin, 'main');
  const cfg = config.load(accept);
  const memo = { done: '' };
  const quiet = () => {};
  const rel = () => git(dev, 'ls-remote', 'origin', 'refs/heads/release').split(/\s+/)[0];
  const runs = () => fs.existsSync(robot.paths(cfg).runs) ? fs.readdirSync(robot.paths(cfg).runs) : [];

  check('nothing new on main — idle', await robot.pass(cfg, memo, quiet) === 'idle' && rel() === c0);

  const good = commit(dev, { 'version.txt': 'v2' }, 'feature: v2'); git(dev, 'push', '-q', 'origin', 'main');
  check('passing commit — GREEN, release fast-forwarded', await robot.pass(cfg, memo, quiet) === 'green' && rel() === good);

  const bad = commit(dev, { 'result.txt': 'fail' }, 'agent broke the tests'); git(dev, 'push', '-q', 'origin', 'main');
  check('failing commit — RED, release stays on the last green', await robot.pass(cfg, memo, quiet) === 'red' && rel() === good);
  const st = JSON.parse(fs.readFileSync(robot.paths(cfg).status, 'utf8'));
  check('status and history record the red run', st.ok === false && st.sha === bad && /RED/.test(fs.readFileSync(robot.paths(cfg).history, 'utf8')));

  const before = runs().length;
  const docs = commit(dev, { 'README.md': '# demo\nmore docs\n' }, 'docs only'); git(dev, 'push', '-q', 'origin', 'main');
  check('docs-only commit — no test run, release not moved', await robot.pass(cfg, memo, quiet) === 'skipped' && runs().length === before && rel() === good);
  void docs;

  const fix = commit(dev, { 'result.txt': 'pass' }, 'fix tests'); git(dev, 'push', '-q', 'origin', 'main');
  check('fix after red — GREEN, release carries the docs commit too', await robot.pass(cfg, memo, quiet) === 'green' && rel() === fix);

  // flaky: fails once, passes on re-run
  const cfg2 = { ...cfg, robot: { ...cfg.robot, retries: 1, test: 'node -e "const f=\'.flaky\';const fs=require(\'fs\');if(fs.existsSync(f)){process.exit(0)}fs.writeFileSync(f,\'1\');process.exit(1)"' } };
  commit(dev, { 'version.txt': 'v3' }, 'v3'); git(dev, 'push', '-q', 'origin', 'main');
  const flakySha = git(dev, 'rev-parse', 'HEAD');
  check('flaky test — re-run passes, release moves and run marked flaky', await robot.pass(cfg2, memo, quiet) === 'green' && rel() === flakySha
    && JSON.parse(fs.readFileSync(robot.paths(cfg).status, 'utf8')).flaky === true);
  try { fs.unlinkSync(path.join(accept, '.flaky')); } catch { /* fine */ }
  done();
})();
