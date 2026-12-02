<!-- Paste into your repo's AGENTS.md / CLAUDE.md / .cursorrules so coding agents follow the flow. -->

## Shipping

- Commit and push to `main`. Never push to `release`, never force-push.
- A robot runs the full test suite on every new `main` commit. Only green commits reach `release`,
  and only `release` reaches the live server.
- If your push turns the robot red, the server keeps running the last green commit. Fix forward on `main`.
- Run `npx trunkguard status` to see what is live, what is waiting, and the last test results.
- Docs-only commits (`*.md`, `docs/**`) are not tested and do not trigger a deploy.
