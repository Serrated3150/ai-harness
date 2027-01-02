import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { globToRegExp, matchesAny } from "./glob.mjs";
import { DEFAULTS, loadConfig, merge, validate } from "./config.mjs";

test("glob: *, **, ?, {a,b}", () => {
  assert.ok(globToRegExp("*.md").test("README.md"));
  assert.ok(!globToRegExp("*.md").test("docs/README.md"));
  assert.ok(globToRegExp("**/*.md").test("README.md"));
  assert.ok(globToRegExp("**/*.md").test("a/b/c.md"));
  assert.ok(globToRegExp("web/**").test("web/a/b.ts"));
  assert.ok(globToRegExp("web/**/*.{ts,tsx}").test("web/app/x.tsx"));
  assert.ok(!globToRegExp("web/**/*.{ts,tsx}").test("web/app/x.js"));
  assert.ok(globToRegExp("db/migrations/00??_*.sql").test("db/migrations/0012_x.sql"));
  assert.ok(globToRegExp("a.b").test("a.b") && !globToRegExp("a.b").test("axb"));
  assert.ok(matchesAny("x/y.png", ["**/*.png"]));
});

test("merge: objects deep, arrays replace", () => {
  const m = merge({ a: { b: 1, c: [1, 2] }, d: 1 }, { a: { c: [3] }, e: 2 });
  assert.deepEqual(m, { a: { b: 1, c: [3] }, d: 1, e: 2 });
});

test("validate reports actionable errors", () => {
  assert.deepEqual(validate({}), []);
  assert.match(validate({ markerPrefix: "Bad Prefix" })[0], /markerPrefix/);
  assert.match(validate({ gates: { web: { paths: "web/**", steps: [] } } })[0], /paths/);
  assert.match(validate({ lint: [{ glob: "*.ts" }] })[0], /command/);
  assert.match(validate({ protect: { checkPush: "no" } })[0], /checkPush must be true or false/);
  assert.match(validate({ scorecard: { days: 0 } })[0], /scorecard.days/);
  assert.match(validate({ scorecard: { origins: [{ branches: ["^x"] }] } })[0], /needs a name/);
  assert.match(validate({ scorecard: { origins: [{ name: "a", branches: ["("] }] } })[0], /regexes/);
  assert.match(validate({ scorecard: { exclude: "^bot/" } })[0], /scorecard.exclude/);
  assert.match(validate({ pr: { requiredHeadings: [""] } })[0], /requiredHeadings/);
  assert.deepEqual(validate({ scorecard: { days: 14, origins: [{ name: "a", labels: ["x"] }], exclude: [] }, pr: { requiredHeadings: ["Plan"] } }), []);
});

test("loadConfig: defaults without a file, merged with one", () => {
  const dir = mkdtempSync(join(tmpdir(), "harness-"));
  assert.equal(loadConfig(dir).markerPrefix, DEFAULTS.markerPrefix);
  mkdirSync(join(dir, ".harness"));
  writeFileSync(join(dir, ".harness/config.json"), JSON.stringify({ markerPrefix: "acme", protect: { noPushTo: ["trunk"] } }));
  const c = loadConfig(dir);
  assert.equal(c.markerPrefix, "acme");
  assert.deepEqual(c.protect.noPushTo, ["trunk"]);
  assert.equal(c.protect.largeWriteLines, 200);
  writeFileSync(join(dir, ".harness/config.json"), "{ nope");
  assert.throws(() => loadConfig(dir), /invalid JSON/);
});

test("$-prefixed keys are comments at every level", async () => {
  const { stripComments } = await import("./config.mjs");
  assert.deepEqual(stripComments({ $comment: "x", gates: { $comment: "y", web: { paths: [] } } }), { gates: { web: { paths: [] } } });
  const tpl = JSON.parse(readFileSync(new URL("../../../templates/project/.harness/config.json", import.meta.url), "utf8"));
  assert.deepEqual(validate(stripComments(tpl)), [], "the shipped config template is valid");
});

test("run-discipline defaults keep today's behaviour", () => {
  assert.equal(DEFAULTS.routines.ledger, false);
  assert.deepEqual(DEFAULTS.routines.parallel, { maxAgents: 1, maxItemsPerRun: 1 });
  assert.equal(DEFAULTS.review.handoff, "ci");
  assert.equal(DEFAULTS.review.fixNits, false);
  assert.equal(DEFAULTS.review.requirePosted, true);
  assert.match(validate({ review: { requirePosted: "no" } })[0], /requirePosted/);
});

test("run-discipline keys are validated", () => {
  assert.deepEqual(validate({ routines: { ledger: true, budget: { newWorkMinutes: 70, endMinutes: 90 }, parallel: { maxAgents: 4, maxItemsPerRun: 8 } }, review: { handoff: "clean-approval", fixNits: true } }), []);
  assert.ok(validate({ routines: { ledger: "yes" } }).some((e) => e.includes("routines.ledger")));
  assert.ok(validate({ routines: { parallel: { maxAgents: 0 } } }).some((e) => e.includes("maxAgents")));
  assert.ok(validate({ routines: { budget: { newWorkMinutes: 90, endMinutes: 60 } } }).some((e) => e.includes("must not exceed")));
  assert.ok(validate({ review: { handoff: "always" } }).some((e) => e.includes("review.handoff")));
});
