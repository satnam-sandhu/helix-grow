#!/usr/bin/env bash
# Cut a release of helix-grow.
#
# Bumps the version, commits it, tags vX.Y.Z, and pushes so
# .github/workflows/publish.yml publishes to npm.
#
# Usage:
#   bash scripts/release.sh patch        # 0.1.0 -> 0.1.1
#   bash scripts/release.sh minor        # 0.1.0 -> 0.2.0
#   bash scripts/release.sh major        # 0.1.0 -> 1.0.0
#   bash scripts/release.sh --yes patch  # skip the confirmation prompt
#
# Prerequisites (one time):
#   1. An npm account with access to publish `helix-grow`.
#   2. A granular access token (read+write, scoped to helix-grow) saved as the
#      NPM_TOKEN secret on github.com/satnam-sandhu/helix-grow.
set -euo pipefail

cd "$(dirname "$0")/.."

PACKAGE="helix-grow"
RELEASE_BRANCH="${RELEASE_BRANCH:-main}"

usage() {
  sed -n '2,20p' "$0" | sed 's/^# \{0,1\}//'
}

bump=""
assume_yes=0

for arg in "$@"; do
  case "$arg" in
    patch|minor|major)
      bump="$arg"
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
echo "About to publish $PACKAGE@$next_version from $(git rev-parse --short HEAD)."
echo "This commits the bump, tags v$next_version, and pushes to origin/$branch,"
echo "which triggers the npm publish workflow."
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

git add package.json package-lock.json
git commit -m "v$next_version"
git tag -a "v$next_version" -m "v$next_version"
git push origin "$branch"
git push origin "v$next_version"

echo
echo "Pushed v$next_version. Watch the publish workflow:"
echo "  https://github.com/satnam-sandhu/helix-grow/actions/workflows/publish.yml"
echo "Then verify:"
echo "  npm view $PACKAGE version"
echo "  npx $PACKAGE@$next_version --help"
