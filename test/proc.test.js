'use strict';
// stopTree: stops the whole process tree quickly (no waiting out the timeout when the OS refuses a graceful stop)
const { check, done, tmp, write } = require('./kit');
const { start, stopTree, exited } = require('../src/proc');

(async () => {
  const d = tmp('proc');
  write(d, { 'idle.js': 'setInterval(() => {}, 1000);\n' });
  const child = start('node idle.js', { cwd: d, env: {} });
  await new Promise((r) => setTimeout(r, 800));
  const t = Date.now();
  await stopTree(child, 10000);
  const ms = Date.now() - t;
  check(`app stopped (${ms} ms)`, exited(child));
  check('stop does not wait out the 10 s timeout', ms < 4000);
  done();
})();
