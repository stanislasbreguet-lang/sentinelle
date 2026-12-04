# Contributing

Thanks for helping. sentinelle has no runtime dependency and must keep none: Node's standard library only. TypeScript and Node's types are development dependencies: they never reach the people who install it.

## Develop

Node 22.18 or newer: it runs the TypeScript sources as is, so development needs no build.

```sh
git clone https://github.com/stanislasbreguet-lang/sentinelle && cd sentinelle
npm ci
node bin/sentinelle.ts help   # the CLI, straight from the sources
npm run typecheck   # tsc, strict; CI runs it on every pull request
npm test            # unit tests, about a second, no network
npm run test:e2e    # throwaway projects with real vulnerabilities; needs network, npm and composer
SKIP_SCHEDULE=1 test/install.sh 0.3.1   # the version published on npm, installed like a newcomer would
npm run build && npm link   # the `sentinelle` command now runs your copy, compiled as npm ships it
```

The CLI (`bin/`, `src/`) is TypeScript, compiled to `dist/` when the package is packed (`npm run build`, run by `npm publish`). The collector (`collector/`) stays JavaScript, checked by `tsc` through JSDoc: it is deployed and copied into apps as is.

Point a test config at a throwaway state so your real alerts stay untouched: `SENTINELLE_CONFIG=/tmp/c.json SENTINELLE_STATE=/tmp/s sentinelle run --dry-run`.

## Pull requests

- One change per pull request, with a test that fails without it.
- Keep alerts quiet: a change must never make an already reported item come back (keys are stable on purpose).
- Write user-facing text in both `en` and `fr` (`src/i18n.ts`, the two READMEs).

## Release (maintainers)

1. Update `CHANGELOG.md` and the version in `package.json` and `claude-plugin/.claude-plugin/plugin.json`.
2. Merge to `main`, then `git tag vX.Y.Z && git push origin vX.Y.Z`.
3. The release workflow tests, publishes to npm with provenance (trusted publishing, no token), and creates the GitHub release from the changelog. A version already on npm is skipped.
