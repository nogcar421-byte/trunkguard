'use strict';
// builds docs/demo.svg — an animated terminal replay of a real trunkguard run (log lines from robot and serve)
const fs = require('fs');
const path = require('path');

const L = [
  ['#', '# an agent pushes a commit that breaks the tests'],
  ['agent', 'git push origin main   "add CSV export"'],
  ['robot', 'testing 4b63dc7: npm test'],
  ['robot', 'RED 4b63dc7: tests failed (exit 1) — release stays at 9b5c011'],
  ['#', '# the server never sees it. the agent fixes it'],
  ['agent', 'git push origin main   "fix CSV export test"'],
  ['robot', 'GREEN 85b18aa (14s) — release = 85b18aa'],
  ['serve', 'deploying 9b5c011 → 85b18aa "fix CSV export test"'],
  ['serve', 'deployed 85b18aa — healthy'],
  ['#', '# tests pass, but the app crashes on start'],
  ['agent', 'git push origin main   "read config from new env var"'],
  ['robot', 'GREEN a293bbe (15s) — release = a293bbe'],
  ['serve', 'deploying 85b18aa → a293bbe "read config from new env var"'],
  ['serve', 'ROLLBACK a293bbe → 85b18aa: app exited (code 1) before health check passed'],
  ['serve', 'back on 85b18aa — healthy'],
  ['serve', 'not deploying: a293bbe was rolled back before'],
];
const COLOR = { agent: '#79c0ff', robot: '#e3b341', serve: '#56d364', '#': '#8b949e' };
const RED = /\b(RED|ROLLBACK)\b/;
const TOTAL = 26; // seconds per loop
const W = 900, LH = 22, TOP = 52, H = TOP + L.length * LH + 18;
const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

let t = 0.6; const css = []; const rows = [];
L.forEach(([who, text], i) => {
  t += who === '#' ? 1.4 : who === 'agent' ? 0.9 : 1.1;
  const a = (t / TOTAL) * 100;
  css.push(`@keyframes l${i}{0%,${a.toFixed(2)}%{opacity:0}${(a + 1).toFixed(2)}%,94%{opacity:1}98%,100%{opacity:0}}.l${i}{animation:l${i} ${TOTAL}s linear infinite}`);
  const y = TOP + i * LH;
  const body = who === '#'
    ? `<tspan fill="${COLOR['#']}">${esc(text)}</tspan>`
    : `<tspan fill="${COLOR[who]}">${who.padEnd(6).replace(/ /g, ' ')}</tspan><tspan fill="${RED.test(text) ? '#ff7b72' : '#c9d1d9'}">${esc(text)}</tspan>`;
  rows.push(`<text class="l${i}" x="22" y="${y}">${body}</text>`);
});

const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="trunkguard demo: a failing commit is stopped by the robot, a crashing commit is rolled back by serve">
<style>text{font:13.5px ui-monospace,SFMono-Regular,Menlo,Consolas,'Liberation Mono',monospace;white-space:pre}${css.join('')}</style>
<rect width="${W}" height="${H}" rx="10" fill="#0d1117"/>
<rect width="${W}" height="30" rx="10" fill="#161b22"/><rect y="20" width="${W}" height="10" fill="#161b22"/>
<circle cx="20" cy="15" r="5.5" fill="#ff5f57"/><circle cx="38" cy="15" r="5.5" fill="#febc2e"/><circle cx="56" cy="15" r="5.5" fill="#28c840"/>
<text x="${W / 2}" y="19" text-anchor="middle" fill="#8b949e" style="font-size:12px">trunkguard robot  +  trunkguard serve</text>
${rows.join('\n')}
</svg>
`;
fs.writeFileSync(path.join(__dirname, '..', 'docs', 'demo.svg'), svg);
console.log(`docs/demo.svg ${svg.length} bytes, ${L.length} lines, last line at ${t.toFixed(1)}s of ${TOTAL}s`);
