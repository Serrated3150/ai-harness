import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { DEFAULTS, merge } from "../scripts/lib/config.mjs";
import { addsEntryHeading, brokenLinks, commitAll, editVerdict, guttedFiles, isCommit, ledgerStop, parseNumstat, plumbingCall, pushesTo, pushSpecs } from "./harness-hook.mjs";
import { gitCalls } from "../scripts/lib/shell.mjs";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

const cfg = merge(structuredClone(DEFAULTS), {
  protect: {
    immutableOnMain: ["db/migrations/*.sql"],
    botBranchOnly: [{ paths: ["e2e/snapshots/**"], branches: ["^visual/rebaseline-"] }],
    appendViaFragments: [{ file: "CHANGELOG.md", fragments: "changelog.d/" }],
  },
});
const base = { tool: "Edit", input: { old_string: "a", new_string: "b" }, branch: "feature", cfg, owned: new Set([".harness/kit/contract/ROUTINES.md", ".claude/skills/harness-gates/SKILL.md"]), existsOnMain: () => false, currentText: null };

test("harness-owned files are read-only and point to extension points and issues", () => {
  const r = editVerdict({ ...base, path: ".harness/kit/contract/ROUTINES.md" });
  assert.match(r, /harness-owned/);
  assert.match(r, /EXTENDING\.md/);
  assert.match(r, /issues/);
  assert.match(editVerdict({ ...base, path: ".claude/skills/harness-gates/SKILL.md" }), /harness-owned/);
  // Project-owned harness files stay editable.
  assert.equal(editVerdict({ ...base, path: ".harness/config.json" }), null);
  assert.equal(editVerdict({ ...base, path: ".harness/routines/issue-intake.md" }), null);
});

test("immutableOnMain: only files already on the default branch", () => {
  assert.match(editVerdict({ ...base, path: "db/migrations/0001_x.sql", existsOnMain: () => true }), /immutable/);
  assert.equal(editVerdict({ ...base, path: "db/migrations/0002_new.sql" }), null);
});

test("botBranchOnly", () => {
  assert.match(editVerdict({ ...base, path: "e2e/snapshots/a/home.png" }), /only change on a branch/);
  assert.equal(editVerdict({ ...base, path: "e2e/snapshots/home.png", branch: "visual/rebaseline-3" }), null);
});

test("appendViaFragments: no rewrite, no new entry, corrections allowed", () => {
  assert.match(editVerdict({ ...base, path: "CHANGELOG.md", tool: "Write", input: { content: "x" } }), /never rewritten/);
  assert.match(editVerdict({ ...base, path: "CHANGELOG.md", input: { old_string: "", new_string: "### Added\n- y" } }), /new file under changelog\.d/);
  assert.equal(editVerdict({ ...base, path: "CHANGELOG.md", input: { old_string: "teh", new_string: "the" } }), null);
  assert.ok(addsEntryHeading("a", "### b"));
});

test("Write may not gut a large file", () => {
  const big = Array.from({ length: 400 }, (_, i) => `l${i}`).join("\n");
  assert.match(editVerdict({ ...base, path: "docs/X.md", tool: "Write", input: { content: "x" }, currentText: big }), /Edit the parts/);
  assert.equal(editVerdict({ ...base, path: "docs/X.md", tool: "Write", input: { content: big + "\n+" }, currentText: big }), null);
});

test("an empty config protects nothing beyond harness-owned files and pushes", () => {
  const empty = structuredClone(DEFAULTS);
  assert.equal(editVerdict({ ...base, cfg: empty, path: "db/migrations/0001_x.sql", existsOnMain: () => true }), null);
  assert.equal(editVerdict({ ...base, cfg: empty, path: "CHANGELOG.md", tool: "Write", input: { content: "x" } }), null);
});

test("numstat and gutted detection", () => {
  const ns = parseNumstat("1\t887\tdocs/A.md\n-\t-\timg.png\n10\t12\tx.ts\n");
  assert.equal(ns.length, 2);
  assert.deepEqual(guttedFiles(ns, (p) => (p === "docs/A.md" ? 900 : 300)).map((f) => f.path), ["docs/A.md"]);
  assert.deepEqual(guttedFiles(parseNumstat("700\t800\tdocs/A.md"), () => 900), []);
});

