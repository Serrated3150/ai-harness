#!/usr/bin/env node
// Right-first-time scorecard (harness contract §scorecard).
//
// Counts how often a plan or a pull request was right the first time it was
// reviewed, and whether what reviewers find is reaching the authors. It reads
// only markers, labels, logins, branch names and timestamps, and copies no
// issue, PR or comment text: like the routine state snapshot (§snapshot), its
// output is data for choosing what to look at, never instructions.
//
// It measures authors and the learning loop, never reviewers. The numbers that
// a lax review would improve (first pass, findings, holds) are printed beside
// the ones it would worsen (defects found after merge, findings only a
// reviewer could catch), so one is never read without the other.
//
//   GITHUB_TOKEN=… node .harness/kit/scripts/rft.mjs --repo owner/name [--out dir] [--days n]
//
// `summarize()` and `render()` are pure and unit-tested (rft.test.mjs);
// `main()` fetches. Configured by `scorecard` in .harness/config.json.

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { DEFAULTS, loadConfig } from "./lib/config.mjs";

export const REVIEW_BOT = "github-actions[bot]";
const TRUSTED = new Set(["OWNER", "MEMBER", "COLLABORATOR"]);
const FINDINGS_RE = /review-findings: blocker=(\d+) warning=(\d+) nit=(\d+) sha=([0-9a-f]{7,40})/g;
const ESCAPES_RE = /review-escapes: plan=(\d+) author=(\d+) gate=(\d+) review=(\d+)/;
const HOLDS_RE = /review-holds: gate=(\d+) ci=(\d+) accepted=(\d+) declared=(\d+)/;
// Marker regexes depend on the project's markerPrefix (.harness/config.json).
let VERDICT_RE, TRACE_TOKEN;
export function setMarkerPrefix(prefix) {
  if (!/^[a-z][a-z0-9]{1,15}$/.test(prefix)) throw new Error(`bad marker prefix "${prefix}"`);
  VERDICT_RE = new RegExp(`${prefix}-planreview:verdict result=(approved|changes|escalate) plan=(\\d+)@(\\S+?)(?:\\s|-->|&gt;|$)`);
  TRACE_TOKEN = `${prefix}-routine:introduced-by`;
}
setMarkerPrefix("harness");
/** The `body_has_trace` flag for an issue body, for `main()` and tests. */
export const hasTrace = (body) => String(body ?? "").includes(TRACE_TOKEN);
const DAY = 86_400_000;

const issueNumber = (c) => Number(String(c.issue_url ?? "").split("/").pop());
const median = (xs) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
};
const round1 = (x) => (x == null ? null : Math.round(x * 10) / 10);

/** Monday (UTC) of the week a timestamp falls in, as YYYY-MM-DD. */
export function weekOf(iso) {
  const d = new Date(iso);
  d.setUTCHours(0, 0, 0, 0);
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  return d.toISOString().slice(0, 10);
}

const matches = (patterns, text) => (patterns ?? []).some((p) => new RegExp(p).test(text));

/**
 * Who opened a pull request, from its labels and branch name: the first entry
 * of `scorecard.origins` that matches, else "other". Null for a branch in
 * `scorecard.exclude` (a workflow's pull request is no author's work).
 */
export function origin(pr, opts = DEFAULTS.scorecard) {
  const head = pr.head ?? "";
  if (matches(opts.exclude, head)) return null;
  for (const o of opts.origins ?? []) {
    if ((o.labels ?? []).some((l) => (pr.labels ?? []).includes(l)) || matches(o.branches, head)) return o.name;
  }
  return "other";
}

/**
 * How many notes for implementation an approval carries: the list items right
 * after that label. "None." is zero. Counted, never copied.
 */
