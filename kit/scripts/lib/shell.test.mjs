import { test } from "node:test";
import assert from "node:assert/strict";
import { gitCalls } from "./shell.mjs";

const subs = (cmd) => gitCalls(cmd, "/r").map((c) => c.sub);

test("finds git wherever a shell would run it", () => {
  for (const cmd of [
    "git commit-tree T -m x",
    "git -C /w -c user.name='A B' --no-pager commit-tree T",
    "GIT_AUTHOR_NAME=x /usr/bin/git commit-tree T",
    "cd /w && git commit-tree T",
    "if true; then git commit-tree T; fi",
    'SHA=$(git commit-tree T -m "x")',
    'echo "made $(git commit-tree T)"',
    "echo `git commit-tree T`",
    "bash -c 'git commit-tree T'",
    "bash -lc \"git commit-tree T\"",
    "bash <<'EOF'\ngit commit-tree T\nEOF",
    "eval 'git commit-tree T'",
    "echo T | xargs git commit-tree",
    "(git commit-tree T)",
    "git \\\n  commit-tree T",
    "true 2>&1 | git commit-tree T",
  ])
    assert.deepEqual(subs(cmd), ["commit-tree"], cmd);
});

test("text that mentions git is not a call", () => {
  assert.deepEqual(subs('git commit -m "never use git commit-tree; git push origin main"'), ["commit"]);
  assert.deepEqual(subs("git commit -m \"$(cat <<'EOF'\nfix: it's (not) git commit-tree\n\ngit update-ref HEAD x\nEOF\n)\" && git push"), ["commit", "push"]);
  assert.deepEqual(subs("cat > notes.md <<EOF\ngit commit-tree T\nEOF\ngit status"), ["status"]);
  assert.deepEqual(subs("grep -rn git commit-tree . # git push"), []);
  assert.deepEqual(subs("rg 'git commit-tree' | head"), []);
});

test("tracks the directory a call runs in", () => {
  const dir = (cmd) => gitCalls(cmd, "/r").at(-1).dir;
  assert.equal(dir("git push"), "/r");
  assert.equal(dir("cd sub && git push"), "/r/sub");
  assert.equal(dir("git -C /w push"), "/w");
  assert.equal(dir("(cd /w && git status); git push"), "/r");
  assert.equal(dir('cd "$W" && git push'), null);
  assert.equal(dir("git --git-dir=/x push"), null);
});

test("never throws on input it cannot follow", () => {
  for (const cmd of ["git commit -m 'open", 'echo "$(', "`", "cat <<", "))((", "\\", "case x in a) git status;; esac", undefined]) assert.doesNotThrow(() => gitCalls(cmd));
});
