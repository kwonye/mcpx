#!/bin/bash
# Local package smoke; never installs, signs for distribution, or publishes.
set -euo pipefail
cd "$(dirname "$0")/.."
root="$(pwd -P)"
[[ "$(uname -s)" == Darwin ]] || { echo "macOS required" >&2; exit 1; }
[[ -d cli/node_modules && -d app/node_modules ]] || { echo "Install frozen dependencies in cli and app first." >&2; exit 1; }
export MCPX_DESKTOP_FLAVOR=dev MCPX_DESKTOP_DEBUG=1 CSC_IDENTITY_AUTO_DISCOVERY=false MCPX_TELEMETRY_DISABLED=1 MCPX_NO_UPDATE=1
# Avoid implicit provider signing/publishing credentials.
unset CSC_LINK CSC_KEY_PASSWORD CSC_NAME GH_TOKEN GITHUB_TOKEN APPLE_ID APPLE_APP_SPECIFIC_PASSWORD APPLE_TEAM_ID APPLE_API_KEY APPLE_API_KEY_ID APPLE_API_ISSUER
receipt="$(mktemp -d "${TMPDIR:-/tmp}/mcpx-verify.XXXXXX")"
echo "Receipt directory: $receipt"
# Fresh output in a uniquely owned location, never /Applications.
dist="$receipt/dist"
(cd cli && bun run build)
cd app
bun run build
bunx electron-builder --mac --dir --publish never "-c.directories.output=$dist" \
  -c.mac.notarize=false -c.mac.identity=null -c.productName=mcpx-dev \
  -c.appId=io.github.kwonye.mcpx.dev -c.executableName=mcpx-dev \
  -c.mac.icon=build/icons/mcpx-dev.icns
bundle="$(find "$dist" -maxdepth 2 -type d -name mcpx-dev.app -print -quit)"
[[ -n "$bundle" ]]
codesign --force --deep --sign - "$bundle"
codesign --verify --deep --strict "$bundle"
exe="$bundle/Contents/MacOS/mcpx-dev"
[[ -x "$exe" ]]
export MCPX_INSTALLED_APP_PATH="$exe"
export PLAYWRIGHT_JSON_OUTPUT_FILE="$receipt/results.json"
bun run e2e adoption-installed.spec.ts --reporter=list,json
# Playwright exit zero is not enough: a skipped suite may pass the process.
bun - "$receipt/results.json" <<'JS'
import fs from 'node:fs';
const report = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const expected = [
  'installed app saves one stdio credential and syncs two harnesses without copying it',
  'installed app adopts native integrations, serves MCP, and undoes the cutover',
];
function specs(suite) {
  return [...(suite.specs ?? []), ...(suite.suites ?? []).flatMap(specs)];
}
const actual = report.suites.flatMap(specs);
for (const title of expected) {
  const matches = actual.filter(spec => spec.title === title);
  if (matches.length !== 1 || matches[0].tests.length !== 1 ||
      matches[0].tests[0].expectedStatus !== 'passed' ||
      matches[0].tests[0].results.length !== 1 ||
      matches[0].tests[0].results[0].status !== 'passed') {
    throw new Error('Not exactly one passing non-skipped result: ' + title);
  }
}
if (actual.length !== expected.length) throw new Error('Unexpected test count');
console.log('Both required installed-app cases passed.');
JS
{
  git -C "$root" rev-parse HEAD
  git -C "$root" status --porcelain
  sw_vers
  uname -m
  shasum -a 256 "$exe"
  echo "2 required installed-app cases passed; local ad-hoc package only."
} > "$receipt/summary.txt"
cat "$receipt/summary.txt"
