#!/usr/bin/env node
'use strict';
const path = require('path');
const config = require('../src/config');

const HELP = `trunkguard — only tested commits reach the live server; bad deploys roll back on their own.

Usage:
  trunkguard init [--force]     write trunkguard.json (+ .trunkguard/ in .gitignore)
  trunkguard robot [--once]     in a separate checkout: new commit on main → tests → fast-forward release
  trunkguard serve              in the live checkout: run the app, deploy new release commits, roll back on failure
  trunkguard deploy             ask a running "serve" to deploy the current release now (also with auto: false)
  trunkguard status             main / release / live commit, last test runs, deploys and rollbacks

Options:
  --config <file>               config file (default: ./trunkguard.json)
  --cwd <dir>                   repository directory (default: current directory)

Docs: https://github.com/nogcar421-byte/trunkguard#readme`;

async function main(argv) {
  const cmd = argv[0];
  const opt = (name) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : ''; };
  const cwd = path.resolve(opt('--cwd') || process.cwd());
  if (!cmd || cmd === 'help' || cmd === '--help' || cmd === '-h') { console.log(HELP); return 0; }
  if (cmd === '--version' || cmd === '-v') { console.log(require('../package.json').version); return 0; }
  if (cmd === 'init') {
    const r = require('../src/init').init(cwd, { force: argv.includes('--force') });
    if (!r.created) { console.log(r.note); return 1; }
    console.log(`created ${r.file}

Next:
  1. Check robot.test and serve.start / serve.healthUrl in trunkguard.json, commit it.
  2. Acceptance checkout for the robot (once):  git worktree add --detach ../${path.basename(cwd)}-accept ${r.cfg.mainBranch}
     then in that folder:                        npx trunkguard robot
  3. In the live checkout (on the release branch): npx trunkguard serve
  4. Let your agents push to ${r.cfg.mainBranch}. Only green commits reach ${r.cfg.releaseBranch} and the server.`);
    return 0;
  }
  // unknown command → help, before the config is even looked for
  if (!['robot', 'serve', 'deploy', 'status'].includes(cmd)) { console.error(`unknown command: ${cmd}\n\n${HELP}`); return 1; }
  const cfg = config.load(cwd, opt('--config'));
  if (cmd === 'robot') return require('../src/robot').run(cfg, { once: argv.includes('--once') });
  if (cmd === 'serve') return require('../src/serve').run(cfg);
  if (cmd === 'deploy') { const f = require('../src/serve').requestDeploy(cfg); console.log(`deploy requested (${f}); a running "trunkguard serve" picks it up within a second or two`); return 0; }
  console.log(require('../src/status').report(cfg));
  return 0;
}

main(process.argv.slice(2)).then((code) => { process.exitCode = code; }, (e) => { console.error(`trunkguard: ${e.message}`); process.exitCode = 1; });
