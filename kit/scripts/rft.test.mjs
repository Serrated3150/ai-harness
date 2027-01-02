import assert from "node:assert/strict";
import { test } from "node:test";
import { countNotes, origin, render, summarize, weekOf } from "./rft.mjs";

const now = new Date("2027-01-02T12:00:00Z");
const url = (n) => `https://api.github.com/repos/o/r/issues/${n}`;
const bot = (n, at, b, w, nit, sha, extra = "") => ({
  issue_url: url(n),
  created_at: at,
  login: "github-actions[bot]",
  association: "NONE",
  body: `review\n${extra}\n<!-- review-findings: blocker=${b} warning=${w} nit=${nit} sha=${sha.padEnd(40, "0")} -->`,
});
const verdict = (n, at, result, plan, body = "", association = "OWNER") => ({
  issue_url: url(n),
  created_at: at,
  login: "owner",
  association,
  body: `<!-- harness-planreview:verdict result=${result} plan=${plan} -->\n${body}`,
});
const pr = (number, head, created_at, extra = {}) => ({ number, head, created_at, merged_at: null, closed_at: null, labels: [], ...extra });
const issue = (number, created_at, labels = [], extra = {}) => ({ number, created_at, is_pr: false, labels, body_has_trace: false, ...extra });

test("weekOf gives the Monday of the week, in UTC", () => {
  assert.equal(weekOf("2027-01-02T23:59:00Z"), "2026-12-28");
  assert.equal(weekOf("2026-12-28T00:00:00Z"), "2026-12-28");
  assert.equal(weekOf("2026-12-27T23:59:59Z"), "2026-12-21");
});

test("origin reads the branch and the label, and leaves workflow PRs out", () => {
  assert.equal(origin({ head: "claude/issue-12-x" }), "intake");
  assert.equal(origin({ head: "claude/kind-bohr-1", labels: ["routine-learning"] }), "learning");
  assert.equal(origin({ head: "claude/routine-learning-pr-review" }), "learning");
  assert.equal(origin({ head: "claude/trusting-volta" }), "other");
  assert.equal(origin({ head: "dependabot/npm/x" }), null);
  const opts = { origins: [{ name: "cleanup", branches: ["^cleanup/"] }], exclude: ["^bot/"] };
  assert.equal(origin({ head: "cleanup/web" }, opts), "cleanup");
  assert.equal(origin({ head: "bot/fold" }, opts), null);
  assert.equal(origin({ head: "claude/issue-12-x" }, opts), "other");
});

test("countNotes counts the list under the label, and None is zero", () => {
  assert.equal(countNotes("ok.\n\nNotes for implementation: None."), 0);
  assert.equal(countNotes("ok.\n\n**Notes for implementation:**\nNone.\n"), 0);
  assert.equal(countNotes("Notes for implementation:\n\n1. one\n   more of one\n2. two\n\n- three\n\nRound 1 of 2.\n- not a note"), 3);
  assert.equal(countNotes("Notes for implementation:\n- **N1** a\n- **N2** b\n<!-- harness-gatekeeper:verdict -->"), 2);
  assert.equal(countNotes("approved, nothing else"), 0);
});

test("a PR's first pass is judged on its first reviewed head, and a re-review of one head keeps the newest", () => {
  const s = summarize(
    {
      issues: [],
      pulls: [pr(1, "claude/issue-1-a", "2026-12-29T00:00:00Z"), pr(2, "claude/x", "2026-12-30T00:00:00Z"), pr(3, "dependabot/npm/a", "2026-12-30T00:00:00Z"), pr(4, "claude/old", "2026-11-01T00:00:00Z")],
      comments: [
        bot(1, "2026-12-29T01:00:00Z", 0, 0, 1, "aaa"),
        bot(2, "2026-12-30T01:00:00Z", 1, 2, 0, "bbb"),
        bot(2, "2026-12-30T02:00:00Z", 0, 1, 0, "bbb", "<!-- review-escapes: plan=0 author=1 gate=0 review=0 -->\n<!-- review-holds: gate=1 ci=1 accepted=0 declared=0 -->"),
        bot(2, "2026-12-30T03:00:00Z", 0, 0, 0, "ccc"),
        bot(3, "2026-12-30T01:00:00Z", 0, 0, 0, "ddd"),
        bot(4, "2026-11-01T01:00:00Z", 1, 0, 0, "eee"),
        { ...bot(1, "2026-12-29T02:00:00Z", 5, 5, 5, "fff"), login: "someone-else" },
      ],
    },
    now,
  );
  assert.equal(s.prs.total, 2);
  assert.deepEqual(s.prs.byOrigin.intake, { prs: 1, firstPass: 1, clean: 0, heads: 1, dirtyHeads: 0, blockers: 0, warnings: 0, holds: 0 });
  assert.deepEqual(s.prs.byOrigin.other, { prs: 1, firstPass: 0, clean: 0, heads: 2, dirtyHeads: 1, blockers: 0, warnings: 1, holds: 2 });
  assert.deepEqual(s.prs.escapes, { plan: 0, author: 1, gate: 0, review: 0 });
  assert.deepEqual(Object.keys(s.prs.byWeek), ["2026-12-28"]);
});

