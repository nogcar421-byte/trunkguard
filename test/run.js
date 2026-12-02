'use strict';
// runs every test/*.test.js in its own process, one after another
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const only = process.argv[2] || '';
const files = fs.readdirSync(__dirname).filter((f) => f.endsWith('.test.js') && f.includes(only)).sort();
let failed = 0;
for (const f of files) {
  console.log(`\n# ${f}`);
  const r = spawnSync(process.execPath, [path.join(__dirname, f)], { stdio: 'inherit', timeout: 5 * 60 * 1000 });
  if (r.status !== 0) { failed++; console.log(`# ${f} FAILED (exit ${r.status}${r.signal ? `, ${r.signal}` : ''})`); }
}
console.log(`\n${files.length - failed}/${files.length} test files passed`);
process.exit(failed ? 1 : 0);