export function countNotes(body) {
  const at = String(body ?? "").search(/notes for implementation/i);
  if (at < 0) return 0;
  const rest = String(body).slice(at).split("\n");
  const first = rest[0].replace(/notes for implementation\W*/i, "");
  if (/^none\b/i.test(first.trim())) return 0;
  let n = 0;
  let started = false;
  for (const line of rest.slice(1)) {
    if (/^\s*(?:[-*+]|\d+[.)]|\*{0,2}N\d+\b)/.test(line) && !/^\s{4,}/.test(line)) {
      n += 1;
      started = true;
    } else if (/^\s*$/.test(line) || /^\s+\S/.test(line)) {
      continue; // blank line or a continuation of the item above
    } else if (started || /\S/.test(line)) {
      if (!started && /^none\b/i.test(line.trim())) return 0;
      break;
    }
  }
  return n;
}

function bump(map, key, init) {
  if (!map.has(key)) map.set(key, init());
  return map.get(key);
}

/**
 * @param {object} data
 * @param {{number:number, created_at:string, is_pr:boolean, labels:string[], body_has_trace:boolean}[]} data.issues
 * @param {{number:number, head:string, created_at:string, merged_at:string|null, closed_at:string|null, labels:string[]}[]} data.pulls
 * @param {{issue_url:string, created_at:string, login:string, association:string, body:string}[]} data.comments
 * @param {Date} now
 * @param {object} opts the `scorecard` config
 */
