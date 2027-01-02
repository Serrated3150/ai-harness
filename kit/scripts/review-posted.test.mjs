import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { fetchComments, findReview, statesCoverage, REVIEW_BOT } from "./review-posted.mjs";

const SHA = "a".repeat(40);
const OLD = "b".repeat(40);
const body = (sha = SHA, verdict = "APPROVE") =>
  `**Verdict: ${verdict}** — ok\n\n**Coverage:** all 3 changed files read in full.\n\n<!-- review-findings: blocker=0 warning=0 nit=1 sha=${sha} -->`;
const c = (text, login = REVIEW_BOT, id = 1) => ({ id, body: text, user: { login }, html_url: `https://example.test/${id}` });

test("finds the newest review of this head, either verdict", () => {
  assert.equal(findReview([c(body()), c(body(SHA, "REQUEST CHANGES"), REVIEW_BOT, 2)], SHA).id, 2);
});

test("a review of another head, by someone else, or without a verdict or marker does not count", () => {
  assert.equal(findReview([], SHA), null);
  assert.equal(findReview([c(body(OLD))], SHA), null);
  assert.equal(findReview([c(body(), "someone")], SHA), null);
  assert.equal(findReview([c(body().replace(/^.*\n/, "I could not post the review.\n"))], SHA), null);
  assert.equal(findReview([c("**Verdict: APPROVE** — ok")], SHA), null);
  assert.equal(findReview([c(null)], SHA), null);
});

test("the shipped prompt asks for what the check looks for", () => {
  const prompt = readFileSync(new URL("../review/prompt.md", import.meta.url), "utf8");
  const marker = prompt.match(/<!-- review-findings:.*-->/)[0].replace(/<n>/g, "0").replace("{{HEAD_SHA}}", SHA);
  for (const v of ["APPROVE", "REQUEST CHANGES"]) {
    assert.ok(prompt.includes(`\`**Verdict: ${v}** — `));
    assert.ok(findReview([c(`**Verdict: ${v}** — x\n${marker}`)], SHA));
  }
  assert.ok(statesCoverage(prompt.match(/`(\*\*Coverage:\*\*[^`]*)`/)[1]));
  assert.equal(statesCoverage("**Verdict: APPROVE** — ok"), false);
});

test("reads every page, and retries before giving up", async () => {
  const calls = [];
  const ok = (json) => ({ ok: true, json: async () => json });
  const pages = [Array(100).fill(c("x")), [c(body())]];
  let failed = false;
  const fetchImpl = async (url) => {
    calls.push(url);
    if (!failed) return (failed = true), { ok: false, status: 502 };
    return ok(pages[Number(new URL(url).searchParams.get("page")) - 1]);
  };
  const all = await fetchComments({ repo: "o/r", pr: "5", token: "t", fetchImpl, wait: 0 });
  assert.equal(all.length, 101);
  assert.equal(calls.length, 3);
  await assert.rejects(fetchComments({ repo: "o/r", pr: "5", token: "t", fetchImpl: async () => ({ ok: false, status: 403 }), wait: 0 }), /HTTP 403/);
});

test("the command exits 1 without a review and 0 with one", async () => {
  let comments = [];
  const server = createServer((_, res) => res.end(JSON.stringify(comments)));
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const run = () =>
    new Promise((resolve) =>
      execFile(
        process.execPath,
        [fileURLToPath(new URL("./review-posted.mjs", import.meta.url))],
        { env: { GITHUB_TOKEN: "t", REPO: "o/r", PR_NUMBER: "5", HEAD_SHA: SHA, GITHUB_API_URL: `http://127.0.0.1:${server.address().port}` } },
        (e, out) => resolve({ code: e?.code ?? 0, out }),
      ),
    );
  try {
    const missing = await run();
    assert.equal(missing.code, 1);
    assert.match(missing.out, /::error .*No review was posted for aaaaaaa/);
    comments = [c(body())];
    assert.deepEqual(await run(), { code: 0, out: "review posted for aaaaaaa: https://example.test/1\n" });
    comments = [c(body().replace(/\*\*Coverage.*\n/, ""))];
    const bare = await run();
    assert.equal(bare.code, 0);
    assert.match(bare.out, /::warning .*no Coverage line/);
  } finally {
    server.close();
  }
});