test("commit and push detection", () => {
  assert.ok(isCommit('git commit -m "x"'));
  assert.ok(isCommit("git add . && git commit -m x"));
  assert.ok(!isCommit("git commit-tree abc"));
  assert.ok(commitAll("git commit -am x"));
  assert.ok(!commitAll("git commit -m x"));
  const prot = ["main", "master"];
  assert.ok(pushesTo("git push origin main", "f", prot));
  assert.ok(pushesTo("git push origin HEAD:main", "f", prot));
  assert.ok(pushesTo("git push -f origin +refs/heads/main", "f", prot));
  assert.ok(pushesTo("git push", "main", prot));
  assert.ok(!pushesTo("git push -u origin claude/x", "claude/x", prot));
  assert.ok(!pushesTo("git push origin maintenance", "x", prot));
  assert.ok(pushesTo("git push origin trunk", "x", ["trunk"]));
  assert.ok(isCommit("git -c user.name=x commit -m y"));
  assert.ok(pushesTo("git push origin claude/x && git push origin main", "claude/x", prot));
  assert.ok(!pushesTo('git commit -m "then git push origin main"', "claude/x", prot));
  assert.deepEqual(pushSpecs(["--force-with-lease=x:abc", "origin", "+abc123:refs/heads/x", ":old"], "x").specs, [{ src: "abc123", dst: "x" }, { src: null, dst: "old" }]);
});

test("broken relative links", () => {
  const md = "[a](./ok.md) [b](./missing.md#x) [c](https://e.com) [d](#f)\n`[e](./no.md)`\n```\n[f](./no.md)\n```\n";
  assert.deepEqual(brokenLinks(md, "/r", (p) => p === "/r/ok.md").map((b) => b.target), ["./missing.md#x"]);
});

test("the hook fails open on bad input and unknown events", () => {
  const script = fileURLToPath(new URL("./harness-hook.mjs", import.meta.url));
  for (const [arg, stdin] of [["pre-edit", "not json"], ["nope", "{}"], ["pre-bash", "{}"]]) {
    const r = spawnSync(process.execPath, [script, arg], { input: stdin, encoding: "utf8" });
    assert.equal(r.status, 0, `${arg}: ${r.stderr}`);
    assert.equal(r.stdout, "");
  }
});

