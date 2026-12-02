'use strict';
const fs = require('fs');
const path = require('path');

const LOCKFILES = ['package-lock.json', 'npm-shrinkwrap.json', 'yarn.lock', 'pnpm-lock.yaml'];

const DEFAULTS = {
  remote: 'origin',
  mainBranch: 'main',
  releaseBranch: 'release',
  robot: {
    test: 'npm test',
    install: 'npm ci',
    installWhen: LOCKFILES,
    skip: ['**/*.md', 'docs/**'],
    retries: 1,
    pollSec: 60,
    timeoutMin: 60,
  },
  serve: {
    start: '',
    env: {},
    healthUrl: '',
    healthTimeoutSec: 60,
    stableSec: 30,
    busyUrl: '',
    pollSec: 300,
    auto: true,
    install: 'npm ci',
    installWhen: LOCKFILES,
    check: '',
    stopTimeoutSec: 15,
    crash: { max: 3, spanMin: 10, delaySec: 5 },
  },
  notify: {
    telegram: { token: '', chatId: '' },
    webhook: '',
    onGreen: false,
  },
};

const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);
function merge(base, over) {
  const out = { ...base };
  for (const [k, v] of Object.entries(over || {})) out[k] = isObj(v) && isObj(base[k]) ? merge(base[k], v) : v;
  return out;
}

// "env:NAME" → process.env.NAME, so secrets stay out of the committed config
function resolveEnv(v) {
  if (typeof v === 'string' && v.startsWith('env:')) return process.env[v.slice(4)] || '';
  if (Array.isArray(v)) return v.map(resolveEnv);
  if (isObj(v)) return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, resolveEnv(x)]));
  return v;
}

function load(cwd = process.cwd(), file = '') {
  const p = path.resolve(cwd, file || 'trunkguard.json');
  if (!fs.existsSync(p)) {
    const e = new Error(`no config: ${p} — run "trunkguard init" first`);
    e.code = 'NO_CONFIG';
    throw e;
  }
  let raw;
  try { raw = JSON.parse(fs.readFileSync(p, 'utf8')); } catch (e) { throw new Error(`bad JSON in ${p}: ${e.message}`); }
  const cfg = resolveEnv(merge(DEFAULTS, raw));
  cfg.file = p;
  cfg.root = path.dirname(p);
  cfg.stateDir = path.join(cfg.root, '.trunkguard');
  return cfg;
}

// minimal glob: ** any path, * any except "/", ? one char
function globToRe(g) {
  let re = '';
  for (let i = 0; i < g.length; i++) {
    const c = g[i];
    if (c === '*' && g[i + 1] === '*') { re += '.*'; i++; if (g[i + 1] === '/') i++; }
    else if (c === '*') re += '[^/]*';
    else if (c === '?') re += '[^/]';
    else re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${re}$`);
}
const matchAny = (file, globs) => (globs || []).some((g) => globToRe(g).test(file));

module.exports = { DEFAULTS, LOCKFILES, load, merge, resolveEnv, globToRe, matchAny };
