#!/usr/bin/env node
// ai-harness Claude Code hooks (harness-owned; vendored to .harness/kit/hooks/).
// Wired in the project's .claude/settings.json by `harness sync`. Every rule
// comes from the project's .harness/config.json (docs/CONFIG.md), so a project
// extends behaviour by editing its config, never this file.
//
//   pre-edit   (PreToolUse: Edit|Write|MultiEdit|NotebookEdit)
//     - harness-owned files (listed in .harness/kit/manifest.json) are read-only;
//     - protect.immutableOnMain: a file already on origin/<defaultBranch> is never edited;
//     - protect.botBranchOnly: some paths change only on bot branches;
//     - protect.appendViaFragments: a file is never rewritten and never gains a
//       new entry heading — entries go in fragments;
//     - Write may not replace most of an existing large file (protect.largeWriteLines).
//   pre-bash   (PreToolUse: Bash)
//     - git plumbing that makes a commit or moves a branch without
//       `git commit`, or moves or deletes the local origin/<defaultBranch> the
//       checks compare against, is refused (protect.refusePlumbing);
//     - `git push` to protect.noPushTo is refused;
//     - `git push` re-applies the edit rules to what the branch changes, however
//       its commits were made (protect.checkPush);
//     - `git commit` re-applies the edit rules to what is staged, and stops a
//       commit that guts a file (override: HARNESS_ALLOW_LARGE_DELETION=1).
//       `harness sync` commits with HARNESS_SYNC=1, the one way harness-owned
//       files change. A file staged exactly as it is on the default branch
//       (merging it in, rebasing onto it) is not a change and is not checked.
//   post-edit  (PostToolUse: Edit|Write|MultiEdit)
//     - runs the config's `lint` entries for the changed file; reports only errors.
//   stop       (Stop)
//     - routines.ledger: a routine run whose run ledger still has items with
//       no outcome is sent back to work (at most three times per run; no
//       ledger, as in an interactive session, means no check);
//     - a branch with changes and no changelog fragment gets one reminder
//       (only when changelog.fragmentsDir is set).
//   session    (SessionStart)
//     - prints a short orientation: harness version, branch, where to extend.
//
// Every check fails OPEN when it cannot decide (no git, no config, a tool
// missing): a hook can stop a mistake but must never wedge a session.

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { loadConfig } from "../scripts/lib/config.mjs";
import { globToRegExp, matchesAny } from "../scripts/lib/glob.mjs";
import { gitCalls } from "../scripts/lib/shell.mjs";
import { hookDecision as ledgerDecision, ledgerPath } from "../scripts/ledger.mjs";

export const MANIFEST = ".harness/kit/manifest.json";
export const KIT_ISSUES = "https://github.com/Serrated3150/ai-harness/issues";

// ---------------------------------------------------------------------------
// git helpers (null when git cannot answer — callers fail open)

function git(args, cwd) {
  try {
    return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], maxBuffer: 32 * 1024 * 1024 });
  } catch {
    return null;
  }
}
const hasRef = (ref, cwd) => git(["rev-parse", "--verify", "--quiet", ref], cwd) !== null;
const branchOf = (cwd) => (git(["rev-parse", "--abbrev-ref", "HEAD"], cwd) ?? "").trim();
const repoRoot = (cwd) => (git(["rev-parse", "--show-toplevel"], cwd) ?? "").trim() || cwd;

export function readManifest(root) {
  try {
    const m = JSON.parse(readFileSync(join(root, MANIFEST), "utf8"));
    return { version: m.version ?? null, files: new Set(Object.keys(m.files ?? {})) };
  } catch {
    return { version: null, files: new Set() };
  }
}

// ---------------------------------------------------------------------------
// Pure rules (exported for tests)