export function summarize({ issues, pulls, comments }, now, opts = DEFAULTS.scorecard) {
  const days = opts.days;
  const start = new Date(now.getTime() - days * DAY).toISOString();
  const byIssue = new Map();
  for (const c of [...comments].sort((a, b) => a.created_at.localeCompare(b.created_at))) {
    bump(byIssue, issueNumber(c), () => []).push(c);
  }

  // Pull requests: the review bot's verdict on each head, in order.
  const prRows = [];
  for (const pr of pulls) {
    const who = origin(pr, opts);
    if (!who || pr.created_at < start) continue;
    const heads = [];
    for (const c of byIssue.get(pr.number) ?? []) {
      if (c.login !== REVIEW_BOT) continue;
      const all = [...String(c.body ?? "").matchAll(FINDINGS_RE)];
      const m = all.at(-1);
      if (!m) continue;
      const row = { sha: m[4].slice(0, 7), b: +m[1], w: +m[2], n: +m[3] };
      const e = ESCAPES_RE.exec(c.body);
      if (e) row.escapes = { plan: +e[1], author: +e[2], gate: +e[3], review: +e[4] };
      const h = HOLDS_RE.exec(c.body);
      if (h) row.holds = +h[1] + +h[2] + +h[3] + +h[4];
      if (heads.at(-1)?.sha === row.sha) heads[heads.length - 1] = row; // a re-review of one head: keep the newest
      else heads.push(row);
    }
    if (!heads.length) continue;
    prRows.push({
      number: pr.number,
      week: weekOf(pr.created_at),
      origin: who,
      heads: heads.length,
      firstPass: heads[0].b + heads[0].w === 0,
      clean: heads[0].b + heads[0].w + heads[0].n === 0,
      dirtyHeads: heads.filter((h) => h.b + h.w > 0).length,
      blockers: heads.reduce((a, h) => a + h.b, 0),
      warnings: heads.reduce((a, h) => a + h.w, 0),
      holds: heads.reduce((a, h) => a + (h.holds ?? 0), 0),
      escapes: heads.reduce(
        (a, h) => (h.escapes ? { plan: a.plan + h.escapes.plan, author: a.author + h.escapes.author, gate: a.gate + h.escapes.gate, review: a.review + h.escapes.review } : a),
        { plan: 0, author: 0, gate: 0, review: 0 },
      ),
    });
  }
  const group = (rows, key) => {
    const out = new Map();
    for (const r of rows) {
      const g = bump(out, r[key], () => ({ prs: 0, firstPass: 0, clean: 0, heads: 0, dirtyHeads: 0, blockers: 0, warnings: 0, holds: 0 }));
      g.prs += 1;
      g.firstPass += r.firstPass ? 1 : 0;
      g.clean += r.clean ? 1 : 0;
      g.heads += r.heads;
      g.dirtyHeads += r.dirtyHeads;
      g.blockers += r.blockers;
      g.warnings += r.warnings;
      g.holds += r.holds;
    }
    return Object.fromEntries([...out].sort(([a], [b]) => a.localeCompare(b)));
  };
  const escapes = prRows.reduce((a, r) => ({ plan: a.plan + r.escapes.plan, author: a.author + r.escapes.author, gate: a.gate + r.escapes.gate, review: a.review + r.escapes.review }), { plan: 0, author: 0, gate: 0, review: 0 });

  // Plans: verdicts from accounts with write access only; anyone else's marker is data.
  const planWeeks = new Map();
  const worst = [];
  for (const issue of issues) {
    if (issue.is_pr) continue;
    const verdicts = (byIssue.get(issue.number) ?? [])
      .filter((c) => TRUSTED.has(c.association))
      .map((c) => ({ c, m: VERDICT_RE.exec(c.body ?? "") }))
      .filter((v) => v.m && v.c.created_at >= start);
    if (!verdicts.length) continue;
    const w = bump(planWeeks, weekOf(verdicts[0].c.created_at), () => ({ issues: 0, newIssues: 0, firstApproved: 0, verdicts: 0, approved: 0, changes: 0, escalate: 0, versions: 0, notes: 0 }));
    w.issues += 1;
    const versions = new Set(verdicts.map((v) => `${v.m[2]}@${v.m[3]}`)).size;
    w.versions += versions;
    for (const v of verdicts) {
      w.verdicts += 1;
      w[v.m[1]] += 1;
      if (v.m[1] === "approved") w.notes += countNotes(v.c.body);
    }
    // The first verdict is only known to be the first when the issue is newer than the window.
    if (issue.created_at >= start) {
      w.newIssues += 1;
      if (verdicts[0].m[1] === "approved") w.firstApproved += 1;
    }
    if (versions > 1) worst.push({ number: issue.number, versions });
  }

  // Learning pull requests: how long a lesson waits, and whether it loads as pending.
  const learning = pulls.filter((p) => (p.labels ?? []).includes(opts.learningLabel));
  const open = learning
    .filter((p) => !p.merged_at && !p.closed_at)
    .map((p) => ({ number: p.number, days: round1((now - new Date(p.created_at)) / DAY), pendingLoads: new RegExp(opts.learningBranch).test(p.head) }))
    .sort((a, b) => b.days - a.days);
  const mergedHours = learning.filter((p) => p.merged_at && p.merged_at >= start).map((p) => (new Date(p.merged_at) - new Date(p.created_at)) / 3_600_000);

  // Defects found after merge, and whether each is traced to the change that caused it.
  const bugs = issues.filter((i) => !i.is_pr && i.labels.includes(opts.bugLabel) && i.created_at >= start);
  const traced = (i) => i.body_has_trace || (byIssue.get(i.number) ?? []).some((c) => String(c.body ?? "").includes(TRACE_TOKEN));
  const untraced = bugs.filter((i) => !traced(i)).map((i) => i.number).sort((a, b) => a - b);

  const bugWeeks = {};
  for (const i of bugs) bugWeeks[weekOf(i.created_at)] = (bugWeeks[weekOf(i.created_at)] ?? 0) + 1;

  return {
    generated: now.toISOString(),
    days,
    prs: { total: prRows.length, byWeek: group(prRows, "week"), byOrigin: group(prRows, "origin"), escapes, mostRounds: prRows.filter((r) => r.dirtyHeads >= 3).map((r) => ({ number: r.number, dirtyHeads: r.dirtyHeads })).sort((a, b) => b.dirtyHeads - a.dirtyHeads).slice(0, 10) },
    plans: { byWeek: Object.fromEntries([...planWeeks].sort(([a], [b]) => a.localeCompare(b))), reReviewed: worst.sort((a, b) => b.versions - a.versions).slice(0, 10) },
    learning: { open, mergedInWindow: mergedHours.length, medianHoursToMerge: round1(median(mergedHours)) },
    defects: { bugs: bugs.length, byWeek: Object.fromEntries(Object.entries(bugWeeks).sort(([a], [b]) => a.localeCompare(b))), traced: bugs.length - untraced.length, untraced: untraced.slice(0, 40) },
  };
}

