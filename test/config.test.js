'use strict';
// config: defaults + overrides, env: secrets, skip globs; init: guesses commands, writes .gitignore once
const fs = require('fs');
const path = require('path');
const { check, done, tmp, write } = require('./kit');
const config = require('../src/config');
const { init } = require('../src/init');

const d = tmp('cfg');
let err = '';
try { config.load(d); } catch (e) { err = e.code; }
check('missing config → clear error', err === 'NO_CONFIG');

process.env.TG_TEST_TOKEN = 'secret-123';
write(d, { 'trunkguard.json': JSON.stringify({ robot: { test: 'make test' }, notify: { telegram: { token: 'env:TG_TEST_TOKEN' } } }) });
const cfg = config.load(d);
check('overrides merge with defaults', cfg.robot.test === 'make test' && cfg.robot.retries === 1 && cfg.serve.crash.max === 3);
check('"env:NAME" values come from the environment', cfg.notify.telegram.token === 'secret-123');
check('state lives in .trunkguard/', cfg.stateDir === path.join(d, '.trunkguard'));

const docs = ['**/*.md', 'docs/**'];
check('skip globs: README.md, docs/a/b.png, src/x/README.md match',
  ['README.md', 'docs/a/b.png', 'src/x/README.md'].every((f) => config.matchAny(f, docs)));
check('skip globs: src/app.js, docs.js, package.json do not match',
  ['src/app.js', 'docs.js', 'package.json'].every((f) => !config.matchAny(f, docs)));

const p = tmp('init');
write(p, { 'package.json': JSON.stringify({ scripts: { test: 'vitest run', start: 'node server.js' } }), 'pnpm-lock.yaml': '' });
const r = init(p);
const written = JSON.parse(fs.readFileSync(path.join(p, 'trunkguard.json'), 'utf8'));
check('init guesses pnpm, test and start', r.created && /pnpm/.test(written.robot.test) && /pnpm/.test(written.robot.install) && /start/.test(written.serve.start));
check('init adds .trunkguard/ to .gitignore', /\.trunkguard\//.test(fs.readFileSync(path.join(p, '.gitignore'), 'utf8')));
check('init does not overwrite without --force', init(p).created === false);
init(p, { force: true });
check('.gitignore line is not duplicated', fs.readFileSync(path.join(p, '.gitignore'), 'utf8').split('.trunkguard/').length === 2);
done();
