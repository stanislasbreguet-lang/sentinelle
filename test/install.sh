#!/usr/bin/env bash
# What a stranger does on a machine that never saw sentinelle: install the published package
# from npm, create the config, watch a project, look at the report, schedule the jobs.
# Uses the code on npm, not this repository's.
#   test/install.sh [version]          (default: latest)
#   SKIP_SCHEDULE=1 test/install.sh    (keeps your own scheduled jobs untouched)
# Accounts (gh, Telegram, Cloudflare, UptimeRobot) are out of scope: they need a human.
set -euo pipefail

VERSION="${1:-latest}"
T="$(mktemp -d)"
trap 'rm -rf "$T"' EXIT
export SENTINELLE_CONFIG="$T/config.json" SENTINELLE_STATE="$T/state"
ok=0
check() { if eval "$2"; then ok=$((ok + 1)); echo "  ok  $1"; else echo "  FAIL  $1"; exit 1; fi; }

echo "1. install sentinelle-cli@$VERSION from npm"
# A version just published can take a few minutes to be downloadable.
for i in $(seq 1 20); do
  npm i -g "sentinelle-cli@$VERSION" --no-audit --no-fund >/dev/null 2>&1 && break
  [ "$i" = 20 ] && { echo "  FAIL  sentinelle-cli@$VERSION could not be installed"; exit 1; }
  sleep 30
done
check "the sentinelle command exists" 'command -v sentinelle >/dev/null'
[ "$VERSION" != latest ] && check "installed version is $VERSION" '[ "$(npm ls -g sentinelle-cli --depth 0 | grep -o "sentinelle-cli@[^ ]*")" = "sentinelle-cli@$VERSION" ]'
sentinelle help >/dev/null
check "help works" true

echo "2. config"
sentinelle doctor >"$T/doctor-before.txt" 2>&1 || true
check "doctor runs without a config" 'grep -qi config "$T/doctor-before.txt"'
sentinelle init --language en
check "config created" '[ -f "$SENTINELLE_CONFIG" ]'

echo "3. a project with a known vulnerability, pushed to its origin"
git init -q --bare "$T/app.git"
mkdir "$T/app" && cd "$T/app"
git init -q -b main
git config user.email install-test@example.invalid
git config user.name install-test
echo '{"name":"app","private":true}' > package.json
npm install --package-lock-only --ignore-scripts --no-audit --no-fund d3-color@3.0.1 >/dev/null
echo 18 > .nvmrc
git add -A && git commit -qm init
git remote add origin "$T/app.git" && git push -q origin main
cd - >/dev/null
sentinelle add "$T/app" --url https://example.invalid
sentinelle list >"$T/list.txt"
check "project listed" 'grep -q "app" "$T/list.txt"'

echo "4. dry run"
sentinelle run --dry-run >"$T/run.txt" 2>&1 || { cat "$T/run.txt"; exit 1; }
check "vulnerable d3-color reported" 'grep -q "d3-color (high)" "$T/run.txt"'
check "Node.js 18 end of life reported" 'grep -q "Node.js 18: end of life since" "$T/run.txt"'
check "nothing published (dry run)" 'grep -q "would report" "$T/run.txt"'

if [ "${SKIP_SCHEDULE:-}" != 1 ]; then
  echo "5. scheduled jobs"
  sentinelle schedule install
  sentinelle schedule status >"$T/status.txt" 2>&1
  check "both jobs scheduled" 'grep -q "daily" "$T/status.txt" && grep -q "errors" "$T/status.txt"'
  sentinelle doctor >"$T/doctor.txt" 2>&1 || true
  check "doctor sees the config" 'grep -q "config $SENTINELLE_CONFIG" "$T/doctor.txt"'
  sentinelle schedule uninstall
fi

echo
echo "$ok checks passed"