test("plans: only trusted verdicts count, versions and send-backs are counted, first verdict only for new issues", () => {
  const s = summarize(
    {
      issues: [issue(10, "2026-12-29T00:00:00Z"), issue(11, "2026-10-01T00:00:00Z"), issue(12, "2026-12-29T00:00:00Z")],
      pulls: [],
      comments: [
        verdict(10, "2026-12-30T00:00:00Z", "changes", "100@2026-12-29T01:00:00Z"),
        verdict(10, "2026-12-31T00:00:00Z", "approved", "100@2026-12-30T05:00:00Z", "Notes for implementation:\n1. a\n2. b"),
        verdict(11, "2026-12-30T00:00:00Z", "approved", "200@2026-10-02T00:00:00Z", "Notes for implementation: None."),
        verdict(12, "2026-12-30T00:00:00Z", "approved", "300@2026-12-29T00:00:00Z", "", "NONE"),
      ],
    },
    now,
  );
  assert.deepEqual(s.plans.byWeek["2026-12-28"], { issues: 2, newIssues: 1, firstApproved: 0, verdicts: 3, approved: 2, changes: 1, escalate: 0, versions: 3, notes: 2 });
  assert.deepEqual(s.plans.reReviewed, [{ number: 10, versions: 2 }]);
});

test("learning and defects: open learning PRs with their age, and bugs with no trace", () => {
  const s = summarize(
    {
      issues: [issue(20, "2026-12-30T00:00:00Z", ["bug"]), issue(21, "2026-12-30T00:00:00Z", ["bug"], { body_has_trace: true }), issue(22, "2026-12-30T00:00:00Z", ["bug"]), issue(23, "2026-12-30T00:00:00Z", ["enhancement"])],
      pulls: [
        pr(30, "claude/routine-learning-pr-review", "2026-12-31T12:00:00Z", { labels: ["routine-learning"] }),
        pr(31, "claude/kind-bohr-1", "2026-12-23T12:00:00Z", { labels: ["routine-learning"] }),
        pr(32, "claude/routine-learning-x", "2026-12-30T00:00:00Z", { labels: ["routine-learning"], merged_at: "2026-12-31T00:00:00Z", closed_at: "2026-12-31T00:00:00Z" }),
      ],
      comments: [{ issue_url: url(22), created_at: "2026-12-31T00:00:00Z", login: "owner", association: "OWNER", body: "<!-- harness-routine:introduced-by pr=none -->" }],
    },
    now,
  );
  assert.deepEqual(s.learning.open, [
    { number: 31, days: 10, pendingLoads: false },
    { number: 30, days: 2, pendingLoads: true },
  ]);
  assert.equal(s.learning.medianHoursToMerge, 24);
  assert.deepEqual(s.defects, { bugs: 3, byWeek: { "2026-12-28": 3 }, traced: 2, untraced: [20] });
  assert.match(render(s), /look at the reviews before calling it a gain/);
  assert.match(render(s), /No author narrows a change/);
});

test("render prints tables and copies no comment text", () => {
  const s = summarize(
    { issues: [issue(10, "2026-12-29T00:00:00Z")], pulls: [pr(1, "claude/issue-1-a", "2026-12-29T00:00:00Z")], comments: [bot(1, "2026-12-29T01:00:00Z", 0, 1, 0, "aaa", "SECRET-TEXT"), verdict(10, "2026-12-30T00:00:00Z", "approved", "1@x", "SECRET-TEXT")] },
    now,
  );
  const md = render(s);
  assert.match(md, /\| intake \| 1 \| 0% \| 0% \| 1 \| 0 \| 1 \| 0 \|/);
  assert.match(md, /\| 2026-12-28 \| 1 \| 1 of 1 \| 1 \| 0 \| 0 \| 1 \| 0 \|/);
  assert.ok(!md.includes("SECRET-TEXT") && !JSON.stringify(s).includes("SECRET-TEXT"));
});
