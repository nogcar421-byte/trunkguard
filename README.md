# trunkguard

**Let AI agents push straight to `main`. Only tested commits reach your server — and a bad deploy rolls itself back.**

[![npm](https://img.shields.io/npm/v/trunkguard)](https://www.npmjs.com/package/trunkguard) ![zero dependencies](https://img.shields.io/badge/dependencies-0-brightgreen) ![node](https://img.shields.io/node/v/trunkguard)

![trunkguard demo: the robot stops a commit that breaks the tests; serve rolls back a commit that crashes on start](docs/demo.svg)

<sub>Replay of a real run (`scripts/demo-svg.js`): one red commit never leaves `main`, one green-but-broken commit is rolled back in about a second.</sub>

Coding agents (Claude Code, Codex, Cursor, Aider…) commit fast and often. Pull-request review doesn't keep up,
and "just push to main" means the first broken commit takes your app down. trunkguard sits between `main` and
the running app:

```
 agents ──push──▶ main ──▶ robot: tests ──green──▶ release ──▶ serve: deploy in a safe window
                               │                                  │
                               └─red──▶ release stays put         ├─ healthy?  keep it
                                        (you get a message)       └─ not?      roll back + never retry that commit
```

- **Robot** — watches `main`, runs your test command on every new commit in its own checkout, and
  fast-forwards `release` only when it's green. Red → `release` stays on the last green commit.
- **Serve** — runs your app from the `release` checkout. On a new release commit it waits until the app is
  not busy, restarts on the new code, checks health, and rolls back automatically if the app crashes or
  answers unhealthy. Also restarts the app if it crashes on its own (with a limit).
- **Zero dependencies.** One `npx` command, Node ≥ 18, Linux / macOS / Windows. Works with any stack —
  the app is just a shell command and an optional health URL.

No CI service, no containers, no webhooks to set up. Your git remote is the only shared piece.

## Quick start

```bash
cd myapp
npx trunkguard init              # writes trunkguard.json, adds .trunkguard/ to .gitignore
# edit trunkguard.json: robot.test, serve.start, serve.healthUrl — then commit it
git push origin main:release     # once: create the release branch from a known-good commit
```

**Robot** — in a separate checkout (it switches commits while testing, so not your working copy):

```bash
git worktree add --detach ../myapp-accept main
cd ../myapp-accept && npx trunkguard robot
```

**Server** — in the checkout that runs your app, on the `release` branch:

```bash
git clone -b release <your-remote> /srv/myapp
cd /srv/myapp && npx trunkguard serve
```

Robot and server can be on the same machine or different ones. Keep both running with systemd, a scheduled task,
pm2 — see [`examples/`](examples). Then tell your agents the rule ([`examples/AGENTS.md`](examples/AGENTS.md)):
*push to `main`, never to `release`*.

```bash
npx trunkguard status
```

```
checkout   /srv/myapp
HEAD       9f8e7d6  fix flaky date test
main       a1b2c3d
release    9f8e7d6   1 commit(s) on main not released yet

robot      running (PID 4120)
  last run a1b2c3d RED tests failed (exit 1) (2026-12-02T13:58:10.512Z)
  2026-12-02T13:51:02.004Z 9f8e7d6 GREEN (41s) → release — fix flaky date test
  2026-12-02T13:58:10.512Z a1b2c3d RED tests failed (exit 1) (38s) — agent: add CSV export

serve      running (PID 3988)
  current  9f8e7d6 since 2026-12-02T14:02:44.120Z
  blocked  5c4d3e2 (rolled back — never redeployed; push a fix to main)
  2026-12-02T13:40:12.871Z rolledBack 7a6b5c4 → 5c4d3e2 — app exited (code 1) before health check passed
  2026-12-02T14:02:44.120Z ok 7a6b5c4 → 9f8e7d6
```

`status` shows robot details in the robot's checkout and deploy details in the live one.

## What counts as "healthy"

A deploy succeeds when:

1. the optional `serve.check` command passes (migrations, a smoke script…),
2. `serve.healthUrl` answers **2xx** within `healthTimeoutSec`,
3. the app keeps running — and keeps answering 2xx — for `stableSec` more seconds.

Without `healthUrl`, "the process is still running after `stableSec`" is the check.
Anything else → `git reset` back to the previous commit, restart, notify. The failed commit is remembered and is
**not deployed again** — push a fix to `main` and it flows through the robot as usual. If the app is unhealthy even
after the rollback, serve stops and tells you, instead of looping.

## Safe window (`busyUrl`)

Restarting in the middle of a job is often worse than a bug. If `serve.busyUrl` is set, deploys wait while it
answers:

| Response                              | Meaning |
|---------------------------------------|---------|
| `2xx {"busy": false}`                 | free — deploy now |
| `2xx {"busy": true, "why": "..."}`    | wait (the reason goes to the log) |
| `423` or `503`                        | wait |
| no answer                             | wait |

A minimal Express version is in [`examples/health.js`](examples/health.js).

## Configuration

`trunkguard.json` in the repo root. Everything has a default; `init` writes a starting point.
Any string value `"env:NAME"` is read from the environment, so tokens never get committed.

| Key | Default | |
|---|---|---|
| `remote` / `mainBranch` / `releaseBranch` | `origin` / `main` / `release` | |
| `robot.test` | `npm test` | green = exit code 0 |
| `robot.install` | `npm ci` | run when a lockfile changed or `node_modules` is missing; `""` to disable |
| `robot.skip` | `["**/*.md", "docs/**"]` | commits touching only these are not tested and don't move `release` |
| `robot.retries` | `1` | re-run a red suite; green on re-run = passed, marked *flaky* |
| `robot.pollSec` / `robot.timeoutMin` | `60` / `60` | |
| `serve.start` | — | command that runs the app (required) |
| `serve.env` | `{}` | extra environment for the app |
| `serve.healthUrl` | — | see above |
| `serve.healthTimeoutSec` / `serve.stableSec` | `60` / `30` | |
| `serve.busyUrl` | — | see above |
| `serve.pollSec` | `300` | how often to look for a new release commit |
| `serve.auto` | `true` | `false` = only notify; deploy with `trunkguard deploy` |
| `serve.install` / `serve.check` | `npm ci` / — | |
| `serve.crash` | `{max: 3, spanMin: 10, delaySec: 5}` | more than `max` crashes in `spanMin` → stop and alert |
| `notify.telegram` | `{token, chatId}` | Telegram bot messages |
| `notify.webhook` | — | POST `{"source":"trunkguard","event":"...","text":"..."}` |
| `notify.onGreen` | `false` | also message on every green run (red, rollbacks and crashes are always sent) |

Full example: [`examples/trunkguard.json`](examples/trunkguard.json).

## Commands

```
trunkguard init [--force]   write trunkguard.json (+ .trunkguard/ in .gitignore)
trunkguard robot [--once]   test new main commits, fast-forward release on green
trunkguard serve            run the app, deploy new release commits, roll back on failure
trunkguard deploy           ask a running serve to deploy the current release now
trunkguard status           main / release / live, last runs, deploys, rollbacks

--cwd <dir>  --config <file>
```

Logs and state live in `.trunkguard/` next to the config (test output per commit in `.trunkguard/robot/runs/`).
Only one robot and one serve run per checkout (pid lock).

## Guarantees and non-goals

- `release` only ever moves **forward** to a commit that passed the tests. trunkguard never force-pushes.
- The live checkout is only moved to commits that are on `release`. Hand-edited tracked files in it block deploys
  (it tells you why) instead of being overwritten.
- It's a single-server tool. For fleets, blue-green or canaries use a real deploy system — trunkguard is for the
  one box running your side project, internal tool or bot, where "an agent broke prod at 3am" is the actual risk.
- It doesn't replace code review; it makes sure that what isn't reviewed at least passes the tests and boots.

To protect `release` on GitHub/GitLab, allow pushes to it only from the account the robot uses.

## Development

```bash
npm test     # real git repos + a real tiny app in temp folders: robot, serve (deploy, rollback, busy, crash), config
```

## License

MIT
