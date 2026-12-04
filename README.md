# sentinelle

Know about a problem in your apps before your users do. sentinelle watches your projects in production and **speaks only when something is new**: a vulnerability, a technology reaching end of life, a dependency a major version behind, an error in production, a site that goes down. When all is well, it stays silent.

Free to run: free tiers only, no card asked, no CI minutes required (see [Costs](#costs)).

[Version française](README.fr.md)

## What it watches

| Check | Source | When |
|---|---|---|
| Vulnerable dependencies | `npm audit`, `composer audit` on the lockfile of the deployed branch; pnpm, yarn and bun lockfiles read directly and checked against the npm registry advisories, without the tool installed (workspaces included) | daily |
| Fix pull request | `npm audit fix` / `composer update`, lockfile only, versions within your ranges (npm and Composer; for pnpm, yarn and bun each vulnerability says how to fix it) | daily, when a new vulnerability has a compatible fix |
| End of life | [endoflife.date](https://endoflife.date), matched automatically to your dependencies (Next.js, React, Laravel, Symfony…) and runtimes (Node from `engines` or `.nvmrc`, PHP from `composer.json`) | daily |
| New major versions | npm registry, Packagist (direct dependencies) | daily |
| Security news | [stackalarm](https://github.com/yoanbernabeu/stackalarm), optional, with a `.stackalarm.yaml` in the project | daily |
| Production errors | the collector (browser and server) | instant Telegram alert, filed every hour |
| Uptime | UptimeRobot probes, guided setup | every 5 to 15 minutes |

Alerts go to a GitHub issue per repository (new items as comments), a desktop notification, Telegram, or any webhook (Slack, Discord, ntfy). Nothing already reported comes back, unless it disappears and returns. The full report of the last alert is always written to `~/.local/state/sentinelle/projects/<name>/last-report.md`, even when a channel only carries a summary.

## Install

Node 22 or newer, `git`, and [`gh`](https://cli.github.com) logged in for issues and pull requests.

```sh
npm i -g sentinelle-cli            # the command is `sentinelle`
sentinelle init
sentinelle add ~/code/my-app --url https://my-app.example
sentinelle run my-app --dry-run     # what would be reported, nothing sent
sentinelle run my-app --baseline    # optional: record what exists today as known, alert only on what comes next
sentinelle schedule install         # launchd on macOS, systemd or cron on Linux
sentinelle doctor
```

No machine on every day? See [templates/github-actions.yml](templates/github-actions.yml).

**Supported**: macOS and Linux (Windows: in WSL, or with the GitHub Actions template). npm, pnpm, yarn (1 and 2+), bun and Composer projects. bun's old binary `bun.lockb` is not read (every run says so, with the command that converts it to `bun.lock`). A monorepo: add the folder of the app (`sentinelle add ~/code/repo/apps/web`).

**Linux**: systemd user timers stop when you log out unless you run `loginctl enable-linger $USER`; `schedule install` tells you.

**Upgrading**: `npm i -g sentinelle-cli@latest` (see [CHANGELOG.md](CHANGELOG.md)), then `sentinelle run --dry-run`. It should say "nothing new" for each project; if a new version reports something it could not see before and you want to skip it, run `sentinelle run --baseline` once. Then `sentinelle schedule install` again (it records the node in use).

## Config

One file per user, the single list of watched projects: `~/.config/sentinelle/config.json` (`SENTINELLE_CONFIG` to override). Only what you change needs to be there; everything else has a default (see `src/config.ts`).

```json
{
  "language": "en",
  "roots": ["~/code/personal"],
  "exclude": ["~/code/clients", "secret-project"],
  "alerts": { "github": { "label": "sentinelle" }, "telegram": { "enabled": false } },
  "checks": { "npm": { "minSeverity": "moderate" }, "eol": { "warnDays": 180 } },
  "schedule": { "daily": "08:37", "errorsEveryMinutes": 60 },
  "projects": [
    { "name": "my-app", "path": "~/code/personal/my-app", "repo": "me/my-app", "branch": "main",
      "url": "https://my-app.example", "errors": true, "probes": [], "stack": [{ "product": "nodejs", "version": "22" }] }
  ]
}
```

- `roots` and `exclude` decide what may be watched; an excluded project is skipped even if it is in the list.
- `branch` is the deployed branch, read from the remote. `add` guesses it; fix it with `sentinelle add <dir> --branch <name>`. A branch without `package.json` or `composer.json` gets a warning on every run.
- `stack` adds runtimes sentinelle cannot read from the lockfile (product names from endoflife.date).
- Issues only go to **private** repositories unless `alerts.github.publicRepos` is `true`: a list of unfixed vulnerabilities is better kept private.
- Webhook: `"alerts": { "webhook": { "enabled": true, "url": "https://…" } }` posts `{ project, text, content, url, items }` as JSON (`content` is what Discord reads, `text` what Slack and ntfy read).

**Secrets** are never in the config, only their names. They are read from `SENTINELLE_SECRET_<NAME>` environment variables, else from the macOS Keychain or `secret-tool` (Linux), else from `~/.config/sentinelle/secrets.env` (`name=value` lines, `chmod 600`, `SENTINELLE_SECRETS_FILE` to move it). That file is for machines without a keychain (server, WSL): scheduled jobs do not see your shell's variables, and sentinelle writes there when no keychain is available.

**State** (what was already reported) lives in `~/.local/state/sentinelle`. A check that fails keeps its state; an alert that cannot be delivered keeps it too, so nothing is lost: it is tried again on the next run. A check that keeps failing for more than 48 hours (`git fetch`, `npm audit`, endoflife.date, stackalarm, collector) becomes an alert of its own.

## Production errors

The collector is a Cloudflare Worker with a D1 database, on the free plan.

```sh
sentinelle add ~/code/my-app --url https://my-app.example --errors
sentinelle telegram            # optional: instant alerts on your phone
sentinelle collector deploy    # wrangler must be logged in
```

Then copy two files into the app:

- [`collector/client.js`](collector/client.js) for browser errors: `watchErrors({ url: '<collector>/report', release })` once at startup, in production only (Next.js: `instrumentation-client.ts`).
- [`collector/server.js`](collector/server.js) for server errors: `reportServerError({ url: '<collector>/report/server', token, project, release }, err, route)` (Next.js: `onRequestError` in `instrumentation.ts`; Cloudflare Worker: through a service binding, since a Worker cannot call another `*.workers.dev` of the same account). `token` is the write token `collector deploy` created in your keychain: read it with `security find-generic-password -s sentinelle-collector-write -w` (macOS) or `secret-tool lookup sentinelle sentinelle-collector-write` (Linux), or in `secrets.env`, and store it as a server-only environment variable of the app.

What the collector keeps: message, stack, page path (no query string), version, count. No IP, no cookie, nothing about the person. Occurrences of one bug are grouped across builds. It accepts browser reports only from your projects' origins (and their `www.` twin), rate-limits each IP, caps each project at 500 distinct errors and forgets errors unseen for 90 days. The `Origin` header can be forged outside a browser, so browser errors are capped at 400 per project: when full, one not seen for 24 hours (so already filed by `sentinelle run`) makes room, else the new one is dropped, and server errors (which need the write token) are never pushed out. A never-seen error triggers one Telegram message: at most 10 per hour for browser errors and 30 for server errors.

## Uptime

`sentinelle uptime [name]` walks you through UptimeRobot (free plan) for the project's `url` and `probes`.

## Costs

sentinelle is free software and runs on your machine. Every service it talks to is free, with no card asked; the optional ones too:

| Service | For | Free tier | Over it |
|---|---|---|---|
| npm registry, Packagist, endoflife.date | vulnerabilities, majors, end of life | public APIs, no account | nothing |
| GitHub (`gh`) | issues, fix pull requests | free | nothing |
| Cloudflare Workers + D1 (optional) | production errors | 100,000 requests a day; D1: 5 GB, 5 million rows read and 100,000 written a day | on the free plan, refused until midnight UTC, never billed. `collector deploy` says whether the account has a paid plan |
| Telegram (optional) | instant alerts | free | nothing |
| UptimeRobot (optional) | uptime | 50 monitors, every 5 minutes | stays free unless you upgrade; check its terms for commercial use |
| GitHub Actions (optional template) | no machine on every day | free on public repositories; private: 2,000 minutes a month on GitHub Free, a run takes one or two | GitHub stops at your spending limit, $0 by default |

The collector keeps its own usage far below those quotas: 30 reports a minute per IP address, 500 errors per project, 10 browser and 30 server Telegram messages an hour at most, errors forgotten after 90 days.

## Claude Code plugin

```
/plugin marketplace add stanislasbreguet-lang/sentinelle
/plugin install sentinelle@sentinelle
```

One skill: set sentinelle up, watch a project, wire its production errors, triage an alert.

## Develop

```sh
npm test            # unit tests, CLI and collector
npm run test:e2e    # throwaway projects (npm, Composer, pnpm, monorepo) with real vulnerabilities, a local origin and a fake gh (network needed)
```

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md); security issues: [SECURITY.md](SECURITY.md).

## License

MIT