export const addsEntryHeading = (oldText, newText) => {
  const n = (t) => (String(t ?? "").match(/^### /gm) || []).length;
  return n(newText) > n(oldText);
};

/**
 * Decide an edit. ctx = { path, tool, input, branch, cfg, owned: Set, existsOnMain(path), currentText }.
 * Returns a reason to deny, or null to allow.
 */
export function editVerdict(ctx) {
  const { path, tool, input, cfg } = ctx;
  const p = cfg.protect;
  if (ctx.owned.has(path))
    return `${path} is harness-owned (ai-harness ${ctx.version ?? ""}, listed in ${MANIFEST}). Projects never edit harness files: extend through .harness/config.json, .harness/PROJECT.md, .harness/routines/<slug>.md or your own non-harness skills, agents and hooks (docs/EXTENDING.md in ai-harness). If the harness itself is wrong, open an issue at ${KIT_ISSUES}. Updates arrive only through \`harness sync\`.`;
  if (matchesAny(path, p.immutableOnMain) && ctx.existsOnMain(path))
    return `${path} is already on the default branch and is immutable (protect.immutableOnMain). Add a new file instead.`;
  for (const rule of p.botBranchOnly)
    if (matchesAny(path, rule.paths) && !rule.branches.some((re) => new RegExp(re).test(ctx.branch)))
      return `${path} may only change on a branch matching ${rule.branches.join(" or ")} (protect.botBranchOnly).${rule.why ? ` ${rule.why}` : ""}`;
  for (const rule of p.appendViaFragments) {
    if (path !== rule.file) continue;
    if (tool === "Write") return `${path} is never rewritten. New entries are fragments in ${rule.fragments} (protect.appendViaFragments); to correct an existing entry, Edit just that line.`;
    const edits = input.edits ?? [{ old_string: input.old_string, new_string: input.new_string }];
    if (edits.some((e) => addsEntryHeading(e.old_string, e.new_string)))
      return `New entries go in a new file under ${rule.fragments}, never in ${path} (protect.appendViaFragments).`;
  }
  if (tool === "Write" && ctx.currentText != null) {
    const before = ctx.currentText.split("\n").length;
    const after = String(input.content ?? "").split("\n").length;
    if (before >= p.largeWriteLines && after < before / 2)
      return `Write would replace ${path} (${before} lines) with ${after}. Edit the parts that change instead; whole-file replacement is how large deletions slip in unnoticed.`;
  }
  return null;
}

/** Rows of `git diff --numstat`. Binary files have no counts and are left out unless asked for. */
export function parseNumstat(text, binary = false) {
  return String(text ?? "")
    .split("\n")
    .map((l) => l.split("\t"))
    .filter((x) => x.length >= 3 && (binary || x[0] !== "-"))
    .map(([a, d, ...rest]) => ({ added: +a || 0, deleted: +d || 0, path: rest.join("\t") }));
}

export function guttedFiles(numstat, originalLines, minDeleted = 100) {
  return numstat.filter((f) => {
    const before = originalLines(f.path);
    return f.deleted >= minDeleted && f.added < f.deleted / 4 && before > 0 && f.deleted >= before / 2;
  });
}

const callsAll = (args) => args.some((a) => a === "--all" || /^-[^-mFcCtSu]*a/.test(a));
export const isCommit = (cmd) => gitCalls(cmd).some((c) => c.sub === "commit");
export const commitAll = (cmd) => gitCalls(cmd).some((c) => c.sub === "commit" && callsAll(c.args));

const FETCH_VALUE_FLAGS = new Set(["-j", "--jobs", "-o", "--server-option", "-s", "--strategy", "-X", "--strategy-option", "--depth", "--deepen", "--shallow-since", "--shallow-exclude", "--upload-pack", "--negotiation-tip", "--filter", "--refmap", "--recurse-submodules-default"]);

/** May a ref pattern (`*`, or a `$…` this cannot expand) name `ref`? */
const mayName = (pattern, ref) => new RegExp(`^${pattern.split(/(?:\*|\$\(\)|\$\{?\w+\}?)+/).map((x) => x.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*")}$`).test(ref);

/**
 * Does this call move or delete `main` (origin/<defaultBranch>), the local
 * ref the commit and push checks compare against, other than by mirroring the
 * remote's own branch? Refspecs from the remote to any other ref are free.
 */
export function movesMain({ sub, args }, main) {
  const remote = main.slice(0, main.indexOf("/"));
  const ref = `refs/remotes/${main}`;
  const plain = (valued) => args.filter((a, i) => a && !a.startsWith("-") && !valued.has(args[i - 1]));
  const has = (short, ...long) => args.some((a) => long.includes(a) || new RegExp(`^-[a-zA-Z]*[${short}]`).test(a));
  const none = new Set();
  if (sub === "branch") return has("dD", "--delete") && has("r", "--remotes") && plain(none).some((a) => mayName(a, main));
  if (sub === "remote") return ["remove", "rm", "rename"].includes(plain(none)[0]) && plain(none)[1] === remote;
  if (sub === "symbolic-ref") return plain(new Set(["-m"])).length + (has("d", "--delete") ? 1 : 0) > 1 && plain(new Set(["-m"]))[0] === ref;
  if (sub !== "fetch" && sub !== "pull" && sub !== "push") return false;
  const pushing = sub === "push";
  const [from, ...specs] = plain(pushing ? PUSH_VALUE_FLAGS : FETCH_VALUE_FLAGS);
  // A push to the remote itself writes the remote's refs, not ours.
  if (pushing && from === remote) return false;
  if (pushing && has("d", "--delete")) return specs.some((x) => [ref, ref.slice(5), main].includes(x));
  const refmaps = args.flatMap((a, i) => (a.startsWith("--refmap=") ? [a.slice(9)] : args[i - 1] === "--refmap" ? [a] : []));
  return [...specs, ...refmaps].some((spec) => {
    const at = spec.lastIndexOf(":");
    if (at < 0) return false;
    const src = spec.slice(0, at).replace(/^\+/, "");
    const dst = spec.slice(at + 1).replace(/^remotes\//, "refs/remotes/");
    if (pushing) return dst === main || (dst.startsWith("refs/remotes/") && mayName(dst, ref));
    if (!dst.startsWith("refs/remotes/") || !mayName(dst, ref)) return false;
    return from !== remote || dst !== `refs/remotes/${remote}/${src.replace(/^(refs\/)?heads\//, "")}`;
  });
}

/**
 * The plumbing call in `calls` that would make a commit or move a branch
 * without `git commit`, or null. Refs outside refs/heads and refs/remotes are
 * free; remote-tracking refs are not, because the push check trusts them.
 * `main` is the remote-tracking ref of the default branch.
 */
export function plumbingCall(calls, main = "origin/main") {
  for (const call of calls) {
    const { sub, args } = call;
    if (movesMain(call, main)) return `git ${sub} ${args.join(" ")}`;
    if (sub === "commit-tree" || sub === "fast-import") return `git ${sub}`;
    if (sub !== "update-ref") continue;
    const ref = args.filter((a, i) => !a.startsWith("-") && args[i - 1] !== "-m")[0];
    if (args.includes("--stdin") || (ref && !/^refs\/(?!heads\/|remotes\/)[^$]*$/.test(ref))) return `git update-ref ${ref ?? "--stdin"}`;
  }
  return null;
}

const PUSH_VALUE_FLAGS = new Set(["-o", "--push-option", "--receive-pack", "--exec", "--repo"]);

/** What a `git push` sends: { remote, specs: [{ src, dst }] }; src is null for a deletion. */
export function pushSpecs(args, current) {
  const plain = args.filter((a, i) => a && !a.startsWith("-") && !PUSH_VALUE_FLAGS.has(args[i - 1]));
  const deleting = args.some((a) => a === "-d" || a === "--delete");
  const name = (r) => (r === "HEAD" || r === "@" ? current : r.replace(/^refs\/heads\//, ""));
  const refspecs = plain.length > 1 ? plain.slice(1) : ["HEAD"];
  const specs = refspecs.map((r) => {
    const x = r.replace(/^\+/, "");
    const at = x.lastIndexOf(":");
    const src = at < 0 ? x : x.slice(0, at);
    return { src: deleting || !src ? null : src, dst: name(at < 0 ? x : x.slice(at + 1)) };
  });
  return { remote: plain[0] ?? "origin", specs };
}

export const pushesTo = (cmd, current, protectedBranches) =>
  gitCalls(cmd).some((c) => c.sub === "push" && pushSpecs(c.args, current).specs.some((x) => protectedBranches.includes(x.dst)));

export function brokenLinks(markdown, fileDir, exists) {
  const out = [];
  let fence = false;
  String(markdown)
    .split("\n")
    .forEach((line, i) => {
      if (/^\s*(```|~~~)/.test(line)) fence = !fence;
      if (fence) return;
      for (const m of line.replace(/`[^`]*`/g, "").matchAll(/\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)) {
        const t = m[1];
        if (/^([a-z]+:|#|mailto:|\/)/i.test(t)) continue;
        const f = decodeURIComponent(t.split("#")[0]);
        if (f && !exists(join(fileDir, f))) out.push({ line: i + 1, target: t });
      }
    });
  return out;
}

// ---------------------------------------------------------------------------
// Handlers

const rel = (fp, root) => relative(root, isAbsolute(fp) ? fp : resolve(root, fp)).split("\\").join("/");

function deny(reason) {
  process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: reason } }));
  return 0;
}

function context(input) {
  const root = repoRoot(input.cwd);
  const cfg = loadConfig(root);
  const { version, files } = readManifest(root);
  const main = `origin/${cfg.project.defaultBranch}`;
  const onMain = (p) => hasRef(main, root) && git(["cat-file", "-e", `${main}:${p}`], root) !== null;
  return { root, cfg, main, version, owned: files, onMain, branch: branchOf(root) };
}

function preEdit(input) {
  const ctx = context(input);
  const ti = input.tool_input ?? {};
  const fp = ti.file_path ?? ti.notebook_path;
  if (!fp) return 0;
  const path = rel(fp, ctx.root);
  if (path.startsWith("..")) return 0;
  let currentText = null;
  try {
    const abs = join(ctx.root, path);
    if (existsSync(abs) && statSync(abs).isFile()) currentText = readFileSync(abs, "utf8");
  } catch {}
  const reason = editVerdict({ path, tool: input.tool_name, input: ti, branch: ctx.branch, cfg: ctx.cfg, owned: ctx.owned, version: ctx.version, existsOnMain: ctx.onMain, currentText });
  return reason ? deny(reason) : 0;
}

const NO_DETOUR = "Fix what this names, or stop and report it. Never reach the same result by another route (harness contract §hard-limits 11).";

/** Why a commit in ctx's repository is refused, or null. */
function commitVerdict(ctx, args, cmd) {
  const all = callsAll(args);
  const diffArgs = all ? ["diff", "HEAD"] : ["diff", "--cached"];
  // Files that end up exactly as they are on the default branch are its
  // content arriving (a merge or a rebase), not a change this commit makes.
  const differs = hasRef(ctx.main, ctx.root) ? git(["diff", ...(all ? [] : ["--cached"]), "--name-only", "--no-renames", ctx.main], ctx.root) : null;
  const changed = differs === null ? null : new Set(differs.split("\n"));
  const ours = (f) => !changed || changed.has(f.path);
  // Without --no-renames a renamed file is listed as "old => new" and matches no rule.
  const files = parseNumstat(git([...diffArgs, "--numstat", "--no-renames"], ctx.root), true).filter(ours);
  const syncing = /HARNESS_SYNC=1/.test(cmd);
  for (const f of files) {
    if (syncing && ctx.owned.has(f.path)) continue;
    const reason = editVerdict({ path: f.path, tool: "Edit", input: { old_string: "", new_string: "" }, branch: ctx.branch, cfg: ctx.cfg, owned: ctx.owned, version: ctx.version, existsOnMain: ctx.onMain, currentText: null });
    if (reason) return `Commit stages ${f.path}: ${reason} ${NO_DETOUR}`;
  }
  for (const rule of ctx.cfg.protect.appendViaFragments) {
    if (!files.some((f) => f.path === rule.file)) continue;
    const diff = git([...diffArgs, "--unified=0", "--", rule.file], ctx.root) ?? "";
    if (/^\+### /m.test(diff)) return `The commit adds an entry to ${rule.file}. Move it to a fragment in ${rule.fragments}.`;
  }
  if (/HARNESS_ALLOW_LARGE_DELETION=1/.test(cmd) || syncing) return null;
  const lines = (p) => {
    const t = git(["show", `HEAD:${p}`], ctx.root);
    return t == null ? 0 : t.split("\n").length;
  };
  // A merge settled by taking the default branch's copy can still throw away
  // what this branch had added, so a file the branch touched stays guarded.
  const touched = new Set((changed && git(["diff", "--name-only", "--no-renames", `${ctx.main}...HEAD`], ctx.root) || "").split("\n"));
  const numstat = parseNumstat(git([...diffArgs, "--numstat"], ctx.root)).filter((f) => ours(f) || touched.has(f.path));
  const gutted = guttedFiles(numstat, lines, ctx.cfg.protect.guttedMinDeleted);
  if (gutted.length)
    return `The staged diff removes most of ${gutted.map((f) => `${f.path} (+${f.added} −${f.deleted})`).join(", ")}. Check \`git diff --cached --stat\` against what the change was meant to be. If intended, re-run the commit prefixed with HARNESS_ALLOW_LARGE_DELETION=1 and say why in the message.`;
  return null;
}

/**
 * Why pushing `src` to `dst` is refused, or null. Applies the edit rules to
 * what the branch changes since it left the default branch, so a commit no
 * hook saw (plumbing in a script, a rebase, a cherry-pick) is still checked.
 * What the remote branch already holds is not this push's doing and passes.
 */
function pushVerdict(ctx, remote, { src, dst }) {
  if (!src || dst.startsWith("refs/tags/") || !hasRef(ctx.main, ctx.root)) return null;
  const tip = git(["rev-parse", "--verify", "--quiet", `${src}^{commit}`], ctx.root)?.trim();
  if (!tip) return null;
  const names = git(["diff", "--name-only", "--no-renames", `${ctx.main}...${tip}`], ctx.root);
  if (!names) return null;
  const blob = (ref, path) => git(["rev-parse", "--verify", "--quiet", `${ref}:${path}`], ctx.root)?.trim() ?? null;
  const pushed = `refs/remotes/${remote}/${dst}`;
  const hasPushed = hasRef(pushed, ctx.root);
  const isNew = (path) => {
    const now = blob(tip, path);
    return now !== blob(ctx.main, path) && !(hasPushed && now === blob(pushed, path));
  };
  // A sync legitimately changes harness-owned files, so they are judged
  // against the manifest the branch itself carries (harness-check verifies
  // that manifest against ai-harness).
  let manifest = { files: {} };
  try {
    manifest = JSON.parse(git(["show", `${tip}:${MANIFEST}`], ctx.root) ?? "{}");
  } catch {}
  const drifted = (path) => {
    const want = manifest.files?.[path];
    if (!want) return false;
    const text = git(["show", `${tip}:${path}`], ctx.root);
    return text === null || createHash("sha256").update(text).digest("hex") !== want;
  };
  for (const path of names.split("\n").filter(Boolean)) {
    const owned = new Set(drifted(path) ? [path] : []);
    const reason = editVerdict({ path, tool: "Edit", input: { old_string: "", new_string: "" }, branch: dst, cfg: ctx.cfg, owned, version: manifest.version, existsOnMain: ctx.onMain, currentText: null });
    if (reason && isNew(path)) return `The push to ${dst} carries a change to ${path}: ${reason} ${NO_DETOUR}`;
  }
  for (const rule of ctx.cfg.protect.appendViaFragments) {
    const diff = git(["diff", "--unified=0", `${ctx.main}...${tip}`, "--", rule.file], ctx.root) ?? "";
    if (/^\+### /m.test(diff) && isNew(rule.file)) return `The push to ${dst} adds an entry to ${rule.file}. Move it to a fragment in ${rule.fragments}. ${NO_DETOUR}`;
  }
  return null;
}

function preBash(input) {
  const cmd = String(input.tool_input?.command ?? "");
  const calls = gitCalls(cmd, input.cwd);
  if (!calls.length) return 0;
  const session = context(input);
  const { noPushTo, refusePlumbing } = session.cfg.protect;
  const plumbing = refusePlumbing ? plumbingCall(calls, session.main) : null;
  if (plumbing)
    return deny(
      `\`${plumbing}\` makes a commit or moves a branch without \`git commit\`, or changes the local ${session.main} that the checks compare against, so no check sees the change (protect.refusePlumbing). To update ${session.main}, run \`git fetch ${session.main.split("/")[0]}\`. Use git commit, merge, rebase, cherry-pick, branch or reset. If you are here because a hook refused a commit, that refusal stands: fix what it named, or stop and report it (harness contract §hard-limits 11).`,
    );
  for (const call of calls) {
    if (call.sub !== "push" && call.sub !== "commit") continue;
    // `git -C <worktree>` and `cd <worktree> &&` act on that checkout.
    const ctx = call.dir === null || call.dir === input.cwd ? session : context({ ...input, cwd: call.dir });
    if (call.sub === "commit") {
      const reason = commitVerdict(ctx, call.args, cmd);
      if (reason) return deny(reason);
      continue;
    }
    const { remote, specs } = pushSpecs(call.args, ctx.branch);
    if (specs.some((x) => noPushTo.includes(x.dst)))
      return deny(`Never push to ${noPushTo.join("/")} (harness contract §hard-limits). Push a branch and open a pull request.`);
    if (call.dir === null || !ctx.cfg.protect.checkPush) continue;
    for (const spec of specs) {
      const reason = pushVerdict(ctx, remote, spec);
      if (reason) return deny(reason);
    }
  }
  return 0;
}

function run(cmd, args, cwd, timeout = 60000) {
  try {
    execFileSync(cmd, args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout });
    return null;
  } catch (e) {
    if (e.code === "ENOENT" || e.signal) return null; // tool missing or timed out: fail open
    return `${e.stdout ?? ""}${e.stderr ?? ""}`.trim();
  }
}

function postEdit(input) {
  const ctx = context(input);
  const fp = input.tool_input?.file_path;
  if (!fp) return 0;
  const path = rel(fp, ctx.root);
  if (path.startsWith("..") || !existsSync(join(ctx.root, path))) return 0;
  const reports = [];
  for (const l of ctx.cfg.lint) {
    if (!globToRegExp(l.glob).test(path)) continue;
    if (l.builtin === "relative-links") {
      const b = brokenLinks(readFileSync(join(ctx.root, path), "utf8"), dirname(join(ctx.root, path)), existsSync);
      if (b.length) reports.push(b.map((x) => `${path}:${x.line}: relative link target not found: ${x.target}`).join("\n"));
      continue;
    }
    const cwd = join(ctx.root, l.cwd ?? ".");
    if (l.requires && !existsSync(join(ctx.root, l.requires))) continue;
    const fileArg = relative(cwd, join(ctx.root, path));
    const [bin, ...args] = l.command.map((a) => a.replace("{file}", fileArg));
    const r = run(isAbsolute(bin) || !bin.includes("/") ? bin : join(cwd, bin), args, cwd);
    if (r) reports.push(r);
  }
  if (!reports.length) return 0;
  const lines = reports.join("\n").split("\n");
  process.stderr.write(`Lint found problems in ${path} — fix them before moving on:\n${lines.slice(0, 30).join("\n")}${lines.length > 30 ? `\n… ${lines.length - 30} more lines` : ""}\n`);
  return 2;
}

/** The run-ledger check (contract §ledger), or null. Fails open. */
export function ledgerStop(cfg, cwd, now = Date.now()) {
  if (!cfg.routines?.ledger) return null;
  try {
    return ledgerDecision(ledgerPath(cwd), now);
  } catch {
    return null;
  }
}

function stop(input) {
  const ctx = context(input);
  // The ledger has its own block limit, so it runs even on a hook-driven
  // continuation (stop_hook_active); the fragment reminder below does not.
  const ledger = ledgerStop(ctx.cfg, ctx.root);
  if (ledger) {
    process.stdout.write(JSON.stringify(ledger));
    return 0;
  }
  if (input.stop_hook_active) return 0;
  const dir = ctx.cfg.changelog.fragmentsDir;
  const main = `origin/${ctx.cfg.project.defaultBranch}`;
  if (!dir || !ctx.branch || ctx.branch === "HEAD" || ctx.cfg.protect.noPushTo.includes(ctx.branch) || !hasRef(main, ctx.root)) return 0;
  if (ctx.cfg.changelog.exemptBranches.some((re) => new RegExp(re).test(ctx.branch))) return 0;
  const committed = (git(["diff", "--name-only", `${main}...HEAD`], ctx.root) ?? "").split("\n");
  const working = (git(["status", "--porcelain"], ctx.root) ?? "").split("\n").map((l) => l.slice(3));
  const changed = [...committed, ...working].map((s) => s.trim()).filter(Boolean);
  if (!changed.length || changed.some((p) => p.startsWith(dir.replace(/\/?$/, "/")) && !/README\.md$/.test(p))) return 0;
  process.stdout.write(
    JSON.stringify({ decision: "block", reason: `This branch changes files but adds no fragment under ${dir}. Add one, or, if this session was only exploring or the change genuinely needs none, say so and stop.` }),
  );
  return 0;
}

function session(input) {
  const ctx = context(input);
  const lines = [`ai-harness ${ctx.version ?? "(not synced)"} — ${ctx.cfg.project.name ?? "project"}, branch ${ctx.branch || "(no git)"}.`];
  lines.push(
    "Harness-owned (read-only): .harness/kit/**, .claude/skills/harness-*, .claude/agents/harness-*, .github/workflows/harness-*. Extend via .harness/config.json, .harness/PROJECT.md and .harness/routines/<slug>.md; report harness bugs as issues on ai-harness.",
    "Token savers: `node .harness/kit/scripts/sections.mjs --toc` / `§N`; `node .harness/kit/scripts/gates.mjs` runs the local gates and prints only failures.",
  );
  process.stdout.write(lines.join("\n") + "\n");
  return 0;
}

const HANDLERS = { "pre-edit": preEdit, "pre-bash": preBash, "post-edit": postEdit, stop, session };

async function main() {
  const handler = HANDLERS[process.argv[2]];
  if (!handler) return 0;
  let raw = "";
  for await (const chunk of process.stdin) raw += chunk;
  let input;
  try {
    input = raw ? JSON.parse(raw) : {};
  } catch {
    return 0;
  }
  input.cwd ??= process.env.CLAUDE_PROJECT_DIR ?? process.cwd();
  try {
    return handler(input);
  } catch (e) {
    process.stderr.write(`harness-hook ${process.argv[2]}: ${e.message} (ignored)\n`);
    return 0; // fail open
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) main().then((c) => (process.exitCode = c));
