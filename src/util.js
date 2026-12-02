'use strict';
const fs = require('fs');
const path = require('path');

// ---- single instance lock: <dir>/<name>.pid holds the owner's PID ----
function alive(pid) {
  if (!pid || !Number.isInteger(pid)) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
}
const holder = (file) => { try { return Number(String(fs.readFileSync(file, 'utf8')).trim()) || 0; } catch { return 0; } };
function lock(dir, name) {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${name}.pid`);
  const pid = holder(file);
  if (pid && pid !== process.pid && alive(pid)) return { ok: false, pid, file };
  fs.writeFileSync(file, String(process.pid));
  process.on('exit', () => { try { if (holder(file) === process.pid) fs.unlinkSync(file); } catch { /* gone */ } });
  return { ok: true, pid: process.pid, file };
}

// ---- JSON state written atomically ----
function readJson(file, dflt) { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return dflt; } }
function writeJson(file, obj) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(`${file}.tmp`, JSON.stringify(obj, null, 1));
  fs.renameSync(`${file}.tmp`, file);
}
const appendLine = (file, line) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.appendFileSync(file, `${new Date().toISOString()} ${line}\n`); };

// ---- logging ----
function logger(tag, file) {
  return (msg) => {
    const line = `${new Date().toISOString().slice(0, 19).replace('T', ' ')} [${tag}] ${msg}`;
    console.log(line);
    if (file) { try { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.appendFileSync(file, `${line}\n`); } catch { /* best effort */ } }
  };
}

// ---- notifications: Telegram and/or a webhook, best effort ----
async function notify(cfg, event, text) {
  const n = cfg.notify || {};
  if (event === 'green' && !n.onGreen) return;
  const jobs = [];
  if (n.telegram && n.telegram.token && n.telegram.chatId) {
    const base = process.env.TRUNKGUARD_TG_API || 'https://api.telegram.org';
    jobs.push(fetch(`${base}/bot${n.telegram.token}/sendMessage`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: n.telegram.chatId, text: `trunkguard: ${text}` }), signal: AbortSignal.timeout(15000) }));
  }
  if (n.webhook) {
    jobs.push(fetch(n.webhook, { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ source: 'trunkguard', event, text }), signal: AbortSignal.timeout(15000) }));
  }
  await Promise.allSettled(jobs);
}

module.exports = { alive, holder, lock, readJson, writeJson, appendLine, logger, notify };
