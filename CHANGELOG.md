# Changelog

Every release, newest first. Upgrading: `npm i -g sentinelle-cli@latest`, then `sentinelle run --dry-run` (it should say "nothing new"), then `sentinelle schedule install`.

## 0.4.1 — 2026-12-07
- Scheduled jobs get a short PATH (node, git, gh, npm, composer, php, the news command, system folders) instead of a copy of the whole shell PATH. Installed a tool after `sentinelle schedule install`? Run it again.
- macOS: scheduled jobs no longer copy `SSH_AUTH_SOCK`, which went stale at the next reboot; launchd hands them a live one.

## 0.4.0 — 2026-12-04
- Node 22 or newer (Node 20 reached its end of life in April 2026).
- The CLI is now written in TypeScript, type-checked in CI and compiled when the package is published. Nothing changes for users: same commands, same config, still no runtime dependency.
- The CLI now lives in `dist/` inside the package. Scheduled jobs installed by 0.3 keep working through the old path; `sentinelle schedule install` moves them to the new one.

## 0.3.1 — 2026-12-03

No change to the tool itself.

- First release published to npm by GitHub Actions (trusted publishing, with provenance); 0.3.0 was published by hand.
- CI: `actions/checkout` 7 and `actions/setup-node` 6.

## 0.3.0 — 2026-12-02

Published on npm as **`sentinelle-cli`** (the command is still `sentinelle`). Coming from a `github:` install: `npm rm -g sentinelle && npm i -g sentinelle-cli`.

- pnpm (7 to 9 and later, lockfile 5.4 to 9), yarn (1 and 2+) and bun (`bun.lock`) projects are audited: production packages read from the lockfile, workspaces included, checked against the npm registry advisories, without the tool installed. Same keys and settings as the npm check: changing package manager does not alert again. Each vulnerability says how to fix it with the project's tool; the fix pull request stays npm and Composer only.
- `bun.lockb` (binary) is still not read; the warning now gives the command that converts it.
- `collector deploy` says whether the Cloudflare account has a paid plan: on the free plan, over-quota requests are refused, never billed.
- README: a Costs section, every free tier and what happens over it.
- Releases are published to npm from GitHub Actions, with provenance.

## 0.2.0 — 2026-11-30

Ready for other machines.

- npm workspaces audited and fixed with their package.json; a monorepo subfolder can be watched.
- GitHub issue bodies cut under the size limit, full report on disk.
- A check failing for more than 48 hours becomes an alert.
- Secrets file for machines without a keychain; SSH agent passed to scheduled jobs.
- Windows refused with a way out (WSL or GitHub Actions); doctor survives a broken config.
- cron and systemd escaping, linger hint, removed node detected.
- Collector: www twin allowed, old browser errors evicted when full, tokens never replaced blindly.
- CI on Linux and macOS, Node 20 to 24.

## 0.1.2 — 2026-11-27

- Warning when the deployed branch has no package.json or composer.json.
- Full report always written to `last-report.md`.
- `add --branch` updates an existing project; clearer errors for unknown names.
- npm: a fix that needs a major version is no longer called compatible.

## 0.1.1 — 2026-11-27

- One fix branch per ecosystem; config validated before every save; `run <unknown name>` fails.
- End of life: a major-only constraint ("^8") no longer matches the x.0 cycle.

## 0.1.0 — 2026-11-27

First release: vulnerabilities, end of life, outdated majors, production errors and uptime, alerting only on what is new.