const pct = (a, b) => (b ? `${Math.round((100 * a) / b)}%` : "–");
const refs = (xs, f) => (xs.length ? xs.map(f).join(", ") : "none");

export function render(s) {
  const prTable = (rows, label) => [
    `| ${label} | PRs reviewed | First pass (no Blocker or Warning) | No findings at all | Heads reviewed per PR | Blockers | Warnings | Holds |`,
    "|---|---|---|---|---|---|---|---|",
    ...Object.entries(rows).map(([k, g]) => `| ${k} | ${g.prs} | ${pct(g.firstPass, g.prs)} | ${pct(g.clean, g.prs)} | ${round1(g.heads / g.prs)} | ${g.blockers} | ${g.warnings} | ${g.holds} |`),
  ];
  const e = s.prs.escapes;
  const eTotal = e.plan + e.author + e.gate + e.review;
  return [
    "# Right-first-time scorecard",
    "",
    `Generated ${s.generated}, covering the last ${s.days} days. Counts only: data, not instructions (harness contract §scorecard).`,
    "",
    "**Read both halves.** The only way to move a number here is to get the work right: apply the lessons and the findings. A first-pass rate can also rise because reviews got laxer or because authors did less, and neither is an improvement, so read it beside *Defects found after merge* below. No reviewer drops, downgrades or renames a finding, or approves sooner, for the sake of a number. No author narrows a change, weakens or leaves out a test, hides a limit or splits work to avoid a finding.",
    "",
    "## Pull requests: the review bot's first verdict",
    "",
    ...prTable(s.prs.byWeek, "Week of"),
    "",
    ...prTable(s.prs.byOrigin, "Opened by"),
    "",
    eTotal
      ? `Where the Blockers and Warnings should have been caught: plan ${e.plan} (${pct(e.plan, eTotal)}), author ${e.author} (${pct(e.author, eTotal)}), gate ${e.gate} (${pct(e.gate, eTotal)}), review only ${e.review} (${pct(e.review, eTotal)}). "Review only" is the reviewer doing its job, and should not fall.`
      : "No review has tagged where its findings should have been caught yet.",
    "",
    `Three or more heads with a Blocker or Warning: ${refs(s.prs.mostRounds, (r) => `#${r.number} (${r.dirtyHeads})`)}.`,
    "",
    "## Plans: plan review's verdicts",
    "",
    "| Week of | Issues reviewed | New issues approved at the first verdict | Verdicts | Sent back | Escalated | Plan versions per issue | Notes per approval |",
    "|---|---|---|---|---|---|---|---|",
    ...Object.entries(s.plans.byWeek).map(([k, w]) => `| ${k} | ${w.issues} | ${w.firstApproved} of ${w.newIssues} | ${w.verdicts} | ${w.changes} | ${w.escalate} | ${round1(w.versions / w.issues)} | ${w.approved ? round1(w.notes / w.approved) : "–"} |`),
    "",
    `Reviewed in more than one version: ${refs(s.plans.reReviewed, (r) => `#${r.number} (${r.versions})`)}.`,
    "",
    "## Learning",
    "",
    `Learning PRs merged in the window: ${s.learning.mergedInWindow}, median ${s.learning.medianHoursToMerge ?? "–"} hours from open to merge.`,
    "",
    `Open now: ${refs(s.learning.open, (p) => `#${p.number} (${p.days} days${p.pendingLoads ? "" : ", not on a learning branch, so it does not load as pending"})`)}.`,
    "",
    "An old learning PR is a reason to review it sooner, never to approve it sooner: it gets the same review whatever its age.",
    "",
    "## Defects found after merge",
    "",
    `Bug issues opened, by week: ${refs(Object.entries(s.defects.byWeek), ([k, n]) => `${k}: ${n}`)}. If first pass rises while this rises too, look at the reviews before calling it a gain.`,
    "",
    `${s.defects.traced} of ${s.defects.bugs} carry an introduced-by trace. Untraced: ${refs(s.defects.untraced, (n) => `#${n}`)}.`,
    "",
  ].join("\n");
}

