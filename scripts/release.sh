#!/usr/bin/env bash
# Cut a release of helix-grow.
#
# Bumps the version, optionally publishes from this machine, commits, tags
# vX.Y.Z, and pushes. With --publish you do not need GitHub Actions at all.
#
# Usage:
#   bash scripts/release.sh patch              # 0.1.0 -> 0.1.1, tag + push only
#   bash scripts/release.sh --publish patch    # also run `npm publish` here
#   bash scripts/release.sh --publish --yes minor   # non-interactive
#   NPM_TOKEN=npm_... bash scripts/release.sh --publish --yes patch
#
# One-time auth setup for unattended publishing: create a granular npm token
# with read+write access to helix-grow and "Bypass two-factor authentication"
# at https://www.npmjs.com/settings/<user>/tokens, then either put it in
# ~/.npmrc (//registry.npmjs.org/:_authToken=npm_...) or export NPM_TOKEN.
#
# If the account uses staged publishing, the version lands in the staged queue
# and still needs a 2FA approval at
# https://www.npmjs.com/settings/<user>/staged-packages.
set -euo pipefail

cd "$(dirname "$0")/.."

PACKAGE="helix-grow"
RELEASE_BRANCH="${RELEASE_BRANCH:-main}"

usage() {
  awk 'NR == 1 { next } /^#/ { sub(/^# ?/, ""); print; next } { exit }' "$0"
}

bump=""
assume_yes=0
publish_local=0

for arg in "$@"; do
  case "$arg" in
    patch|minor|major)
      bump="$arg"
      ;;
    --publish|-p)
      publish_local=1
      ;;
    --yes|-y)
      assume_yes=1
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "Unknown argument: $arg" >&2
      echo >&2
      usage >&2
      exit 1
      ;;
  esac
done

if [ -z "$bump" ]; then
  usage >&2
  exit 1
fi

if ! command -v node >/dev/null 2>&1 || ! command -v npm >/dev/null 2>&1; then
  echo "node and npm must be on PATH." >&2
  exit 1
fi

if [ -n "$(git status --porcelain)" ]; then
  echo "Working tree is dirty. Commit or stash before releasing." >&2
  git status --short >&2
  exit 1
fi

branch="$(git rev-parse --abbrev-ref HEAD)"
if [ "$branch" != "$RELEASE_BRANCH" ]; then
  echo "Releases are cut from $RELEASE_BRANCH, currently on '$branch'." >&2
  exit 1
fi

tmp_npmrc=""
cleanup() {
  if [ -n "$tmp_npmrc" ]; then
    rm -f "$tmp_npmrc"
  fi
}
trap cleanup EXIT

if [ -n "${NPM_TOKEN:-}" ]; then
  tmp_npmrc="$(mktemp "${TMPDIR:-/tmp}/helix-grow-npmrc.XXXXXX")"
  chmod 600 "$tmp_npmrc"
  printf '//registry.npmjs.org/:_authToken=%s\n' "$NPM_TOKEN" >"$tmp_npmrc"
  export NPM_CONFIG_USERCONFIG="$tmp_npmrc"
fi

if [ "$publish_local" -eq 1 ] && ! npm whoami >/dev/null 2>&1; then
  echo "Not logged in to npm (or the token is expired/revoked, e.g. HTTP 401)." >&2
  echo "Run 'npm login', or create a granular token with 2FA bypass and set NPM_TOKEN / ~/.npmrc." >&2
  exit 1
fi

git fetch --tags --quiet origin 2>/dev/null || true

# Compute the next version without touching package.json, so a failed check
# leaves the tree clean. `npm version` is avoided because it re-installs the
# whole workspace when this checkout is nested inside the Helix monorepo.
next_version="$(
  node -e '
    const fs = require("fs");
    const bump = process.argv[1];
    const [major, minor, patch] = JSON.parse(fs.readFileSync("package.json", "utf8"))
      .version.split("-")[0].split(".").map(Number);
    const next =
      bump === "major" ? `${major + 1}.0.0`
      : bump === "minor" ? `${major}.${minor + 1}.0`
      : `${major}.${minor}.${patch + 1}`;
    process.stdout.write(next);
  ' "$bump"
)"

if git rev-parse -q --verify "refs/tags/v$next_version" >/dev/null; then
  echo "Tag v$next_version already exists." >&2
  exit 1
fi

if npm view "$PACKAGE@$next_version" version >/dev/null 2>&1; then
  echo "$PACKAGE@$next_version is already published." >&2
  exit 1
fi

echo "Testing $PACKAGE@$next_version ..."
npm test

echo
if [ "$publish_local" -eq 1 ]; then
  echo "About to publish $PACKAGE@$next_version to npm from this machine,"
  echo "then commit the bump, tag v$next_version, and push to origin/$branch."
else
  echo "About to commit $PACKAGE@$next_version, tag v$next_version, and push to"
  echo "origin/$branch. Nothing is uploaded to npm; use --publish to do that here."
fi
echo

if [ "$assume_yes" -ne 1 ]; then
  if [ ! -t 0 ]; then
    echo "No terminal to confirm on; pass --yes." >&2
    exit 1
  fi
  read -r -p "Continue? [y/N] " answer
  case "$answer" in
    y|Y|yes|YES) ;;
    *)
      echo "Aborted."
      exit 1
      ;;
  esac
fi

node -e '
  const fs = require("fs");
  const next = process.argv[1];
  for (const file of ["package.json", "package-lock.json"]) {
    if (!fs.existsSync(file)) continue;
    const json = JSON.parse(fs.readFileSync(file, "utf8"));
    json.version = next;
    if (json.packages && json.packages[""]) json.packages[""].version = next;
    fs.writeFileSync(file, JSON.stringify(json, null, 2) + "\n");
  }
' "$next_version"

if [ "$publish_local" -eq 1 ]; then
  echo
  echo "Publishing $PACKAGE@$next_version ..."
  # dist/ was just built by `npm test`; --ignore-scripts avoids rebuilding.
  if ! npm publish --access public --ignore-scripts; then
    git checkout -- package.json package-lock.json
    echo "Publish failed; version reverted." >&2
    exit 1
  fi

  live=""
  for _ in 1 2 3 4 5 6; do
    sleep 5
    if npm view "$PACKAGE@$next_version" version >/dev/null 2>&1; then
      live=1
      break
    fi
  done

  if [ -z "$live" ]; then
    echo
    echo "npm accepted the upload, but $PACKAGE@$next_version is not live yet."
    echo "Registry processing can take a few minutes; check again with:"
    echo "  npm view $PACKAGE@$next_version version"
    echo "If it is still missing after that and staged publishing is on, approve it at:"
    echo "  https://www.npmjs.com/settings/$(npm whoami)/staged-packages"
  fi
fi

git add package.json package-lock.json
git commit -m "v$next_version"
git tag -a "v$next_version" -m "v$next_version"
git push origin "$branch"
git push origin "v$next_version"

echo
echo "Released v$next_version."
echo "  npm view $PACKAGE version"
echo "  npx $PACKAGE@$next_version --help"