test("stop: the run-ledger check runs only when routines.ledger is on", () => {
  const path = join(mkdtempSync(join(tmpdir(), "hook-ledger-")), "ledger.json");
  const startedAt = new Date().toISOString();
  writeFileSync(path, JSON.stringify({ routine: "pr-review", startedAt, listed: true, items: [{ ref: "#1", status: "todo", at: startedAt }], stopBlocks: 0 }));
  const prev = process.env.HARNESS_RUN_LEDGER;
  process.env.HARNESS_RUN_LEDGER = path;
  try {
    assert.equal(ledgerStop(cfg, process.cwd()), null, "off by default");
    const on = merge(structuredClone(cfg), { routines: { ledger: true } });
    const d = ledgerStop(on, process.cwd());
    assert.equal(d.decision, "block");
    assert.match(d.reason, /#1: still todo/);
  } finally {
    if (prev === undefined) delete process.env.HARNESS_RUN_LEDGER;
    else process.env.HARNESS_RUN_LEDGER = prev;
  }
});

test("plumbing that bypasses git commit is recognised", () => {
  const hit = (cmd) => plumbingCall(gitCalls(cmd));
  assert.equal(hit("git commit-tree T -p main -m x"), "git commit-tree");
  assert.equal(hit("git fast-import < dump"), "git fast-import");
  for (const ref of ["refs/heads/x", "HEAD", '"$REF"', "refs/remotes/origin/main", "-d refs/heads/x", "-m why refs/heads/x", "--stdin"]) assert.match(hit(`git update-ref ${ref} abc`) ?? "", /update-ref/, ref);
  assert.equal(hit("git update-ref refs/notes/x abc"), null);
  assert.equal(hit("git commit -m 'refuse git commit-tree'"), null);
});

test("moving or deleting the local default branch ref is recognised, mirroring it is not", () => {
  const hit = (cmd) => plumbingCall(gitCalls(cmd));
  for (const cmd of [
    "git fetch . +refs/stash:refs/remotes/origin/main",
    "git fetch --depth 1 . x:remotes/origin/main",
    "git fetch origin x:refs/remotes/origin/main",
    "git fetch origin '+refs/heads/x/*:refs/remotes/origin/*'",
    'git fetch origin "x:refs/remotes/origin/$B"',
    "git fetch --refmap=x:refs/remotes/origin/main . x",
    "git pull . x:refs/remotes/origin/main",
    "git push . x:origin/main",
    "git push . +x:refs/remotes/origin/main",
    "git push -f ../r x:refs/remotes/origin/main",
    "git push . :refs/remotes/origin/main",
    "git push . --delete origin/main",
    "git branch -d -r origin/main",
    "git branch -rD origin/main",
    "git branch --delete --remotes origin/main",
    "git remote remove origin",
    "git remote rename origin old",
    "git symbolic-ref refs/remotes/origin/main refs/heads/x",
    "git symbolic-ref -d refs/remotes/origin/main",
  ]) assert.ok(hit(cmd), cmd);
  for (const cmd of [
    "git fetch",
    "git fetch -q --prune origin",
    "git fetch origin main",
    "git fetch --depth 1 origin +refs/heads/main:refs/remotes/origin/main",
    "git fetch origin main:refs/remotes/origin/main",
    "git fetch origin '+refs/heads/*:refs/remotes/origin/*'",
    'git fetch origin "$B:refs/remotes/origin/$B"',
    "git fetch origin pull/12/head:refs/remotes/origin/pr/12",
    "git fetch origin '+refs/pull/*/head:refs/remotes/origin/pr/*'",
    "git fetch origin pull/12/head:pr-12",
    "git fetch upstream '+refs/heads/*:refs/remotes/upstream/*'",
    "git pull --rebase origin main",
    "git push -u origin work",
    "git push . work:other",
    "git branch -d -r origin/old",
    "git branch -r",
    "git branch -D main-copy",
    "git remote -v",
    "git remote remove fork",
    "git symbolic-ref refs/remotes/origin/HEAD",
    "git symbolic-ref refs/remotes/origin/main",
  ]) assert.equal(hit(cmd), null, cmd);
  assert.ok(plumbingCall(gitCalls("git fetch . x:refs/remotes/origin/trunk"), "origin/trunk"));
});

// --- against real repositories ---------------------------------------------

const HOOK = fileURLToPath(new URL("./harness-hook.mjs", import.meta.url));
const sha256 = (t) => createHash("sha256").update(t).digest("hex");

/** A clone on branch `work`, one commit behind an origin/main that owns a migration. */
function project(protect = {}) {
  const dir = mkdtempSync(join(tmpdir(), "hook-git-"));
  const env = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_SYSTEM: "/dev/null" };
  const git = (...a) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...a], { cwd: dir, encoding: "utf8", env, stdio: ["ignore", "pipe", "pipe"] }).trim();
  const put = (path, text) => {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  };
  const manifest = (body, version) => put(".harness/kit/manifest.json", JSON.stringify({ version, files: { ".harness/kit/tool.mjs": sha256(body) } }));
  const commit = (msg) => (git("add", "-A"), git("commit", "-qm", msg));
  git("init", "-qb", "main");
  put(".harness/config.json", JSON.stringify({
    protect: {
      immutableOnMain: ["db/*.sql"],
      botBranchOnly: [{ paths: ["shots/**"], branches: ["^visual/"] }],
      appendViaFragments: [{ file: "CHANGELOG.md", fragments: "changelog.d/" }],
      ...protect,
    },
  }));
  put(".harness/kit/tool.mjs", "v1\n");
  manifest("v1\n", "v1");
  put("CHANGELOG.md", "# Log\n");
  put("db/0001.sql", "one\n");
  put("app.txt", "a\n");
  commit("base");
  git("checkout", "-qb", "work");
  git("checkout", "-q", "main");
  put("db/0002.sql", "two\n");
  commit("main moves");
  git("update-ref", "refs/remotes/origin/main", "main");
  git("checkout", "-q", "work");
  const bash = (command, cwd = dir) => {
    const r = spawnSync(process.execPath, [HOOK, "pre-bash"], { input: JSON.stringify({ cwd, tool_input: { command } }), encoding: "utf8", env });
    assert.equal(r.stderr, "");
    return r.stdout ? JSON.parse(r.stdout).hookSpecificOutput.permissionDecisionReason : null;
  };
  return { dir, git, put, commit, manifest, bash };
}

test("a refused commit cannot be made with commit-tree, and the push is refused too", () => {
  const p = project();
  p.put("db/0001.sql", "edited\n");
  p.git("add", "-A");
  assert.match(p.bash("git commit -m x"), /0001\.sql.*immutable.*another route/s);
  assert.match(p.bash('git reset --hard $(git commit-tree $(git write-tree) -p main -m x)'), /commit-tree.*stands/s);
  // A route the hook cannot see, such as a script: the push still catches it.
  const sha = p.git("commit-tree", p.git("write-tree"), "-p", "main", "-m", "x");
  assert.match(p.bash(`git push --force-with-lease=work:abc origin ${sha}:work`), /push to work carries a change to db\/0001\.sql/);
  p.git("reset", "-q", "--hard", sha);
  assert.match(p.bash("git push"), /0001\.sql/);
  assert.match(p.bash(`git -C ${p.dir} push origin HEAD`, tmpdir()), /0001\.sql/);
});

