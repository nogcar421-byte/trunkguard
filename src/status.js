'use strict';
const fs = require('fs');
const path = require('path');
const { git, revParse, short } = require('./proc');
const { readJson, holder, alive } = require('./util');
const robot = require('./robot');
const serve = require('./serve');

function tail(file, n) { try { return fs.readFileSync(file, 'utf8').trim().split('\n').slice(-n); } catch { return []; } }

function report(cfg) {
  const { root, remote, mainBranch: m, releaseBranch: r } = cfg;
  git(root, 'fetch', '-q', remote);
  const head = revParse(root, 'HEAD'), main = revParse(root, `${remote}/${m}`), rel = revParse(root, `${remote}/${r}`);
  const behind = rel && main ? git(root, 'rev-list', '--count', `${rel}..${main}`).out : '?';
  const RP = robot.paths(cfg), SP = serve.paths(cfg);
  const running = (dir, name) => { const pid = holder(path.join(dir, `${name}.pid`)); return pid && alive(pid) ? `running (PID ${pid})` : 'not running'; };
  const rs = readJson(RP.status, null), ss = readJson(SP.state, null);
  const lines = [
    `checkout   ${root}`,
    `HEAD       ${short(head)}  ${git(root, 'log', '-1', '--format=%s', head).out.slice(0, 70)}`,
    `${m.padEnd(10)} ${short(main) || '—'}`,
    `${r.padEnd(10)} ${short(rel) || '— (not created yet)'}   ${behind !== '?' && behind !== '0' ? `${behind} commit(s) on ${m} not released yet` : ''}`,
    '',
    `robot      ${running(RP.dir, 'robot')}`,
    rs ? `  last run ${short(rs.sha)} ${rs.ok ? 'GREEN' : 'RED'} ${rs.ok ? '' : rs.reason} (${rs.at})` : '  no runs here (the robot runs in its own checkout)',
    ...tail(RP.history, 5).map((l) => `  ${l}`),
    '',
    `serve      ${running(SP.dir, 'serve')}`,
    ss && ss.current ? `  current  ${short(ss.current)} since ${ss.deployedAt}` : '  no deploys recorded in this checkout',
    ss && ss.bad && ss.bad.length ? `  blocked  ${ss.bad.slice(-5).map(short).join(', ')} (rolled back — never redeployed; push a fix to main)` : '',
    ...((ss && ss.history) || []).slice(-5).map((h) => `  ${h.at} ${h.result} ${short(h.from)} → ${short(h.to)}${h.reason ? ` — ${h.reason}` : ''}`),
  ];
  return lines.filter((l) => l !== null).join('\n');
}

module.exports = { report };