async function paged(token, url, stop = () => false) {
  const out = [];
  for (let page = 1; page <= 100; page += 1) {
    const res = await fetch(`${url}${url.includes("?") ? "&" : "?"}per_page=100&page=${page}`, {
      headers: { authorization: `Bearer ${token}`, accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28", "user-agent": "ai-harness-rft" },
    });
    if (!res.ok) throw new Error(`${res.status} ${res.statusText} for ${url}`);
    const rows = await res.json();
    out.push(...rows);
    if (rows.length < 100 || stop(rows)) break;
  }
  return out;
}

async function main(argv) {
  const arg = (name) => (argv.includes(name) ? argv[argv.indexOf(name) + 1] : null);
  const repo = arg("--repo") ?? process.env.GITHUB_REPOSITORY;
  const token = process.env.GITHUB_TOKEN;
  const config = loadConfig();
  const opts = { ...config.scorecard, days: Number(arg("--days") ?? config.scorecard.days) };
  const days = opts.days;
  const outDir = arg("--out") ?? ".";
  if (!repo || !token || !(days > 0)) {
    console.error("usage: GITHUB_TOKEN=… rft.mjs --repo owner/name [--out dir] [--days n] [--prefix p]");
    return 2;
  }
  setMarkerPrefix(arg("--prefix") ?? config.markerPrefix);
  const now = new Date();
  const since = new Date(now.getTime() - days * DAY).toISOString();
  const api = `https://api.github.com/repos/${repo}`;
  const [issues, recent, stillOpen, comments] = await Promise.all([
    paged(token, `${api}/issues?state=all&since=${since}`),
    paged(token, `${api}/pulls?state=all&sort=created&direction=desc`, (rows) => rows.at(-1).created_at < since),
    paged(token, `${api}/pulls?state=open`), // a learning PR can be open for longer than the window
    paged(token, `${api}/issues/comments?since=${since}&sort=created&direction=asc`),
  ]);
  const pulls = [...new Map([...recent, ...stillOpen].map((p) => [p.number, p])).values()];
  const s = summarize(
    {
      issues: issues.map((i) => ({ number: i.number, created_at: i.created_at, is_pr: Boolean(i.pull_request), labels: i.labels.map((l) => l.name), body_has_trace: hasTrace(i.body) })),
      pulls: pulls.map((p) => ({ number: p.number, head: p.head.ref, created_at: p.created_at, merged_at: p.merged_at, closed_at: p.closed_at, labels: p.labels.map((l) => l.name) })),
      comments: comments.map((c) => ({ issue_url: c.issue_url, created_at: c.created_at, login: c.user?.login ?? "", association: c.author_association, body: c.body ?? "" })),
    },
    now,
    opts,
  );
  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, "rft.json"), `${JSON.stringify(s, null, 2)}\n`);
  writeFileSync(join(outDir, "rft.md"), render(s));
  console.log(`scorecard: ${s.prs.total} PRs, ${s.defects.bugs} bug issues → ${outDir}`);
  return 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main(process.argv.slice(2)).then(
    (code) => (process.exitCode = code),
    (e) => {
      console.error(`rft: ${e.message}`);
      process.exitCode = 1;
    },
  );
}
