import assert from "node:assert/strict";
import { test } from "node:test";
import { checkBody } from "./pr-body.mjs";

const CLEAN = "## What and why\n\nRefs #12\n\n## Checklist\n\n- [x] done\n\nNot yet verified:\n\n- the deploy\n";

test("a clean body passes", () => {
  assert.deepEqual(checkBody(CLEAN), []);
});

test("a closing keyword fails, in every form GitHub accepts", () => {
  for (const k of ["Closes #12", "fixes #12", "Resolved: #12", "closes owner/repo#12"]) assert.equal(checkBody(`${CLEAN}\n${k}\n`).length, 1, k);
  assert.deepEqual(checkBody(`${CLEAN}\nThis fixes the bug in #12.\n`), []);
});

test("an unticked box fails, and one inside an HTML comment does not", () => {
  assert.match(checkBody(`${CLEAN}\n- [ ] later\n* [ ] also\n`)[0], /2 unticked boxes/);
  assert.deepEqual(checkBody(`${CLEAN}\n<!-- - [ ] guidance\nCloses #1 -->\n`), []);
});

test("an empty Refs line fails", () => {
  assert.match(checkBody("## What\n\nRefs #\n")[0], /no number/);
});

test("required headings come from the project's config", () => {
  const opts = { requiredHeadings: ["Plan and deviations", "How it was tested (CI)"] };
  assert.equal(checkBody(CLEAN, opts).length, 2);
  assert.deepEqual(checkBody(`${CLEAN}\n### plan and deviations\n\n## How it was tested (CI)\n`, opts), []);
  assert.equal(checkBody(`${CLEAN}\n<!-- ## Plan and deviations -->\n## How it was tested (CI)\n`, opts).length, 1);
});
