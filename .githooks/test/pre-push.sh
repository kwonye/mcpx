#!/bin/sh
# Exercise the version-controlled hook through Git using only disposable repositories.
set -eu
hook_dir=$(cd "$(dirname "$0")/.." && pwd)
local_vars=$(git rev-parse --local-env-vars)
unset $local_vars
scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT
export HOME="$scratch/home" GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null
mkdir -p "$HOME" "$scratch/bin"
cd "$scratch"
git init -q -b main source
git init -q --bare remote
cd source
git -c user.name=Fixture -c user.email=fixture@example.invalid commit -qm initial --allow-empty
tip=$(git rev-parse HEAD)
git worktree add -qb candidate ../candidate
cd ../candidate
git remote add origin "$scratch/remote"
mkdir cli app
export HOOK_TEST_ROOT="$scratch"
cat > "$scratch/bin/bun" <<'BUN'
#!/bin/sh
set -eu
echo "${PWD##*/} $*" >> "$HOOK_TEST_ROOT/checks"
if [ "$*" = test ]; then
  git init -q "$HOOK_TEST_ROOT/fixture"
  cd "$HOOK_TEST_ROOT/fixture"
  test "$(git rev-parse --absolute-git-dir)" = "$(pwd -P)/.git"
  git -c user.name=Fixture -c user.email=fixture@example.invalid commit -qm fixture --allow-empty
  git tag v1
fi
BUN
chmod +x "$scratch/bin/bun"
PATH="$scratch/bin:$PATH" git -c core.hooksPath="$hook_dir" push origin HEAD:main
test "$(git rev-parse HEAD)" = "$tip"
test -z "$(git tag --list v1)"
test "$(git -C "$scratch/fixture" tag --list v1)" = v1
test "$(git --git-dir="$scratch/remote" rev-parse main)" = "$tip"
diff - "$scratch/checks" <<'CHECKS'
cli run build
cli test
app run build
app run test
app run e2e
CHECKS
