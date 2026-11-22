#!/bin/bash
# Builds the upload-ready folder of the PHP backend (spec 6.5) from the committed files of git HEAD.
# Admins normally download the release zip instead; this script is the build script of the release workflow and
# of developers.
#
# Usage: bash bin/build.sh <target>
#
# Only a fixed list of tracked files of HEAD ships, so untracked, ignored and uncommitted files never do. The target
# must be empty or missing. Composer runs in a temporary folder, never in your backend/ folder.

set -euo pipefail

usage() {
  echo "Usage: bash bin/build.sh <target>" >&2
}

fail() {
  echo "Error: $1" >&2
  exit 1
}

# The files and folders that ship, relative to backend/.
SHIPPED=(
  public
  src
  bin/cleanup.php
  config/credentials-example.php
  config/tuning-example.php
  config/php.ini-example
  composer.json
  composer.lock
  VERSION
  .htaccess
)

BACKEND_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

for tool in git composer php; do
  command -v "$tool" > /dev/null 2>&1 || fail "$tool not found. Please install it before running this script."
done

# Target: required, empty or missing (created).
if [ "$#" -ne 1 ] || [ -z "$1" ]; then
  usage
  exit 1
fi
TARGET_DIR="$1"
if [ -e "$TARGET_DIR" ] && [ ! -d "$TARGET_DIR" ]; then
  fail "$TARGET_DIR is not a folder."
fi
if [ -d "$TARGET_DIR" ] && [ -n "$(ls -A -- "$TARGET_DIR")" ]; then
  fail "the target folder is not empty."
fi
mkdir -p -- "$TARGET_DIR"
TARGET_DIR="$(cd -- "$TARGET_DIR" && pwd)"

cd "$BACKEND_DIR"
SHA="$(git rev-parse --short=7 HEAD)" || fail "git could not read HEAD."

if [ -n "$(git status --porcelain -- .)" ]; then
  echo "Warning: building HEAD ($SHA); uncommitted or untracked changes are not included." >&2
fi

BUILD_DIR="$(mktemp -d)"
trap 'rm -rf "$BUILD_DIR"' EXIT

# The tracked files of HEAD, without the backend/ prefix.
PREFIX="$(git rev-parse --show-prefix)"
# (Pathspecs are relative to the current folder, so archive from the top of the repository.)
(cd "$(git rev-parse --show-toplevel)" && git archive "HEAD:$PREFIX" -- "${SHIPPED[@]}") | tar -x -C "$BUILD_DIR"

# A tracked symbolic link would be followed by cp below and ship the content of its target (or fool the checks).
# (Listed relative to the backend folder, one per line, so the message names no temporary folder.)
ARCHIVED_LINKS="$(cd "$BUILD_DIR" && find . -type l | sed 's|^\./|  |')"
[ -z "$ARCHIVED_LINKS" ] || fail "symbolic links must not ship:
$ARCHIVED_LINKS"

# The version comes from the archived VERSION of HEAD, never from the working tree (backend spec 6.5): the bare VERSION
# only on a commit tagged backend-v<VERSION>.
BASE="$(tr -d '[:space:]' < "$BUILD_DIR/VERSION")"
if git describe --exact-match --tags --match "backend-v$BASE" HEAD > /dev/null 2>&1; then
  VERSION="$BASE"
else
  VERSION="$BASE+$SHA"
fi

echo "Installing dependencies with Composer (without dev tools)..."
(cd "$BUILD_DIR" && composer install --no-dev --optimize-autoloader --no-interaction)

# Assemble the target.
cp -r "$BUILD_DIR/bin" "$BUILD_DIR/config" "$BUILD_DIR/public" "$BUILD_DIR/src" "$BUILD_DIR/vendor" "$TARGET_DIR"/
cp "$BUILD_DIR/.htaccess" "$TARGET_DIR"/
printf '%s\n' "$VERSION" > "$TARGET_DIR/version.txt"
# The backend creates its own cache files and logs; the folders just have to exist.
mkdir "$TARGET_DIR/cache" "$TARGET_DIR/logs"

# Permissions (spec 3.1): files 640, folders 750; the secret-bearing folders 700.
find "$TARGET_DIR" -type f -exec chmod 640 {} +
find "$TARGET_DIR" -type d -exec chmod 750 {} +
chmod 700 "$TARGET_DIR/config" "$TARGET_DIR/cache" "$TARGET_DIR/logs"

# Check the result. From here on the target is assembled, so every failure says not to upload it.
reject() {
  fail "$1 Do not upload $TARGET_DIR."
}
[ -f "$TARGET_DIR/vendor/autoload.php" ] || reject "vendor/autoload.php is missing in $TARGET_DIR."
[ -f "$TARGET_DIR/version.txt" ] || reject "version.txt is missing in $TARGET_DIR."
for dev in phpunit phpstan friendsofphp; do
  [ ! -e "$TARGET_DIR/vendor/$dev" ] || reject "vendor/$dev is in $TARGET_DIR; dev tools must not ship."
done
LINKS="$(find "$TARGET_DIR" -type l)"
[ -z "$LINKS" ] || reject "symbolic links must not ship: $LINKS"

echo "Built $TARGET_DIR (version $VERSION)"