test("merging or rebasing the default branch in is not a change to its immutable files", () => {
  const p = project();
  p.put("app.txt", "b\n");
  p.commit("work");
  p.git("merge", "-q", "--no-commit", "--no-ff", "main");
  assert.equal(p.bash("git commit --no-edit"), null);
  p.git("commit", "-qm", "merge");
  assert.equal(p.bash("git push origin work"), null);
  // The same merge with an edit slipped in is refused.
  p.put("db/0002.sql", "tampered\n");
  p.git("add", "-A");
  assert.match(p.bash("git commit -m x"), /0002\.sql/);
});

test("taking the default branch's copy in a merge may not drop the branch's own work", () => {
  const p = project();
  const many = (t) => Array.from({ length: 150 }, (_, n) => `${t}${n}\n`).join("");
  p.put("app.txt", "a\n" + many("mine "));
  p.commit("work");
  p.git("merge", "-q", "--no-commit", "--no-ff", "main");
  p.git("checkout", "main", "--", "app.txt");
  assert.match(p.bash("git commit --no-edit"), /removes most of app\.txt/);
  assert.equal(p.bash("HARNESS_ALLOW_LARGE_DELETION=1 git commit --no-edit"), null);

  // A large deletion the default branch made itself still merges.
  const q = project();
  q.git("checkout", "-q", "main");
  q.put("big.txt", many("line "));
  q.commit("big");
  q.git("checkout", "-q", "-B", "work");
  q.put("app.txt", "b\n");
  q.commit("work");
  q.git("checkout", "-q", "main");
  q.put("big.txt", "gone\n");
  q.commit("shrink");
  q.git("update-ref", "refs/remotes/origin/main", "main");
  q.git("checkout", "-q", "work");
  q.git("merge", "-q", "--no-commit", "--no-ff", "main");
  assert.equal(q.bash("git commit --no-edit"), null);
});

test("renames and binary files do not slip past the commit check", () => {
  const p = project();
  p.git("mv", "db/0001.sql", "db/0009.sql");
  assert.match(p.bash("git commit -m x"), /0001\.sql/);
  p.git("reset", "-q", "--hard");
  p.put("shots/home.png", "\0\x01\x02");
  p.git("add", "-A");
  assert.match(p.bash("git commit -m x"), /shots\/home\.png may only change/);
});

test("push: every edit rule, judged on the pushed branch", () => {
  const p = project();
  p.put("shots/home.png", "x");
  p.commit("shot");
  assert.match(p.bash("git push origin work"), /shots\/home\.png/);
  assert.equal(p.bash("git push origin work:visual/new"), null);
  // Already on the remote branch: not this push's doing.
  p.git("update-ref", "refs/remotes/origin/work", "work");
  p.put("app.txt", "c\n");
  p.commit("more");
  assert.equal(p.bash("git push"), null);
  p.put("CHANGELOG.md", "# Log\n### New\n");
  p.commit("entry");
  assert.match(p.bash("git push"), /adds an entry to CHANGELOG\.md/);
  assert.equal(p.bash("git push origin --delete work"), null);
});

test("push: a harness sync passes, a hand edit to a harness-owned file does not", () => {
  const p = project();
  p.put(".harness/kit/tool.mjs", "v2\n");
  p.commit("edit");
  assert.match(p.bash("git push"), /tool\.mjs is harness-owned/);
  p.manifest("v2\n", "v2");
  p.commit("sync");
  assert.equal(p.bash("git push"), null);
});

test("both guards can be turned off, and the push check fails open", () => {
  const off = project({ refusePlumbing: false, checkPush: false });
  off.put("db/0001.sql", "edited\n");
  off.commit("x");
  assert.equal(off.bash("git commit-tree T"), null);
  assert.equal(off.bash("git push"), null);
  assert.match(off.bash("git push origin main"), /Never push to main/);
  const p = project();
  p.put("db/0001.sql", "edited\n");
  p.commit("x");
  assert.equal(p.bash("git push origin no-such-rev:work"), null);
  assert.equal(p.bash('cd "$W" && git push'), null);
  p.git("update-ref", "-d", "refs/remotes/origin/main");
  assert.equal(p.bash("git push"), null);
  rmSync(p.dir, { recursive: true });
});
