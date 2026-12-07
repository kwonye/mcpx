// Tests create fixture repositories with `git`. When the suite runs inside a
// Git hook or alias, inherited GIT_DIR (and related) variables would redirect
// those commands into the enclosing repository, so drop them first.
const vars = Bun.spawnSync(["git", "rev-parse", "--local-env-vars"]).stdout.toString().split("\n").filter(Boolean);
for (const name of vars) delete process.env[name];
